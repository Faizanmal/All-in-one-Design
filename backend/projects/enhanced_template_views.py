"""
Enhanced template management with marketplace features
"""
import copy

from rest_framework import viewsets, status, filters
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated, AllowAny
from django.db.models import Q, Count, F
from django.shortcuts import get_object_or_404

from .models import DesignTemplate as Template, Project
from .template_serializers import (
    DesignTemplateSerializer as TemplateSerializer,
    DesignTemplateListSerializer as TemplateListSerializer,
)


from rest_framework import serializers as drf_serializers


class TemplateComponentSerializer(drf_serializers.Serializer):
    """Serializer for template component data."""
    id = drf_serializers.CharField(read_only=True)
    name = drf_serializers.CharField(max_length=255)
    component_type = drf_serializers.CharField(max_length=50)
    properties = drf_serializers.JSONField(default=dict)
    position = drf_serializers.JSONField(default=dict)


class TemplateCreateFromProjectSerializer(drf_serializers.Serializer):
    """Serializer for creating a template from an existing project."""
    project_id = drf_serializers.IntegerField()
    name = drf_serializers.CharField(max_length=255)
    description = drf_serializers.CharField(required=False, allow_blank=True, default='')
    category = drf_serializers.CharField(max_length=100, required=False, default='custom')
    tags = drf_serializers.ListField(child=drf_serializers.CharField(), required=False, default=list)
    is_public = drf_serializers.BooleanField(required=False, default=False)


class TemplateComponent:
    """Lightweight DTO for template component data within a template."""
    def __init__(self, name: str = '', component_type: str = '', properties: dict = None, position: dict = None):
        self.name = name
        self.component_type = component_type
        self.properties = properties or {}
        self.position = position or {}


