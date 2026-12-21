from rest_framework import viewsets, status
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated
from rest_framework.exceptions import PermissionDenied, NotFound
from django.shortcuts import get_object_or_404
from django.http import HttpResponse
from django.db import models, transaction
from django.db.models import Count, F, Q
import json
import logging
import uuid
from drf_spectacular.utils import extend_schema, OpenApiParameter
from drf_spectacular.types import OpenApiTypes

from .models import Project, DesignComponent, ProjectVersion
from .serializers import (
    ProjectSerializer, ProjectCreateSerializer, 
    DesignComponentSerializer, ProjectVersionSerializer
)
from .export_service import ExportService
from .search_service import SearchService
from .design_schema import DesignDataError, normalize_design_data
from .object_access import (
    can,
    decide,
    denial_http_status,
    filter_visible_projects,
    exportable_projects_q,
)
from .permissions import HasProjectObjectAccess

logger = logging.getLogger('projects')


def _deny(decision):
    trace_id = str(uuid.uuid4())
    body = decision.as_error_body(trace_id)
    http = denial_http_status(decision)
    if http == 404:
        raise NotFound(detail=body)
    raise PermissionDenied(detail=body)


@extend_schema(
    parameters=[
        OpenApiParameter(
            name='id',
            type=OpenApiTypes.INT,
            location=OpenApiParameter.PATH,
            description='Project ID'
        ),
    ]
)
class ProjectViewSet(viewsets.ModelViewSet):
    """
    ViewSet for managing design projects.
    Object access: owner / collaborator / public_viewer (view+export only).
    """
    permission_classes = [IsAuthenticated, HasProjectObjectAccess]
    queryset = Project.objects.all()  # Base queryset for schema generation
    
    def get_queryset(self):
        include_deleted = getattr(self, 'action', None) in ('recover',)
        return filter_visible_projects(
            Project.objects.all(),
            self.request.user,
            include_deleted=include_deleted,
        )
    
    def get_serializer_class(self):
        if self.action == 'create':
            return ProjectCreateSerializer
        return ProjectSerializer
    
    def perform_create(self, serializer):
        # Check subscription project limits before creating
        from django.conf import settings
        from rest_framework.exceptions import PermissionDenied

        user = self.request.user
        workspace = serializer.validated_data.get('workspace_id')
        billing_user = workspace.owner if workspace else user

        # Local/dev: don't block testing on free-tier caps
        if getattr(settings, 'DEBUG', False) and not getattr(settings, 'ENFORCE_PROJECT_LIMITS', False):
            serializer.save(user=user)
            return

        subscription = getattr(billing_user, 'subscription', None)
        if subscription:
            if workspace:
                count = Project.objects.filter(workspace=workspace, deleted_at__isnull=True).count()
                limit = subscription.tier.max_projects
                allowed = limit == -1 or count < limit
            else:
                allowed = subscription.check_limit('projects')
                limit = subscription.tier.max_projects
            if not allowed:
                raise PermissionDenied(
                    f"Project limit reached ({limit}). Please upgrade the workspace owner subscription."
                )
        else:
            # No subscription - apply the free limit to the user's personal projects
            project_count = Project.objects.filter(workspace=workspace, deleted_at__isnull=True).count() if workspace else Project.objects.filter(user=user, workspace__isnull=True).count()
            free_limit = getattr(settings, 'DEFAULT_FREE_TIER_MAX_PROJECTS', 50)
            if project_count >= free_limit:
                raise PermissionDenied(
                    f"Free tier project limit reached ({free_limit}). "
                    "Please subscribe to create more projects, or delete unused projects."
                )
        serializer.save(user=user)
    
    @action(detail=True, methods=['post'])
    def save_design(self, request, pk=None):
        """Save design with optimistic concurrency (409 save_conflict when stale)."""
        project = self.get_object()
        from .persistence import (
            _parse_client_revision,
            save_design_atomic,
        )

        design_data = request.data.get('design_data')
        create_version = request.data.get('create_version', True)
        force = bool(request.data.get('force') or request.data.get('overwrite'))
        base_rev, base_updated = _parse_client_revision(
            request.data if hasattr(request.data, 'get') else {},
            {
                'If-Match': request.headers.get('If-Match', ''),
                'HTTP_IF_MATCH': request.META.get('HTTP_IF_MATCH', ''),
            },
        )

        result = save_design_atomic(
            project_id=project.id,
            user=request.user,
            design_data=design_data,
            create_version=bool(create_version),
            base_revision=base_rev,
            base_updated_at=base_updated,
            force=force,
        )
        if not result.ok:
            from analytics.tracking import record_product_event
            error_code = result.error.get('code', 'save_failed') if isinstance(result.error, dict) else 'save_failed'
            record_product_event(
                request.user,
                'editor_error',
                {
                    'project_id': project.id,
                    'category': 'save',
                    'code': str(error_code)[:80],
                    **({'workspace_id': str(project.workspace_id)} if project.workspace_id else {}),
                },
            )
            return Response(result.error, status=result.http_status)

        from analytics.tracking import record_product_event
        record_product_event(
            request.user,
            'design_edit',
            {
                'project_id': result.project.id,
                'operation_count': len((design_data or {}).get('objects', [])) if isinstance(design_data, dict) else 0,
                **({'workspace_id': str(result.project.workspace_id)} if result.project.workspace_id else {}),
            },
        )

        response_data = ProjectSerializer(result.project).data
        response_data['content_revision'] = result.project.content_revision
        response_data['etag'] = f'rev-{result.project.content_revision}'
        if result.version_created:
            response_data['version_created'] = result.version_created
        response_data['trace_id'] = str(uuid.uuid4())
        resp = Response(response_data)
        resp['ETag'] = f'rev-{result.project.content_revision}'
        return resp
    
    @action(detail=True, methods=['get'], url_path='versions/(?P<version_id>[0-9]+)/compare')
    def compare_versions(self, request, pk=None, version_id=None):
        """Compare two versions of a project"""
        project = self.get_object()
        compare_to = request.query_params.get('compare_to')
        
        version_a = get_object_or_404(ProjectVersion, project=project, version_number=version_id)
        
        if compare_to:
            version_b = get_object_or_404(ProjectVersion, project=project, version_number=compare_to)
        else:
            # Compare with current design
            version_b = None
        
        data_a = version_a.design_data or {}
        data_b = version_b.design_data if version_b else (project.design_data or {})
        
        # Simple diff: track added, removed, modified keys
        # (we only compute object lists for now)
        objects_a = data_a.get('objects', []) if isinstance(data_a, dict) else []
        objects_b = data_b.get('objects', []) if isinstance(data_b, dict) else []
        
        return Response({
            'version_a': version_a.version_number,
            'version_b': version_b.version_number if version_b else 'current',
            'version_a_date': version_a.created_at,
            'version_b_date': version_b.created_at if version_b else project.updated_at,
            'objects_in_a': len(objects_a),
            'objects_in_b': len(objects_b),
            'objects_added': max(0, len(objects_b) - len(objects_a)),
            'objects_removed': max(0, len(objects_a) - len(objects_b)),
        })
    
    @action(detail=True, methods=['post'])
    def create_version(self, request, pk=None):
        """Create a new version of the project"""
        project = self.get_object()
        
        # Get latest version number
        latest_version = project.versions.first()
        next_version = (latest_version.version_number + 1) if latest_version else 1
        
        version = ProjectVersion.objects.create(
            project=project,
            version_number=next_version,
            design_data=project.design_data,
            created_by=request.user
        )
        
        return Response(ProjectVersionSerializer(version).data)
    
    @action(detail=True, methods=['get'])
    def versions(self, request, pk=None):
        """Get all versions of a project"""
        project = self.get_object()
        versions = project.versions.all()
        serializer = ProjectVersionSerializer(versions, many=True)
        return Response(serializer.data)
    
    @action(detail=True, methods=['post'])
    def restore_version(self, request, pk=None):
        """Restore a specific version (creates auto-version of current first)."""
        project = self.get_object()
        version_number = request.data.get('version_number')
        
        if not version_number:
            return Response(
                {
                    'error': 'version_number is required',
                    'code': 'version_number_missing',
                    'trace_id': str(uuid.uuid4()),
                },
                status=status.HTTP_400_BAD_REQUEST
            )
        
        version = get_object_or_404(
            ProjectVersion,
            project=project,
            version_number=version_number
        )

        from .persistence import save_design_atomic
        # Snapshot current then apply historical design (force after explicit restore)
        result = save_design_atomic(
            project_id=project.id,
            user=request.user,
            design_data=version.design_data,
            create_version=True,
            force=True,
        )
        if not result.ok:
            return Response(result.error, status=result.http_status)
        data = ProjectSerializer(result.project).data
        data['restored_from_version'] = version.version_number
        data['trace_id'] = str(uuid.uuid4())
        return Response(data)

    def destroy(self, request, *args, **kwargs):
        """Soft-delete by default (PROJECT_SOFT_DELETE); hard delete when flag off."""
        from .persistence import soft_delete_enabled, soft_delete_project

        project = self.get_object()
        decision = decide(request.user, project, "delete")
        if not decision.allowed:
            _deny(decision)
        if soft_delete_enabled():
            soft_delete_project(project)
            return Response(
                {
                    'status': 'soft_deleted',
                    'code': 'project_soft_deleted',
                    'message': 'Project moved to trash; use recover to restore',
                    'project_id': project.id,
                    'trace_id': str(uuid.uuid4()),
                },
                status=status.HTTP_200_OK,
            )
        return super().destroy(request, *args, **kwargs)

    @action(detail=True, methods=['post'])
    def create_backup(self, request, pk=None):
        """Export a checksummed JSON backup of the project (editable design_data)."""
        from .persistence import export_project_backup

        project = self.get_object()
        meta = export_project_backup(project)
        return Response(
            {
                **meta,
                'code': 'backup_created',
                'trace_id': str(uuid.uuid4()),
            }
        )

    @action(detail=False, methods=['post'], url_path='restore_backup')
    def restore_backup(self, request):
        """Restore from a local backup filename under backups/projects/."""
        from pathlib import Path
        from .persistence import project_backup_dir, restore_project_from_backup

        filename = (request.data.get('filename') or '').strip()
        if not filename or '/' in filename or '\\' in filename or '..' in filename:
            return Response(
                {
                    'error': 'filename required (basename only)',
                    'code': 'backup_filename_invalid',
                    'trace_id': str(uuid.uuid4()),
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        path = project_backup_dir() / filename
        if not path.is_file():
            return Response(
                {
                    'error': 'backup not found',
                    'code': 'recovery_not_found',
                    'trace_id': str(uuid.uuid4()),
                },
                status=status.HTTP_404_NOT_FOUND,
            )
        try:
            project = restore_project_from_backup(path=path, user=request.user)
        except PermissionError:
            return Response(
                {
                    'error': 'Not allowed to restore this backup',
                    'code': 'recovery_forbidden',
                    'trace_id': str(uuid.uuid4()),
                },
                status=status.HTTP_403_FORBIDDEN,
            )
        except (ValueError, DesignDataError) as exc:
            return Response(
                {
                    'error': str(exc),
                    'code': 'recovery_invalid',
                    'trace_id': str(uuid.uuid4()),
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response(
            {
                **ProjectSerializer(project).data,
                'code': 'backup_restored',
                'trace_id': str(uuid.uuid4()),
            }
        )

    @action(detail=True, methods=['post'])
    def recover(self, request, pk=None):
        """Undelete a soft-deleted project owned by the user."""
        from .persistence import undelete_project
        from .object_access import project_owner_id

        # Look up including deleted
        try:
            project = Project.objects.get(pk=pk)
        except Project.DoesNotExist:
            raise NotFound()
        if project_owner_id(project) != request.user.id and not request.user.is_staff:
            raise NotFound()
        if project.deleted_at is None:
            return Response(
                {
                    'error': 'Project is not deleted',
                    'code': 'not_deleted',
                    'trace_id': str(uuid.uuid4()),
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        undelete_project(project)
        return Response(
            {
                **ProjectSerializer(project).data,
                'code': 'project_recovered',
                'trace_id': str(uuid.uuid4()),
            }
        )
    
    @action(detail=True, methods=['post'])
    def add_collaborator(self, request, pk=None):
        """Add a collaborator to the project"""
        project = self.get_object()
        decision = decide(request.user, project, "manage_collaborators")
        if not decision.allowed:
            _deny(decision)

        username = request.data.get('username')
        user_id = request.data.get('user_id')
        if not username and user_id is None:
            return Response(
                {
                    'error': 'username or user_id is required',
                    'code': 'collaborator_identity_missing',
                    'trace_id': str(uuid.uuid4()),
                },
                status=status.HTTP_400_BAD_REQUEST
            )

        from django.contrib.auth.models import User
        try:
            collaborator = User.objects.get(id=user_id) if user_id is not None else User.objects.get(username=username)
        except (User.DoesNotExist, ValueError, TypeError):
            return Response(
                {
                    'error': 'User not found',
                    'code': 'collaborator_not_found',
                    'trace_id': str(uuid.uuid4()),
                },
                status=status.HTTP_404_NOT_FOUND,
            )
        project.collaborators.add(collaborator)

        return Response(ProjectSerializer(project).data)

    @action(detail=True, methods=['post'])
    def remove_collaborator(self, request, pk=None):
        """Revoke collaborator access (owner only). Next request/WS edit fails safely."""
        project = self.get_object()
        decision = decide(request.user, project, "manage_collaborators")
        if not decision.allowed:
            _deny(decision)

        username = request.data.get('username')
        user_id = request.data.get('user_id')
        if not username and user_id is None:
            return Response(
                {
                    'error': 'username or user_id is required',
                    'code': 'collaborator_identity_missing',
                    'trace_id': str(uuid.uuid4()),
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        from django.contrib.auth.models import User
        try:
            if user_id is not None:
                target = User.objects.get(id=user_id)
            else:
                target = User.objects.get(username=username)
        except (User.DoesNotExist, ValueError, TypeError):
            return Response(
                {
                    'error': 'User not found',
                    'code': 'collaborator_not_found',
                    'trace_id': str(uuid.uuid4()),
                },
                status=status.HTTP_404_NOT_FOUND,
            )

        project.collaborators.remove(target)
        return Response(
            {
                'message': 'Collaborator removed',
                'code': 'collaborator_revoked',
                'trace_id': str(uuid.uuid4()),
                'project': ProjectSerializer(project).data,
            }
        )
    
    @action(detail=False, methods=['get'])
    def my_projects(self, request):
        """Get current user's projects"""
        projects = Project.objects.filter(user=request.user)
        serializer = self.get_serializer(projects, many=True)
        return Response(serializer.data)
    
    @action(detail=True, methods=['post'])
    def export_svg(self, request, pk=None):
        """Export project as SVG"""
        project = self.get_object()
        from subscriptions.abuse_limits import (
            abuse_limits_enabled,
            max_export_design_bytes,
            retry_after_seconds,
        )
        from subscriptions.quota_service import QuotaService
        import sys

        design_bytes = sys.getsizeof(json.dumps(project.design_data or {}))
        if abuse_limits_enabled() and design_bytes > max_export_design_bytes():
            return Response(
                {
                    'error': 'payload_too_large',
                    'code': 'payload_too_large',
                    'message': 'Design exceeds export size limit',
                    'retry_after': retry_after_seconds('export'),
                    'trace_id': str(uuid.uuid4()),
                },
                status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            )

        qs = QuotaService(request.user)
        if abuse_limits_enabled() and not qs.acquire_concurrency_slot('export'):
            resp = Response(
                {
                    'error': 'concurrency_exceeded',
                    'code': 'concurrency_exceeded',
                    'message': 'Too many in-flight exports for this account',
                    'retry_after': retry_after_seconds('export'),
                    'trace_id': str(uuid.uuid4()),
                },
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )
            resp['Retry-After'] = str(retry_after_seconds('export'))
            return resp
        
        try:
            svg_content = ExportService.export_to_svg(project.design_data)
            
            response = HttpResponse(svg_content, content_type='image/svg+xml')
            response['Content-Disposition'] = f'attachment; filename="{project.name}.svg"'
            return response
        except Exception as e:
            return Response(
                {'error': str(e)},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR
            )
        finally:
            qs.release_concurrency_slot('export')
    
    @action(detail=True, methods=['post'])
    def export_pdf(self, request, pk=None):
        """Export project as PDF"""
        project = self.get_object()
        from subscriptions.abuse_limits import (
            abuse_limits_enabled,
            max_export_design_bytes,
            retry_after_seconds,
        )
        from subscriptions.quota_service import QuotaService
        import sys

        design_bytes = sys.getsizeof(json.dumps(project.design_data or {}))
        if abuse_limits_enabled() and design_bytes > max_export_design_bytes():
            return Response(
                {
                    'error': 'payload_too_large',
                    'code': 'payload_too_large',
                    'message': 'Design exceeds export size limit',
                    'retry_after': retry_after_seconds('export'),
                    'trace_id': str(uuid.uuid4()),
                },
                status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            )

        qs = QuotaService(request.user)
        if abuse_limits_enabled() and not qs.acquire_concurrency_slot('export'):
            resp = Response(
                {
                    'error': 'concurrency_exceeded',
                    'code': 'concurrency_exceeded',
                    'message': 'Too many in-flight exports for this account',
                    'retry_after': retry_after_seconds('export'),
                    'trace_id': str(uuid.uuid4()),
                },
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )
            resp['Retry-After'] = str(retry_after_seconds('export'))
            return resp
        
        try:
            pdf_bytes = ExportService.export_to_pdf(
                project.design_data,
                project.canvas_width,
                project.canvas_height
            )
            
            response = HttpResponse(pdf_bytes, content_type='application/pdf')
            response['Content-Disposition'] = f'attachment; filename="{project.name}.pdf"'
            return response
        except Exception as e:
            return Response(
                {'error': str(e)},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR
            )
        finally:
            qs.release_concurrency_slot('export')

    @action(detail=True, methods=['post'])
    def export_png(self, request, pk=None):
        """Export a bounded PNG for the authenticated project owner."""
        project = self.get_object()
        from subscriptions.abuse_limits import abuse_limits_enabled, max_export_design_bytes, retry_after_seconds
        from subscriptions.quota_service import QuotaService
        import sys

        design_bytes = sys.getsizeof(json.dumps(project.design_data or {}))
        if abuse_limits_enabled() and design_bytes > max_export_design_bytes():
            return Response({'error': 'payload_too_large', 'code': 'payload_too_large', 'trace_id': str(uuid.uuid4())}, status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE)
        width, height = int(project.canvas_width), int(project.canvas_height)
        scale = request.data.get('scale', 1)
        if not isinstance(scale, (int, float)) or isinstance(scale, bool) or scale < 0.25 or scale > 4:
            return Response({'error': 'invalid_scale', 'code': 'invalid_scale'}, status=status.HTTP_400_BAD_REQUEST)
        if width <= 0 or height <= 0 or width * height * scale * scale > 40_000_000:
            return Response({'error': 'pixel_quota_exceeded', 'code': 'pixel_quota_exceeded', 'trace_id': str(uuid.uuid4())}, status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE)
        quota = QuotaService(request.user)
        if abuse_limits_enabled() and not quota.acquire_concurrency_slot('export'):
            return Response({'error': 'concurrency_exceeded', 'code': 'concurrency_exceeded', 'retry_after': retry_after_seconds('export'), 'trace_id': str(uuid.uuid4())}, status=status.HTTP_429_TOO_MANY_REQUESTS)
        try:
            png_bytes = ExportService.export_to_png(project.design_data, int(width * scale), int(height * scale))
            response = HttpResponse(png_bytes, content_type='image/png')
            response['Content-Disposition'] = f'attachment; filename="{project.name}.png"'
            return response
        except Exception:
            trace_id = str(uuid.uuid4())
            return Response({'error': 'export_failed', 'code': 'export_failed', 'trace_id': trace_id}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)
        finally:
            if abuse_limits_enabled():
                quota.release_concurrency_slot('export')
    
    @action(detail=True, methods=['get'])
    def export_figma(self, request, pk=None):
        """Export project as Figma JSON"""
        project = self.get_object()
        
        try:
            figma_json = ExportService.export_to_figma_json(project.design_data)
            
            response = HttpResponse(
                json.dumps(figma_json, indent=2),
                content_type='application/json'
            )
            response['Content-Disposition'] = f'attachment; filename="{project.name}_figma.json"'
            return response
        except Exception as e:
            return Response(
                {'error': str(e)},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR
            )
    
    @action(detail=False, methods=['get'])
    def search(self, request):
        """Search projects with full-text search"""
        query = request.query_params.get('q', '')
        filters = {
            'project_type': request.query_params.get('project_type'),
            'created_after': request.query_params.get('created_after'),
            'created_before': request.query_params.get('created_before'),
            'has_ai': request.query_params.get('has_ai') == 'true'
        }
        
        projects = SearchService.search_projects(query, request.user, filters)
        serializer = self.get_serializer(projects, many=True)
        return Response(serializer.data)
    
    @action(detail=False, methods=['get'])
    def autocomplete(self, request):
        """Autocomplete project names"""
        query = request.query_params.get('q', '')
        limit = int(request.query_params.get('limit', 10))
        
        projects = SearchService.autocomplete_projects(query, request.user, limit)
        data = [{'id': p.id, 'name': p.name} for p in projects]
        return Response(data)
    
    @action(detail=False, methods=['post'])
    def advanced_filter(self, request):
        """Advanced filtering with multiple criteria"""
        filters = request.data
        projects = SearchService.filter_projects_advanced(request.user, filters)
        serializer = self.get_serializer(projects, many=True)
        return Response(serializer.data)
    
    @action(detail=False, methods=['get'])
    def suggestions(self, request):
        """Get search suggestions"""
        query = request.query_params.get('q', '')
        suggestions = SearchService.get_search_suggestions(query)
        return Response({'suggestions': suggestions})
    
    @action(detail=False, methods=['get'])
    def popular_searches(self, request):
        """Get popular search terms"""
        popular = SearchService.get_popular_searches()
        return Response({'searches': popular})


class DesignComponentViewSet(viewsets.ModelViewSet):
    """
    ViewSet for managing design components.
    Nested under project access: list/retrieve need view; mutate need edit.
    """
    serializer_class = DesignComponentSerializer
    permission_classes = [IsAuthenticated]
    
    def get_queryset(self):
        user = self.request.user
        project_id = self.request.query_params.get('project_id')
        base = DesignComponent.objects.filter(
            project__in=filter_visible_projects(Project.objects.all(), user)
        )
        if project_id:
            # Tampered / other-account project_id → empty (no leak of component payloads)
            if not base.filter(project_id=project_id).exists():
                return DesignComponent.objects.none()
            return base.filter(project_id=project_id)
        return base

    def _require_edit(self, project):
        decision = decide(self.request.user, project, "edit")
        if not decision.allowed:
            _deny(decision)

    def perform_create(self, serializer):
        project = serializer.validated_data['project']
        self._require_edit(project)
        serializer.save()

    def perform_update(self, serializer):
        self._require_edit(serializer.instance.project)
        serializer.save()

    def perform_destroy(self, instance):
        self._require_edit(instance.project)
        instance.delete()


class ExportTemplateViewSet(viewsets.ModelViewSet):
    """
    ViewSet for managing export templates
    """
    permission_classes = [IsAuthenticated]
    
    def get_queryset(self):
        from .models import ExportTemplate
        user = self.request.user
        # List/retrieve: own + public. Mutations enforced in perform_*.
        return ExportTemplate.objects.filter(
            models.Q(user=user) | models.Q(is_public=True)
        )

    def perform_update(self, serializer):
        if serializer.instance.user_id != self.request.user.id:
            raise PermissionDenied(
                detail={
                    'error': 'Cannot modify another user\'s export template',
                    'code': 'permission_denied',
                    'trace_id': str(uuid.uuid4()),
                }
            )
        serializer.save()

    def perform_destroy(self, instance):
        if instance.user_id != self.request.user.id:
            raise PermissionDenied(
                detail={
                    'error': 'Cannot delete another user\'s export template',
                    'code': 'permission_denied',
                    'trace_id': str(uuid.uuid4()),
                }
            )
        instance.delete()
    
    def get_serializer_class(self):
        from .serializers import ExportTemplateSerializer
        return ExportTemplateSerializer
    
    def perform_create(self, serializer):
        serializer.save(user=self.request.user)
    
    @action(detail=True, methods=['post'])
    def use_template(self, request, pk=None):
        """Export a project using this template"""
        template = self.get_object()
        project_id = request.data.get('project_id')
        
        if not project_id:
            return Response(
                {'error': 'project_id is required'},
                status=status.HTTP_400_BAD_REQUEST
            )
        
        project = get_object_or_404(Project, id=project_id)
        decision = decide(request.user, project, "export")
        if not decision.allowed:
            _deny(decision)
        
        try:
            # Create template data
            template_data = {
                'format': template.format,
                'quality': template.quality,
                'optimize': template.optimize,
                'include_metadata': template.include_metadata,
                'compression': template.compression,
                'dimensions': {
                    'width': template.width,
                    'height': template.height,
                    'scale': template.scale
                },
                'options': template.format_options
            }
            
            template_obj = ExportService.create_export_template(template.name, template_data)
            export_bytes = ExportService.export_with_template(project.design_data, template_obj)
            
            # Update use count
            template.use_count += 1
            template.save()
            
            # Determine content type
            content_types = {
                'svg': 'image/svg+xml',
                'pdf': 'application/pdf',
                'png': 'image/png',
                'figma': 'application/json'
            }
            content_type = content_types.get(template.format, 'application/octet-stream')
            
            response = HttpResponse(export_bytes, content_type=content_type)
            response['Content-Disposition'] = f'attachment; filename="{project.name}.{template.format}"'
            return response
            
        except Exception as e:
            return Response(
                {'error': str(e)},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR
            )


class ExportJobViewSet(viewsets.ModelViewSet):
    """
    ViewSet for managing export jobs
    """
    permission_classes = [IsAuthenticated]
    
    def get_queryset(self):
        from .models import ExportJob
        exportable = Project.objects.filter(exportable_projects_q(self.request.user))
        return ExportJob.objects.filter(user=self.request.user).annotate(
            _project_total=Count('projects', distinct=True),
            _project_allowed=Count('projects', filter=Q(projects__in=exportable), distinct=True),
        ).filter(_project_total=F('_project_allowed')).order_by('-created_at', '-pk')
    
    def get_serializer_class(self):
        from .serializers import ExportJobSerializer
        return ExportJobSerializer
    
    def perform_create(self, serializer):
        serializer.save(user=self.request.user)
    
    @action(detail=False, methods=['post'])
    def batch_export(self, request):
        """Create a batch export job"""
        from .models import ExportJob
        from .tasks import enqueue_batch_export
        
        project_ids = request.data.get('project_ids', [])
        format = request.data.get('format', 'svg')
        template_id = request.data.get('template_id')
        
        if not project_ids:
            return Response(
                {'error': 'project_ids is required'},
                status=status.HTTP_400_BAD_REQUEST
            )

        if not isinstance(project_ids, list) or len(project_ids) > 100:
            return Response({'error': 'project_ids must be a list of at most 100 project IDs.', 'code': 'invalid_project_scope', 'trace_id': str(uuid.uuid4())}, status=status.HTTP_400_BAD_REQUEST)
        if format not in {'svg', 'pdf', 'png', 'figma'}:
            return Response({'error': 'Unsupported export format.', 'code': 'invalid_export_format', 'trace_id': str(uuid.uuid4())}, status=status.HTTP_400_BAD_REQUEST)
        
        # Create export job
        export_job = ExportJob.objects.create(
            user=request.user,
            format=format,
            status='pending'
        )
        
        if template_id:
            from .models import ExportTemplate
            template = get_object_or_404(ExportTemplate.objects.filter(Q(user=request.user) | Q(is_public=True)), id=template_id)
            export_job.template = template
            export_job.save()
        
        # Export permission per id — private others / tampered ids → forbidden, no names leaked
        found = {p.id: p for p in Project.objects.filter(id__in=project_ids)}
        allowed_projects = []
        denied = 0
        for raw_id in project_ids:
            try:
                pid = int(raw_id)
            except (TypeError, ValueError):
                denied += 1
                continue
            project = found.get(pid)
            if project is None or not can(request.user, project, "export"):
                denied += 1
                continue
            allowed_projects.append(project)
        if denied:
            export_job.delete()
            return Response(
                {
                    'error': 'One or more projects are not exportable by this account',
                    'code': 'batch_export_forbidden',
                    'trace_id': str(uuid.uuid4()),
                    'denied_count': denied,
                },
                status=status.HTTP_403_FORBIDDEN,
            )
        projects = allowed_projects
        
        export_job.projects.set(projects)
        
        # Queue background task
        transaction.on_commit(lambda: enqueue_batch_export(export_job.id))
        
        from .serializers import ExportJobSerializer
        return Response(
            ExportJobSerializer(export_job).data,
            status=status.HTTP_201_CREATED
        )
    
    @action(detail=True, methods=['get'])
    def download(self, request, pk=None):
        """Download export job result"""
        export_job = self.get_object()

        # Download access is owner-scoped by get_queryset and expires after 24h.
        from django.utils import timezone
        from datetime import timedelta
        expires_at = export_job.completed_at or export_job.created_at
        if expires_at and timezone.now() - expires_at > timedelta(hours=24):
            return Response(
                {'error': 'export_expired', 'code': 'export_expired', 'trace_id': str(uuid.uuid4())},
                status=status.HTTP_410_GONE,
            )
        
        if export_job.status != 'completed':
            return Response(
                {'error': f'Export job is {export_job.status}'},
                status=status.HTTP_400_BAD_REQUEST
            )
        
        if not export_job.output_file:
            return Response(
                {'error': 'Export file not found'},
                status=status.HTTP_404_NOT_FOUND
            )
        
        response = HttpResponse(
            export_job.output_file.read(),
            content_type='application/zip'
        )
        response['Content-Disposition'] = f'attachment; filename="batch_export_{export_job.id}.zip"'
        return response
    
    @action(detail=True, methods=['get'])
    def status(self, request, pk=None):
        """Get export job status"""
        export_job = self.get_object()
        from .serializers import ExportJobSerializer
        return Response(ExportJobSerializer(export_job).data)

    @action(detail=True, methods=['post'])
    def retry(self, request, pk=None):
        """Retry a failed export once, scoped to the authenticated job owner."""
        from django.db import transaction
        from .models import ExportJob
        from .tasks import enqueue_batch_export

        with transaction.atomic():
            job = ExportJob.objects.select_for_update().filter(user=request.user).filter(
                pk=self.get_object().pk,
            ).first()
            if job is None:
                return Response({'code': 'export_job_not_found'}, status=status.HTTP_404_NOT_FOUND)
            if job.status != 'failed':
                return Response(
                    {'code': 'export_job_not_retryable', 'status': job.status},
                    status=status.HTTP_409_CONFLICT,
                )
            job.status = 'pending'
            job.error_message = ''
            job.error_details = {}
            job.completed_at = None
            job.started_at = None
            job.save(update_fields=['status', 'error_message', 'error_details', 'completed_at', 'started_at'])
            transaction.on_commit(lambda: enqueue_batch_export(job.pk))
        from .serializers import ExportJobSerializer
        return Response(ExportJobSerializer(job).data, status=status.HTTP_202_ACCEPTED)
