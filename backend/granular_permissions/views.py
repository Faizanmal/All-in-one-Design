from rest_framework import viewsets, status
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated
from rest_framework.views import APIView
from django.core import signing
from django.http import HttpResponse
from django.conf import settings
import uuid
from django.shortcuts import get_object_or_404
from django.contrib.auth.models import User
from django.utils import timezone
from django.db.models import Q

from .models import (
    Role, Permission, RolePermission, UserRole, ProjectPermission,
    PagePermission, BranchProtection, AccessLog, ShareLink
)
from .serializers import (
    RoleListSerializer, RoleSerializer, RoleCreateSerializer,
    PermissionSerializer, UserRoleSerializer,
    ProjectPermissionSerializer, ProjectPermissionCreateSerializer,
    PagePermissionSerializer, BranchProtectionSerializer,
    AccessLogSerializer, ShareLinkSerializer, ShareLinkCreateSerializer,
    BulkPermissionUpdateSerializer, InviteUserSerializer
)
from .services import PermissionChecker, PermissionManager


class RoleViewSet(viewsets.ModelViewSet):
    """ViewSet for roles"""
    permission_classes = [IsAuthenticated]
    
    def get_serializer_class(self):
        if self.action == 'create':
            return RoleCreateSerializer
        if self.action == 'list':
            return RoleListSerializer
        return RoleSerializer
    
    def get_queryset(self):
        user = self.request.user
        if user.is_staff:
            queryset = Role.objects.all()
        elif self.request.method in ('GET', 'HEAD', 'OPTIONS'):
            queryset = Role.objects.filter(Q(team__members=user) | Q(team__owner=user) | Q(is_system=True)).distinct()
        else:
            from teams.models import TeamMembership
            teams = TeamMembership.objects.filter(user=user, role__in=['owner', 'admin']).values('team_id')
            queryset = Role.objects.filter(Q(team__owner=user) | Q(team_id__in=teams), is_system=False).distinct()
        
        # Filter by team
        team_id = self.request.query_params.get('team')
        if team_id:
            queryset = queryset.filter(Q(team_id=team_id) | Q(team__isnull=True))
        
        # Filter by type
        role_type = self.request.query_params.get('type')
        if role_type:
            queryset = queryset.filter(role_type=role_type)
        
        return queryset
    
    def perform_create(self, serializer):
        from teams.models import TeamMembership
        from rest_framework.exceptions import PermissionDenied
        team = serializer.validated_data.get('team')
        if not self.request.user.is_staff and (not team or (team.owner_id != self.request.user.pk and not TeamMembership.objects.filter(team=team, user=self.request.user, role__in=['owner', 'admin']).exists())):
            raise PermissionDenied('Only team owners and administrators can create roles.')
        role = serializer.save()
        
        # Assign permissions if provided
        permission_ids = self.request.data.get('permission_ids', [])
        for perm_id in permission_ids:
            RolePermission.objects.create(
                role=role,
                permission_id=perm_id,
                allow=True
            )
    
    @action(detail=True, methods=['post'])
    def add_permission(self, request, pk=None):
        """Add permission to role"""
        role = self.get_object()
        
        if role.is_system:
            return Response(
                {'error': 'Cannot modify system roles'},
                status=status.HTTP_400_BAD_REQUEST
            )
        
        permission_id = request.data.get('permission_id')
        RolePermission.objects.get_or_create(
            role=role,
            permission_id=permission_id,
            defaults={'allow': True}
        )
        
        return Response({'status': 'permission added'})
    
    @action(detail=True, methods=['post'])
    def remove_permission(self, request, pk=None):
        """Remove permission from role"""
        role = self.get_object()
        
        if role.is_system:
            return Response(
                {'error': 'Cannot modify system roles'},
                status=status.HTTP_400_BAD_REQUEST
            )
        
        permission_id = request.data.get('permission_id')
        RolePermission.objects.filter(role=role, permission_id=permission_id).delete()
        
        return Response({'status': 'permission removed'})
    
    @action(detail=True, methods=['get'])
    def members(self, request, pk=None):
        """Get role members"""
        role = self.get_object()
        assignments = UserRole.objects.filter(role=role).select_related('user')
        return Response(UserRoleSerializer(assignments, many=True).data)


class PermissionViewSet(viewsets.ReadOnlyModelViewSet):
    """ViewSet for permissions (read-only)"""
    serializer_class = PermissionSerializer
    permission_classes = [IsAuthenticated]
    queryset = Permission.objects.all()
    
    @action(detail=False, methods=['get'])
    def by_category(self, request):
        """Get permissions grouped by category"""
        permissions = Permission.objects.all()
        
        by_category = {}
        for perm in permissions:
            if perm.category not in by_category:
                by_category[perm.category] = []
            by_category[perm.category].append(PermissionSerializer(perm).data)
        
        return Response(by_category)


