from rest_framework import viewsets, status
from rest_framework.decorators import api_view, permission_classes, parser_classes, action
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated
from rest_framework.parsers import MultiPartParser, FormParser
from django.db import models
from django.http import FileResponse, Http404
from django.conf import settings
import os
import uuid
import logging
from .models import Asset, ColorPalette, FontFamily
from .serializers import (
    AssetSerializer, AssetUploadSerializer,
    ColorPaletteSerializer, FontFamilySerializer
)
from .storage import get_storage_service
from .safe_pipeline import (
    AssetSafetyError,
    process_upload,
    safe_upload_enabled,
    to_uploaded_file,
)
from projects.models import Project
from projects.object_access import can as project_can

logger = logging.getLogger('assets')


def _trace():
    return str(uuid.uuid4())


def _user_can_access_asset(user, asset) -> bool:
    if asset.project_id:
        try:
            return project_can(user, asset.project, "view")
        except Exception:
            return False
    return asset.user_id == user.id


class AssetViewSet(viewsets.ModelViewSet):
    """ViewSet for managing assets"""
    serializer_class = AssetSerializer
    permission_classes = [IsAuthenticated]
    
    def get_queryset(self):
        user = self.request.user
        project_id = self.request.query_params.get('project_id')
        
        from projects.object_access import filter_visible_projects
        visible = filter_visible_projects(Project.objects.all(), user)
        queryset = Asset.objects.filter(
            models.Q(project__in=visible) | models.Q(project__isnull=True, user=user)
        ).distinct()
        
        if project_id:
            queryset = queryset.filter(project_id=project_id)
        
        return queryset

    @action(detail=True, methods=['get'])
    def content(self, request, pk=None):
        """
        Authorized asset byte stream. Other accounts → 404 (no leak).
        Prefer this over raw /media/ URLs for private assets.
        """
        try:
            asset = Asset.objects.select_related('project').get(pk=pk)
        except Asset.DoesNotExist:
            return Response(
                {'error': 'Not found', 'code': 'asset_not_found', 'trace_id': _trace()},
                status=status.HTTP_404_NOT_FOUND,
            )
        if not _user_can_access_asset(request.user, asset):
            return Response(
                {'error': 'Not found', 'code': 'asset_not_found', 'trace_id': _trace()},
                status=status.HTTP_404_NOT_FOUND,
            )

        url = asset.file_url or ''
        if url.startswith('/media/'):
            rel = url[len('/media/'):].lstrip('/')
            path = os.path.abspath(os.path.join(settings.MEDIA_ROOT, rel))
            if not path.startswith(os.path.abspath(settings.MEDIA_ROOT) + os.sep):
                return Response(
                    {'error': 'Invalid asset path', 'code': 'path_traversal', 'trace_id': _trace()},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if not os.path.isfile(path):
                return Response(
                    {
                        'error': 'Asset file missing',
                        'code': 'asset_file_missing',
                        'trace_id': _trace(),
                        'limits': 'Metadata exists but bytes are gone — re-upload required.',
                    },
                    status=status.HTTP_404_NOT_FOUND,
                )
            return FileResponse(
                open(path, 'rb'),
                content_type=asset.mime_type or 'application/octet-stream',
                as_attachment=False,
                filename=os.path.basename(path),
            )

        # External / S3 URL — do not proxy; return signed intent without leaking to others
        return Response(
            {
                'file_url': url,
                'mime_type': asset.mime_type,
                'code': 'external_url',
                'trace_id': _trace(),
                'limits': 'External storage URL returned only after ownership/project check.',
            }
        )


@api_view(['POST'])
@permission_classes([IsAuthenticated])
@parser_classes([MultiPartParser, FormParser])
def upload_asset(request):
    """
    Upload an asset through the safe processing pipeline.

    POST /api/v1/assets/upload/
    """
    serializer = AssetUploadSerializer(data=request.data)
    if not serializer.is_valid():
        return Response(
            {
                'error': 'Invalid upload payload',
                'code': 'upload_validation',
                'details': serializer.errors,
                'trace_id': _trace(),
            },
            status=status.HTTP_400_BAD_REQUEST,
        )
    
    file_obj = serializer.validated_data['file']
    asset_type = serializer.validated_data['asset_type']
    name = serializer.validated_data.get('name') or getattr(file_obj, 'name', 'upload')
    project_id = serializer.validated_data.get('project_id')
    tags = serializer.validated_data.get('tags', [])
    
    project = None
    if project_id:
        try:
            project = Project.objects.get(id=project_id)
        except Project.DoesNotExist:
            return Response(
                {'error': 'Project not found', 'code': 'project_not_found', 'trace_id': _trace()},
                status=status.HTTP_404_NOT_FOUND,
            )
        if not project_can(request.user, project, 'edit'):
            return Response(
                {
                    'error': 'Not found',
                    'code': 'project_not_found',
                    'trace_id': _trace(),
                },
                status=status.HTTP_404_NOT_FOUND,
            )

    safe = None
    upload_file = file_obj
    width = height = None
    mime_type = getattr(file_obj, 'content_type', None) or 'application/octet-stream'
    file_size = getattr(file_obj, 'size', 0) or 0

    if safe_upload_enabled():
        try:
            safe = process_upload(
                file_obj,
                asset_type,
                user=request.user,
                original_name=getattr(file_obj, 'name', name),
            )
        except AssetSafetyError as exc:
            logger.info(
                'Asset upload rejected code=%s user=%s',
                exc.code,
                request.user.id,
            )
            return Response(
                {
                    'error': exc.message,
                    'code': exc.code,
                    'trace_id': _trace(),
                    'limits': (
                        'Rejected files are not stored. '
                        'Canvas design_data is never replaced by uploads.'
                    ),
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        upload_file = to_uploaded_file(safe)
        width, height = safe.width, safe.height
        mime_type = safe.mime_type
        file_size = safe.file_size
        name = serializer.validated_data.get('name') or safe.filename.split('_', 1)[-1]

    storage_service = get_storage_service()
    file_url = storage_service.upload_asset(
        upload_file,
        asset_type,
        filename=safe.filename if safe else None,
    )
    
    if not file_url:
        return Response(
            {
                'error': 'File upload failed',
                'code': 'storage_failed',
                'trace_id': _trace(),
            },
            status=status.HTTP_500_INTERNAL_SERVER_ERROR,
        )
    
    asset = Asset.objects.create(
        user=request.user,
        project=project,
        name=name,
        asset_type=asset_type if asset_type != 'image' or not safe else 'image',
        file_url=file_url,
        file_size=file_size,
        mime_type=mime_type,
        width=width,
        height=height,
        tags=tags,
    )
    
    data = AssetSerializer(asset).data
    data['trace_id'] = _trace()
    data['safety'] = {
        'pipeline': 'enabled' if safe_upload_enabled() else 'disabled',
        'notes': safe.notes if safe else 'legacy_passthrough',
        'sanitized': bool(safe and safe.sanitized),
        'content_path': f'/api/v1/assets/assets/{asset.id}/content/',
    }
    return Response(data, status=status.HTTP_201_CREATED)


@api_view(['DELETE'])
@permission_classes([IsAuthenticated])
def delete_asset(request, asset_id):
    """Delete an asset"""
    try:
        asset = Asset.objects.get(id=asset_id, user=request.user)
    except Asset.DoesNotExist:
        return Response(
            {'error': 'Asset not found'},
            status=status.HTTP_404_NOT_FOUND
        )
    
    # Delete file from storage
    storage_service = get_storage_service()
    storage_service.delete_file(asset.file_url)
    
    # Delete database record
    asset.delete()
    
    return Response(status=status.HTTP_204_NO_CONTENT)


class ColorPaletteViewSet(viewsets.ModelViewSet):
    """ViewSet for managing color palettes"""
    serializer_class = ColorPaletteSerializer
    permission_classes = [IsAuthenticated]
    
    def get_queryset(self):
        # Show public palettes and user's own palettes
        return ColorPalette.objects.filter(
            models.Q(is_public=True) | models.Q(created_by=self.request.user)
        )
    
    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)


class FontFamilyViewSet(viewsets.ReadOnlyModelViewSet):
    """ViewSet for browsing available fonts"""
    queryset = FontFamily.objects.all()
    serializer_class = FontFamilySerializer
    permission_classes = [IsAuthenticated]
