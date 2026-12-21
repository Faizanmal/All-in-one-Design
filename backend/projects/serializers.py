from rest_framework import serializers
from rest_framework.reverse import reverse
import uuid
from .models import Project, DesignComponent, ProjectVersion, ExportTemplate, ExportJob
from .design_schema import DesignDataError, normalize_design_data, load_design_for_editor
from teams.models import Workspace, WorkspaceMembership


class DesignComponentSerializer(serializers.ModelSerializer):
    class Meta:
        model = DesignComponent
        fields = '__all__'


class ProjectSerializer(serializers.ModelSerializer):
    components = DesignComponentSerializer(many=True, read_only=True)
    user_name = serializers.CharField(source='user.username', read_only=True)
    collaborator_names = serializers.SerializerMethodField()
    design_compat = serializers.SerializerMethodField()
    workspace = serializers.UUIDField(source='workspace_id', read_only=True, allow_null=True)
    
    class Meta:
        model = Project
        fields = '__all__'
        read_only_fields = (
            'user', 'workspace', 'created_at', 'updated_at', 'content_revision', 'deleted_at',
        )
    
    def get_collaborator_names(self, obj):
        return [user.username for user in obj.collaborators.all()]

    def get_design_compat(self, obj):
        from .design_schema import describe_compatibility
        return describe_compatibility(obj.design_data)

    def to_representation(self, instance):
        data = super().to_representation(instance)
        try:
            loaded, warnings = load_design_for_editor(instance.design_data)
            data['design_data'] = loaded
            if warnings:
                data.setdefault('design_compat', {})
                if isinstance(data['design_compat'], dict):
                    data['design_compat'] = {
                        **data['design_compat'],
                        'warnings': warnings,
                    }
        except DesignDataError as exc:
            # Honest limit: do not invent editable content from corrupt storage.
            data['design_data'] = None
            data['design_compat'] = {
                'ok': False,
                'error': exc.code,
                'message': exc.message,
                'editable': False,
                'trace_id': str(uuid.uuid4()),
            }
        return data

    def update(self, instance, validated_data):
        if 'design_data' in validated_data:
            validated_data['design_data'] = normalize_design_data(
                validated_data['design_data'],
                previous=instance.design_data if isinstance(instance.design_data, dict) else None,
            )
        return super().update(instance, validated_data)


class ProjectCreateSerializer(serializers.ModelSerializer):
    workspace_id = serializers.UUIDField(write_only=True, required=False)
    workspace = serializers.UUIDField(source='workspace_id', read_only=True, allow_null=True)

    class Meta:
        model = Project
        fields = (
            'id',
            'name',
            'description',
            'project_type',
            'canvas_width',
            'canvas_height',
            'canvas_background',
            'ai_prompt',
            'workspace',
            'workspace_id',
        )
        read_only_fields = ('id',)
    
    def create(self, validated_data):
        validated_data['user'] = self.context['request'].user
        validated_data['workspace'] = validated_data.pop('workspace_id', None)
        return super().create(validated_data)

    def validate_workspace_id(self, value):
        user = self.context['request'].user
        membership = WorkspaceMembership.objects.filter(
            workspace_id=value,
            workspace__is_active=True,
            user=user,
            is_active=True,
            role__in=('owner', 'admin', 'editor'),
        ).select_related('workspace').first()
        if not membership:
            raise serializers.ValidationError('Workspace is unavailable or your role cannot create projects there.')
        return membership.workspace


class ProjectVersionSerializer(serializers.ModelSerializer):
    created_by_name = serializers.CharField(source='created_by.username', read_only=True)
    
    class Meta:
        model = ProjectVersion
        fields = '__all__'
        read_only_fields = ('created_at', 'created_by')


class ExportTemplateSerializer(serializers.ModelSerializer):
    user_name = serializers.CharField(source='user.username', read_only=True)
    format_display = serializers.CharField(source='get_format_display', read_only=True)
    quality_display = serializers.CharField(source='get_quality_display', read_only=True)
    
    class Meta:
        model = ExportTemplate
        fields = '__all__'
        read_only_fields = ('user', 'created_at', 'updated_at', 'use_count')


class ExportJobSerializer(serializers.ModelSerializer):
    user_name = serializers.CharField(source='user.username', read_only=True)
    template_name = serializers.CharField(source='template.name', read_only=True, allow_null=True)
    project_count = serializers.SerializerMethodField()
    progress_percentage = serializers.ReadOnlyField()
    duration = serializers.ReadOnlyField()
    status_display = serializers.CharField(source='get_status_display', read_only=True)
    file_url = serializers.SerializerMethodField()
    
    class Meta:
        model = ExportJob
        fields = '__all__'
        read_only_fields = ('user', 'created_at', 'started_at', 'completed_at', 
                           'total_projects', 'completed_projects', 'failed_projects',
                           'file_size', 'error_message', 'error_details')
    
    def get_project_count(self, obj):
        return obj.projects.count()
    
    def get_file_url(self, obj):
        if obj.output_file:
            # Expose only the authenticated owner-scoped download action, never
            # a storage URL that could be copied or bypass job authorization.
            return reverse('export-job-download', kwargs={'pk': obj.pk}, request=self.context.get('request'))
        return None