class UserRoleViewSet(viewsets.ModelViewSet):
    """ViewSet for user role assignments"""
    serializer_class = UserRoleSerializer
    permission_classes = [IsAuthenticated]
    
    def get_queryset(self):
        queryset = UserRole.objects.all()
        
        # Filter by user
        user_id = self.request.query_params.get('user')
        if user_id:
            queryset = queryset.filter(user_id=user_id)
        
        # Filter by team
        team_id = self.request.query_params.get('team')
        if team_id:
            queryset = queryset.filter(team_id=team_id)
        
        return queryset.select_related('user', 'role', 'team', 'project')
    
    def perform_create(self, serializer):
        serializer.save(assigned_by=self.request.user)
    
    @action(detail=False, methods=['get'])
    def my_roles(self, request):
        """Get current user's roles"""
        roles = UserRole.objects.filter(user=request.user).select_related('role')
        return Response(UserRoleSerializer(roles, many=True).data)


class ProjectPermissionViewSet(viewsets.ModelViewSet):
    """ViewSet for project permissions"""
    permission_classes = [IsAuthenticated]
    
    def get_serializer_class(self):
        if self.action == 'create':
            return ProjectPermissionCreateSerializer
        return ProjectPermissionSerializer
    
    def get_queryset(self):
        project_id = self.request.query_params.get('project')
        queryset = ProjectPermission.objects.all()
        
        if project_id:
            queryset = queryset.filter(project_id=project_id)
        
        return queryset.select_related('user', 'project', 'invited_by')
    
    def perform_create(self, serializer):
        data = serializer.validated_data
        
        # Set permission flags based on level
        PermissionManager.grant_project_permission(
            project=data['project'],
            user=data.get('user'),
            level=data['permission_level'],
            granted_by=self.request.user,
            expires_at=data.get('expires_at')
        )
    
    @action(detail=False, methods=['post'])
    def invite(self, request):
        """Invite user by email"""
        serializer = InviteUserSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        
        project_id = request.data.get('project_id')
        from projects.models import Project
        project = get_object_or_404(Project, id=project_id)
        
        # Check if user exists
        email = serializer.validated_data['email']
        try:
            user = User.objects.get(email=email)
            # Grant permission directly
            perm = PermissionManager.grant_project_permission(
                project=project,
                user=user,
                level=serializer.validated_data['permission_level'],
                granted_by=request.user
            )
        except User.DoesNotExist:
            # Create pending invite
            import secrets
            perm = ProjectPermission.objects.create(
                project=project,
                email=email,
                permission_level=serializer.validated_data['permission_level'],
                is_pending=True,
                invite_token=secrets.token_urlsafe(32),
                invited_by=request.user,
                invited_at=timezone.now()
            )
            # Send invite email
            self._send_permission_invite_email(perm, user)
        
        return Response(ProjectPermissionSerializer(perm).data)
    
    @action(detail=False, methods=['post'])
    def bulk_update(self, request):
        """Bulk update permissions"""
        serializer = BulkPermissionUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        
        project_id = request.data.get('project_id')
        user_ids = serializer.validated_data['user_ids']
        level = serializer.validated_data['permission_level']
        
        from projects.models import Project
        project = get_object_or_404(Project, id=project_id)
        
        for user_id in user_ids:
            user = get_object_or_404(User, id=user_id)
            PermissionManager.grant_project_permission(
                project=project,
                user=user,
                level=level,
                granted_by=request.user,
                expires_at=serializer.validated_data.get('expires_at')
            )
        
        return Response({'updated': len(user_ids)})


class PagePermissionViewSet(viewsets.ModelViewSet):
    """ViewSet for page permissions"""
    serializer_class = PagePermissionSerializer
    permission_classes = [IsAuthenticated]
    
    def get_queryset(self):
        project_id = self.request.query_params.get('project')
        queryset = PagePermission.objects.all()
        
        if project_id:
            queryset = queryset.filter(project_id=project_id)
        
        return queryset.select_related('user', 'project')


class BranchProtectionViewSet(viewsets.ModelViewSet):
    """ViewSet for branch protection rules"""
    serializer_class = BranchProtectionSerializer
    permission_classes = [IsAuthenticated]
    
    def get_queryset(self):
        project_id = self.request.query_params.get('project')
        queryset = BranchProtection.objects.all()
        
        if project_id:
            queryset = queryset.filter(project_id=project_id)
        
        return queryset