class TemplateViewSet(viewsets.ModelViewSet):
    """
    ViewSet for design templates with marketplace features
    """
    filter_backends = [filters.SearchFilter, filters.OrderingFilter]
    search_fields = ['name', 'description', 'tags']
    ordering_fields = ['created_at', 'use_count', 'name']
    ordering = ['-use_count', '-created_at']
    
    def get_permissions(self):
        if self.action in ['list', 'retrieve', 'popular', 'featured', 'categories']:
            return [AllowAny()]
        return [IsAuthenticated()]
    
    def get_serializer_class(self):
        if self.action == 'list':
            return TemplateListSerializer
        return TemplateSerializer
    
    def get_queryset(self):
        queryset = Template.objects.select_related('created_by')
        
        # Public templates by default
        if not self.request.user.is_authenticated or self.action in ['list', 'retrieve']:
            queryset = queryset.filter(is_public=True)
        else:
            # Show user's own templates plus public ones
            queryset = queryset.filter(
                Q(is_public=True) | Q(created_by=self.request.user)
            )
        
        # Filters
        category = self.request.query_params.get('category')
        is_premium = self.request.query_params.get('premium')
        tags = self.request.query_params.getlist('tags')
        
        if category:
            queryset = queryset.filter(category=category)
        if is_premium is not None:
            queryset = queryset.filter(is_premium=is_premium.lower() == 'true')
        if tags:
            for tag in tags:
                queryset = queryset.filter(tags__contains=[tag])
        
        return queryset.distinct()
    
    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)
    
    @action(detail=False, methods=['get'])
    def popular(self, request):
        """Get most popular templates"""
        limit = int(request.query_params.get('limit', 10))
        templates = Template.objects.filter(
            is_public=True
        ).order_by('-use_count')[:limit]
        
        serializer = TemplateListSerializer(templates, many=True, context={'request': request})
        return Response(serializer.data)
    
    @action(detail=False, methods=['get'])
    def featured(self, request):
        """Get featured templates (AI-generated or curated)"""
        limit = int(request.query_params.get('limit', 10))
        templates = Template.objects.filter(
            is_public=True,
            ai_generated=True
        ).order_by('-created_at')[:limit]
        
        serializer = TemplateListSerializer(templates, many=True, context={'request': request})
        return Response(serializer.data)
    
    @action(detail=False, methods=['get'])
    def categories(self, request):
        """Get all template categories with counts"""
        categories = Template.objects.filter(
            is_public=True
        ).values('category').annotate(
            count=Count('id')
        ).order_by('-count')
        
        return Response(categories)
    
    @action(detail=False, methods=['get'])
    def my_templates(self, request):
        """Get templates created by the current user"""
        templates = Template.objects.filter(
            created_by=request.user
        ).order_by('-created_at')
        
        serializer = self.get_serializer(templates, many=True)
        return Response(serializer.data)
    
    @action(detail=True, methods=['post'])
    def use(self, request, pk=None):
        """Create a new project from this template"""
        template = self.get_object()
        name = request.data.get('name', f"{template.name} - Copy")
        project_type = request.data.get('project_type', 'graphic')
        if not isinstance(name, str) or not name.strip() or project_type not in dict(Project.PROJECT_TYPES):
            return Response({'error': 'A project name and valid project_type are required', 'code': 'invalid_template_clone'}, status=status.HTTP_400_BAD_REQUEST)
        
        # Create project from template
        project = Project.objects.create(
            user=request.user,
            name=name.strip(),
            description=request.data.get('description', template.description),
            project_type=project_type,
            canvas_width=template.canvas_width,
            canvas_height=template.canvas_height,
            canvas_background=template.canvas_background,
            design_data=copy.deepcopy(template.design_data) if template.design_data else {},
            color_palette=copy.deepcopy(template.color_palette) if template.color_palette else [],
            suggested_fonts=copy.deepcopy(template.suggested_fonts) if template.suggested_fonts else [],
        )

        Template.objects.filter(pk=template.pk).update(use_count=F('use_count') + 1)
        
        return Response({
            'status': 'success',
            'message': 'Project created from template',
            'project_id': project.id,
            'project_name': project.name
        }, status=status.HTTP_201_CREATED)
    
    @action(detail=False, methods=['post'])
    def create_from_project(self, request):
        """Create a template from an existing project"""
        serializer = TemplateCreateFromProjectSerializer(data=request.data)
        
        if serializer.is_valid():
            project_id = serializer.validated_data['project_id']
            project = get_object_or_404(Project, id=project_id, user=request.user)
            
            # Create template from project
            template = Template.objects.create(
                name=serializer.validated_data.get('name', f"{project.name} Template"),
                description=serializer.validated_data.get('description', project.description),
                category=serializer.validated_data.get('category', 'social_media'),
                design_data=copy.deepcopy(project.design_data) if project.design_data else {},
                canvas_width=project.canvas_width,
                canvas_height=project.canvas_height,
                canvas_background=project.canvas_background,
                tags=serializer.validated_data.get('tags', []),
                color_palette=copy.deepcopy(project.color_palette) if project.color_palette else [],
                suggested_fonts=copy.deepcopy(project.suggested_fonts) if project.suggested_fonts else [],
                is_premium=serializer.validated_data.get('is_premium', False),
                is_public=serializer.validated_data.get('is_public', False),
                created_by=request.user
            )
            
            return Response(
                TemplateSerializer(template, context={'request': request}).data,
                status=status.HTTP_201_CREATED
            )
        
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
    
    @action(detail=True, methods=['post'])
    def duplicate(self, request, pk=None):
        """Duplicate a template"""
        template = self.get_object()
        
        # Create a copy
        new_template = Template.objects.create(
            name=f"{template.name} (Copy)",
            description=template.description,
            category=template.category,
            design_data=copy.deepcopy(template.design_data) if template.design_data else {},
            canvas_width=template.canvas_width,
            canvas_height=template.canvas_height,
            tags=copy.deepcopy(template.tags) if template.tags else [],
            color_palette=copy.deepcopy(template.color_palette) if template.color_palette else [],
            suggested_fonts=copy.deepcopy(template.suggested_fonts) if template.suggested_fonts else [],
            canvas_background=template.canvas_background,
            is_premium=False,
            is_public=False,
            created_by=request.user
        )
        
        return Response(
            TemplateSerializer(new_template, context={'request': request}).data,
            status=status.HTTP_201_CREATED
        )


class TemplateComponentViewSet(viewsets.ModelViewSet):
    """
    ViewSet for reusable template components
    """
    serializer_class = TemplateComponentSerializer
    filter_backends = [filters.SearchFilter, filters.OrderingFilter]
    search_fields = ['name', 'component_type']
    ordering_fields = ['created_at', 'name']
    ordering = ['-created_at']
    
    def get_permissions(self):
        if self.action in ['list', 'retrieve']:
            return [AllowAny()]
        return [IsAuthenticated()]
    
    def get_queryset(self):
        queryset = TemplateComponent.objects.filter(is_public=True)
        
        # Filter by component type
        component_type = self.request.query_params.get('type')
        if component_type:
            queryset = queryset.filter(component_type=component_type)
        
        return queryset
    
    @action(detail=False, methods=['get'])
    def types(self, request):
        """Get all component types with counts"""
        types = TemplateComponent.objects.filter(
            is_public=True
        ).values('component_type').annotate(
            count=Count('id')
        ).order_by('component_type')
        
        return Response(types)
