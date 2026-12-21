"""
Magic Resize API Views

Provides endpoints for one-click design resizing to multiple formats.
"""
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework import status
from django.shortcuts import get_object_or_404
from django.db import transaction
from django.conf import settings
import uuid
import hashlib
from .models import CampaignVariant, CampaignVariantSet, Project
from .magic_resize_service import MagicResizeService, FORMAT_PRESETS
from .object_access import can
from .campaign_variant_service import collect_shared_copy_map, set_source_copy_text, set_variant_copy_text, tag_variant_shared_copies


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def resize_presets(request):
    """
    List all available resize format presets.
    
    GET /api/v1/projects/resize/presets/
    Query params:
        category: Filter by category (social, ads, print, presentation, web)
    """
    service = MagicResizeService()
    category = request.query_params.get('category')
    presets = service.get_presets(category=category)
    categories = service.get_categories()
    return Response({
        'presets': presets,
        'categories': categories,
        'campaign_variants_enabled': getattr(settings, 'CAMPAIGN_VARIANTS_ENABLED', True),
    })


@api_view(['POST'])
@permission_classes([IsAuthenticated])
def resize_project(request, project_id):
    """
    Resize a project's design to one or more target formats.
    
    POST /api/v1/projects/resize/<project_id>/
    Body:
        formats: list of format keys (e.g. ["instagram_post", "facebook_cover"])
        strategy: 'smart' (default), 'scale', 'center', 'fill'
        create_copies: bool (default True) — create new projects for each format
    """
    project = get_object_or_404(Project, id=project_id)
    
    # Resizing persists copies, so require the same explicit export scope used
    # for copying project content (owner/collaborator/public export policy).
    user = request.user
    if not can(user, project, 'export'):
        return Response(
            {'error': 'project_not_exportable', 'code': 'project_not_exportable', 'trace_id': str(uuid.uuid4())},
            status=status.HTTP_404_NOT_FOUND,
        )

    formats = request.data.get('formats', [])
    strategy = request.data.get('strategy', 'smart')
    create_copies = request.data.get('create_copies', True)
    create_campaign = request.data.get('create_campaign', False)
    idempotency_key = None

    if not isinstance(formats, list) or not formats or len(formats) > 12:
        return Response(
            {'error': 'Provide between 1 and 12 target formats', 'code': 'invalid_formats', 'trace_id': str(uuid.uuid4())},
            status=status.HTTP_400_BAD_REQUEST,
        )
    formats = list(dict.fromkeys(formats))
    if strategy not in {'smart', 'scale', 'center', 'fill'} or not isinstance(create_copies, bool) or not isinstance(create_campaign, bool):
        return Response({'error': 'Invalid resize strategy or create_copies value', 'code': 'invalid_resize_options'}, status=status.HTTP_400_BAD_REQUEST)
    if create_campaign and (not create_copies or not can(user, project, 'edit')):
        return Response({'error': 'campaign_edit_scope_required', 'code': 'campaign_edit_scope_required', 'trace_id': str(uuid.uuid4())}, status=status.HTTP_404_NOT_FOUND)
    if create_campaign and not getattr(settings, 'CAMPAIGN_VARIANTS_ENABLED', True):
        return Response({'error': 'Campaign variant creation is disabled.', 'code': 'campaign_variants_disabled', 'trace_id': str(uuid.uuid4())}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
    if create_campaign and request.data.get('idempotency_key') is not None:
        try:
            idempotency_key = uuid.UUID(str(request.data['idempotency_key']))
        except (ValueError, TypeError, AttributeError):
            return Response({'error': 'Invalid campaign request key', 'code': 'invalid_idempotency_key', 'trace_id': str(uuid.uuid4())}, status=status.HTTP_400_BAD_REQUEST)
        existing = CampaignVariantSet.objects.filter(owner=user, source_project=project, idempotency_key=idempotency_key).first()
        if existing:
            return _campaign_creation_response(existing, user, strategy)

    # Validate formats
    invalid = [f for f in formats if f not in FORMAT_PRESETS]
    if invalid:
        return Response(
            {'error': f'Unknown formats: {", ".join(invalid)}'},
            status=status.HTTP_400_BAD_REQUEST,
        )

    service = MagicResizeService()
    results = service.batch_resize(
        design_data=project.design_data or {},
        source_width=project.canvas_width,
        source_height=project.canvas_height,
        target_formats=formats,
        strategy=strategy,
    )
    warnings_by_format = {
        fmt: service.layout_warnings(data, FORMAT_PRESETS[fmt]['width'], FORMAT_PRESETS[fmt]['height'])
        for fmt, data in results.items() if 'error' not in data
    }

    created_projects = []
    campaign = None
    if create_copies:
        try:
            with transaction.atomic():
                if create_campaign:
                    copy_map = collect_shared_copy_map(project.design_data or {})
                    campaign = CampaignVariantSet.objects.create(owner=user, source_project=project, shared_copy_map=copy_map, idempotency_key=idempotency_key)
                    CampaignVariant.objects.create(campaign=campaign, project=project, format='source', is_source=True)
                for fmt_key, resized_data in results.items():
                    if 'error' in resized_data:
                        continue
                    preset = FORMAT_PRESETS[fmt_key]
                    if create_campaign:
                        resized_data = tag_variant_shared_copies(resized_data, copy_map)
                    new_project = Project.objects.create(
                        user=user,
                        workspace=project.workspace,
                        name=f"{project.name} — {preset['name']}",
                        description=f"Auto-resized from '{project.name}' to {preset['name']}",
                        project_type=project.project_type,
                        canvas_width=preset['width'],
                        canvas_height=preset['height'],
                        canvas_background=project.canvas_background,
                        design_data=resized_data,
                        ai_prompt=project.ai_prompt,
                        color_palette=project.color_palette,
                        suggested_fonts=project.suggested_fonts,
                    )
                    created_projects.append({
                        'id': new_project.id,
                        'name': new_project.name,
                        'format': fmt_key,
                        'width': preset['width'],
                        'height': preset['height'],
                        'warnings': warnings_by_format.get(fmt_key, []),
                    })
                    if create_campaign and campaign:
                        CampaignVariant.objects.create(campaign=campaign, project=new_project, format=fmt_key)
                if campaign and not created_projects:
                    raise ValueError('No campaign variants could be created.')
        except ValueError as error:
            return Response({'error': str(error), 'code': 'invalid_campaign_document', 'trace_id': str(uuid.uuid4())}, status=status.HTTP_400_BAD_REQUEST)
        except Exception:
            # A concurrent retry with the same key may win the unique insert.
            existing = CampaignVariantSet.objects.filter(owner=user, source_project=project, idempotency_key=idempotency_key).first() if idempotency_key else None
            if existing:
                return _campaign_creation_response(existing, user, strategy)
            return Response({'error': 'resize_save_failed', 'code': 'resize_save_failed', 'trace_id': str(uuid.uuid4())}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

    return Response({
        'source_project': project.id,
        'strategy': strategy,
        'resized_formats': list(results.keys()),
        'created_projects': created_projects,
        'warnings_by_format': warnings_by_format,
        'results': {k: v for k, v in results.items() if 'error' not in v} if not create_copies else {},
        'errors': {k: v['error'] for k, v in results.items() if 'error' in v},
        'campaign': _campaign_payload(campaign, user) if campaign else None,
    })


def _campaign_creation_response(campaign, user, strategy):
    created_projects = []
    for link in campaign.variants.select_related('project').filter(is_source=False):
        project = link.project
        created_projects.append({
            'id': project.id, 'name': project.name, 'format': link.format,
            'width': project.canvas_width, 'height': project.canvas_height,
            'warnings': [],
        })
    return Response({
        'source_project': campaign.source_project_id,
        'strategy': strategy,
        'resized_formats': [item['format'] for item in created_projects],
        'created_projects': created_projects,
        'warnings_by_format': {},
        'results': {}, 'errors': {},
        'campaign': _campaign_payload(campaign, user),
        'idempotent_replay': True,
    })


def _source_copy_node(document, entry):
    from .campaign_variant_service import _at_path, _root_collection, _walk
    collection, roots = _root_collection(document)
    if entry.get('source_node_id'):
        matches = [node for node, _ in _walk(roots) if node.get('id') == entry['source_node_id']]
        if len(matches) == 1:
            return matches[0]
    return _at_path(document, collection, entry['source_path'])


def _campaign_payload(campaign, user):
    if not campaign or not can(user, campaign.source_project, 'view'):
        return None
    members = list(campaign.variants.select_related('project').order_by('-is_source', 'project_id'))
    visible = [member for member in members if can(user, member.project, 'view')]
    source_document = campaign.source_project.design_data or {}
    shared_copies = []
    for copy_id, entry in campaign.shared_copy_map.items():
        try:
            node = _source_copy_node(source_document, entry)
            shared_copies.append({'id': copy_id, 'label': entry.get('label') or 'Text copy', 'text': node.get('text', '')})
        except (ValueError, TypeError, KeyError):
            shared_copies.append({'id': copy_id, 'label': entry.get('label') or 'Text copy', 'text': '', 'stale': True})
    return {
        'id': str(campaign.id),
        'source_project_id': campaign.source_project_id,
        'editable': len(visible) == len(members) and all(can(user, member.project, 'edit') for member in visible),
        'shared_copies': shared_copies,
        'variants': [{
            'project_id': member.project_id,
            'name': member.project.name,
            'format': member.format,
            'is_source': member.is_source,
            'width': member.project.canvas_width,
            'height': member.project.canvas_height,
            'content_revision': member.project.content_revision,
        } for member in visible],
    }


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def campaign_variants(request, project_id):
    project = get_object_or_404(Project, id=project_id)
    if not can(request.user, project, 'view'):
        return Response({'code': 'campaign_not_found'}, status=status.HTTP_404_NOT_FOUND)
    links = CampaignVariant.objects.filter(project=project).select_related('campaign__source_project')
    campaigns = [item for link in links if (item := _campaign_payload(link.campaign, request.user))]
    return Response({'campaigns': campaigns})


@api_view(['POST'])
@permission_classes([IsAuthenticated])
def update_campaign_shared_copy(request, campaign_id):
    trace_id = str(uuid.uuid4())
    if not getattr(settings, 'CAMPAIGN_VARIANTS_ENABLED', True):
        return Response({'code': 'campaign_variants_disabled', 'trace_id': trace_id}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
    text = request.data.get('text')
    copy_id = request.data.get('copy_id')
    expected = request.data.get('expected_revisions')
    if not isinstance(text, str) or len(text) > 500 or not isinstance(copy_id, str) or not isinstance(expected, dict):
        return Response({'code': 'invalid_campaign_copy', 'trace_id': trace_id}, status=status.HTTP_400_BAD_REQUEST)
    try:
        with transaction.atomic():
            campaign = CampaignVariantSet.objects.select_for_update().filter(pk=campaign_id).first()
            if not campaign:
                return Response({'code': 'campaign_not_found', 'trace_id': trace_id}, status=status.HTTP_404_NOT_FOUND)
            links = list(CampaignVariant.objects.filter(campaign=campaign).values_list('project_id', 'is_source'))
            project_ids = [project_id for project_id, _ in links]
            projects = {project.id: project for project in Project.objects.select_for_update().filter(id__in=project_ids).order_by('id')}
            if len(projects) != len(set(project_ids)) or any(not can(request.user, project, 'edit') for project in projects.values()):
                return Response({'code': 'campaign_not_found', 'trace_id': trace_id}, status=status.HTTP_404_NOT_FOUND)
            if set(expected.keys()) != {str(project_id) for project_id in project_ids}:
                return Response({'code': 'campaign_revision_conflict', 'trace_id': trace_id}, status=status.HTTP_409_CONFLICT)
            current = {str(project_id): projects[project_id].content_revision for project_id in project_ids}
            if any(isinstance(expected.get(key), bool) or not isinstance(expected.get(key), int) or expected[key] != revision for key, revision in current.items()):
                return Response({'code': 'campaign_revision_conflict', 'trace_id': trace_id, 'current_revisions': current}, status=status.HTTP_409_CONFLICT)
            entry = campaign.shared_copy_map.get(copy_id)
            if not isinstance(entry, dict):
                return Response({'code': 'shared_copy_not_found', 'trace_id': trace_id}, status=status.HTTP_404_NOT_FOUND)
            prepared = {}
            for project_id, is_source in links:
                project = projects[project_id]
                prepared[project_id] = set_source_copy_text(project.design_data or {}, entry, text) if is_source else set_variant_copy_text(project.design_data or {}, copy_id, text)
            for project_id, design_data in prepared.items():
                project = projects[project_id]
                if project.design_data == design_data:
                    continue
                from .models import ProjectVersion
                latest = project.versions.order_by('-version_number').first()
                next_version = (latest.version_number + 1) if latest else 1
                if project.versions.count() >= 50:
                    oldest = project.versions.order_by('version_number').first()
                    if oldest:
                        oldest.delete()
                ProjectVersion.objects.create(
                    project=project,
                    version_number=next_version,
                    design_data=project.design_data,
                    created_by=request.user,
                )
                project.design_data = design_data
                project.content_revision += 1
                project.save(update_fields=['design_data', 'content_revision', 'updated_at'])
            entry['source_text_sha256'] = hashlib.sha256(text.encode('utf-8')).hexdigest()
            campaign.shared_copy_map[copy_id] = entry
            campaign.save(update_fields=['shared_copy_map', 'updated_at'])
            revisions = {str(project_id): project.content_revision for project_id, project in projects.items()}
        source = projects[campaign.source_project_id]
        return Response({
            'campaign_id': str(campaign_id), 'copy_id': copy_id, 'text': text,
            'content_revisions': revisions,
            'source_project': {'id': source.id, 'content_revision': source.content_revision, 'design_data': source.design_data},
            'updated_projects': [
                {'id': project.id, 'content_revision': project.content_revision, 'design_data': project.design_data}
                for project in projects.values()
            ],
        })
    except (ValueError, TypeError, KeyError) as error:
        return Response({'code': 'campaign_copy_stale', 'detail': str(error), 'trace_id': trace_id}, status=status.HTTP_409_CONFLICT)


@api_view(['POST'])
@permission_classes([IsAuthenticated])
def resize_preview(request):
    """
    Preview a resize without saving — returns the resized design data.
    
    POST /api/v1/projects/resize/preview/
    Body:
        design_data: dict
        source_width: int
        source_height: int
        target_format: str
        strategy: str (default 'smart')
    """
    project_id = request.data.get('project_id')
    if project_id is not None:
        project = get_object_or_404(Project, id=project_id)
        if not can(request.user, project, 'export'):
            return Response({'error': 'project_not_exportable', 'code': 'project_not_exportable', 'trace_id': str(uuid.uuid4())}, status=status.HTTP_404_NOT_FOUND)
        design_data = project.design_data or {}
        source_width, source_height = project.canvas_width, project.canvas_height
    else:
        design_data = request.data.get('design_data', {})
        source_width = request.data.get('source_width', 1920)
        source_height = request.data.get('source_height', 1080)
    target_format = request.data.get('target_format')
    strategy = request.data.get('strategy', 'smart')

    if not target_format:
        return Response(
            {'error': 'target_format is required'},
            status=status.HTTP_400_BAD_REQUEST,
        )

    service = MagicResizeService()
    try:
        result = service.resize(design_data, source_width, source_height, target_format, strategy)
        preset = FORMAT_PRESETS.get(target_format, {})
        return Response({
            'design_data': result,
            'target_width': preset.get('width'),
            'target_height': preset.get('height'),
            'format': target_format,
            'strategy': strategy,
            'warnings': service.layout_warnings(result, preset['width'], preset['height']),
        })
    except ValueError as exc:
        return Response({'error': str(exc), 'code': 'invalid_resize_input', 'trace_id': str(uuid.uuid4())}, status=status.HTTP_400_BAD_REQUEST)