class AccessLogViewSet(viewsets.ReadOnlyModelViewSet):
    """ViewSet for access logs (read-only)"""
    serializer_class = AccessLogSerializer
    permission_classes = [IsAuthenticated]
    
    def get_queryset(self):
        queryset = AccessLog.objects.all()
        
        # Filter by user
        user_id = self.request.query_params.get('user')
        if user_id:
            queryset = queryset.filter(user_id=user_id)
        
        # Filter by action
        action = self.request.query_params.get('action')
        if action:
            queryset = queryset.filter(action=action)
        
        # Filter by target
        target_type = self.request.query_params.get('target_type')
        target_id = self.request.query_params.get('target_id')
        if target_type:
            queryset = queryset.filter(target_type=target_type)
        if target_id:
            queryset = queryset.filter(target_id=target_id)
        
        return queryset.select_related('user')[:1000]


class ShareLinkViewSet(viewsets.ModelViewSet):
    """ViewSet for share links"""
    permission_classes = [IsAuthenticated]
    
    def get_serializer_class(self):
        if self.action == 'create':
            return ShareLinkCreateSerializer
        return ShareLinkSerializer
    
    def get_queryset(self):
        project_id = self.request.query_params.get('project')
        queryset = ShareLink.objects.filter(created_by=self.request.user)
        
        if project_id:
            queryset = queryset.filter(project_id=project_id)
        
        return queryset.select_related('project')
    
    def perform_create(self, serializer):
        from rest_framework.exceptions import PermissionDenied
        project = serializer.validated_data['project']
        if not self.request.user.is_staff and project.user_id != self.request.user.pk:
            raise PermissionDenied('Only the project owner can create share links.')
        import secrets
        from django.contrib.auth.hashers import make_password
        password = serializer.validated_data.get('password') or ''
        serializer.save(
            created_by=self.request.user,
            token=secrets.token_urlsafe(32),
            password=make_password(password) if password else '',
        )
    
    @action(detail=True, methods=['post'])
    def deactivate(self, request, pk=None):
        """Deactivate share link"""
        link = self.get_object()
        link.is_active = False
        link.save()
        return Response({'status': 'deactivated'})


class PermissionCheckView(APIView):
    """Check permissions for current user"""
    permission_classes = [IsAuthenticated]
    
    def post(self, request):
        project_id = request.data.get('project_id')
        permission = request.data.get('permission', 'view')
        page_id = request.data.get('page_id')
        
        from projects.models import Project
        project = get_object_or_404(Project, id=project_id)
        
        checker = PermissionChecker(request.user)
        has_permission = checker.has_project_permission(project, permission, page_id)
        effective = checker.get_effective_permissions(project)
        
        return Response({
            'has_permission': has_permission,
            'permission_level': effective['level'],
            'source': 'project_permission' if effective['level'] != 'none' else 'no_access',
        })


class EffectivePermissionsView(APIView):
    """Get effective permissions for current user"""
    permission_classes = [IsAuthenticated]
    
    def get(self, request):
        project_id = request.query_params.get('project_id')
        
        from projects.models import Project
        project = get_object_or_404(Project, id=project_id)
        
        checker = PermissionChecker(request.user)
        permissions = checker.get_effective_permissions(project)
        
        return Response(permissions)


class ValidateShareLinkView(APIView):
    """Validate a share link"""
    permission_classes = []  # Public endpoint
    
    def post(self, request):
        if not getattr(settings, 'SHARE_LINK_ACCESS_ENABLED', True):
            return Response({'error': 'Share links are temporarily unavailable'}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        token = request.data.get('token')
        password = request.data.get('password')

        if not isinstance(token, str) or not token or len(token) > 100:
            return Response({'error': 'Invalid or expired link'}, status=status.HTTP_404_NOT_FOUND)
        
        result = PermissionManager.validate_share_link(token)
        
        if not result:
            return Response(
                {'error': 'Invalid or expired link'},
                status=status.HTTP_404_NOT_FOUND
            )
        
        if result['requires_password']:
            from django.contrib.auth.hashers import check_password, identify_hasher
            link = ShareLink.objects.filter(token=token, is_active=True).first()
            valid_password = False
            if link and password:
                try:
                    identify_hasher(link.password)
                    valid_password = check_password(password, link.password)
                except ValueError:
                    valid_password = password == link.password  # legacy plaintext links remain readable
            if not valid_password:
                return Response(
                    {'error': 'Invalid password'},
                    status=status.HTTP_401_UNAUTHORIZED
                )
        
        # Increment use count
        if not PermissionManager.consume_share_link(token):
            return Response({'error': 'Invalid or expired link'}, status=status.HTTP_404_NOT_FOUND)

        link = ShareLink.objects.filter(token=token, is_active=True).first()
        if not link:
            return Response({'error': 'Invalid or expired link'}, status=status.HTTP_404_NOT_FOUND)
        result['access_token'] = signing.dumps(
            {'link_id': link.pk, 'token': token},
            salt='share-link-access-v1',
        )
        
        return Response(result)


class SharedProjectAccessView(APIView):
    """Token-backed read/export surface; link state is rechecked on every request."""
    permission_classes = []

    def _disabled(self):
        return not getattr(settings, 'SHARE_LINK_ACCESS_ENABLED', True)

    def _get_link(self, request, token):
        grant = request.headers.get('X-Share-Access', '')
        try:
            payload = signing.loads(grant, salt='share-link-access-v1', max_age=3600)
        except signing.BadSignature:
            return None
        if payload.get('token') != token:
            return None
        return ShareLink.objects.filter(
            pk=payload.get('link_id'), token=token, is_active=True,
        ).select_related('project').first() if PermissionManager.validate_share_link(token) else None

    @staticmethod
    def _scoped_design(link):
        design_data = link.project.design_data
        if not link.allowed_pages:
            return design_data
        if isinstance(design_data, dict) and isinstance(design_data.get('pages'), list):
            allowed = {str(page_id) for page_id in link.allowed_pages}
            return {
                **design_data,
                'pages': [
                    page for page in design_data['pages']
                    if isinstance(page, dict) and str(page.get('id')) in allowed
                ],
            }
        # Unknown legacy page schemas are not returned beyond the requested scope.
        return {'pages': []}

    def get(self, request, token):
        if self._disabled():
            return Response({'error': 'Share links are temporarily unavailable'}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        link = self._get_link(request, token)
        if not link:
            return Response({'error': 'Invalid or expired share access'}, status=status.HTTP_404_NOT_FOUND)
        project = link.project
        limited_pages = bool(link.allowed_pages)
        design_data = self._scoped_design(link)
        return Response({
            'id': project.pk,
            'name': project.name,
            'project_type': project.project_type,
            'canvas_width': project.canvas_width,
            'canvas_height': project.canvas_height,
            'canvas_background': project.canvas_background,
            'design_data': design_data,
            'limited_pages': limited_pages,
            'allowed_pages': link.allowed_pages,
            'can_comment': link.can_comment,
            'can_export': link.can_export,
        })

    def post(self, request, token, export_format):
        if self._disabled():
            return Response({'error': 'Share links are temporarily unavailable'}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        link = self._get_link(request, token)
        if not link:
            return Response({'error': 'Invalid or expired share access'}, status=status.HTTP_404_NOT_FOUND)
        if not link.can_export:
            return Response({'error': 'Export is not allowed for this share link'}, status=status.HTTP_403_FORBIDDEN)
        project = link.project
        try:
            from projects.export_service import ExportService
            design_data = self._scoped_design(link)
            if export_format == 'svg':
                output = ExportService.export_to_svg(design_data)
                response = HttpResponse(output, content_type='image/svg+xml')
            elif export_format == 'pdf':
                output = ExportService.export_to_pdf(design_data, project.canvas_width, project.canvas_height)
                response = HttpResponse(output, content_type='application/pdf')
            else:
                return Response({'error': 'Unsupported export format'}, status=status.HTTP_404_NOT_FOUND)
            response['Content-Disposition'] = f'attachment; filename="{project.name}.{export_format}"'
            return response
        except Exception:
            return Response({'error': 'Export failed', 'trace_id': str(uuid.uuid4())}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)
    
    def _send_permission_invite_email(self, permission, user):
        """Send permission invitation email"""
        try:
            from django.core.mail import send_mail
            from django.conf import settings
            
            project_name = permission.project.name if hasattr(permission, 'project') else 'Unknown Project'
            subject = f"Permission granted for {project_name}"
            message = f"""
            You've been granted {permission.permission_level} permissions for the project "{project_name}".
            
            You can now access the project and collaborate.
            
            View project: {settings.FRONTEND_URL}/projects/{permission.project.id}
            
            Best regards,
            AI Design Tool Team
            """
            
            send_mail(
                subject=subject,
                message=message,
                from_email=settings.DEFAULT_FROM_EMAIL,
                recipient_list=[user.email],
                fail_silently=True
            )
        except Exception as e:
            # Log error but don't fail the request
            import logging
            logger = logging.getLogger(__name__)
            logger.error(f"Failed to send permission invite email: {e}")


from django.db import models  # Import at end to avoid circular import  # noqa: E402
