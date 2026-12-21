"""Strict schema for optional client-side activity events."""
import re
from rest_framework import serializers

from .models import UserActivity


SENSITIVE_KEYS = {
    'email', 'password', 'token', 'access_token', 'refresh_token', 'secret',
    'prompt', 'query', 'content', 'text', 'message', 'name', 'url', 'ip',
    'ip_address', 'user_agent', 'authorization', 'cookie', 'phone',
}
METADATA_FIELDS = {
    'login': {}, 'logout': {},
    'project_create': {'project_id': int, 'project_type': str, 'workspace_id': str},
    'project_update': {'project_id': int, 'workspace_id': str},
    'project_delete': {'project_id': int, 'workspace_id': str},
    'project_export': {'project_id': int, 'format': str, 'workspace_id': str},
    'ai_generation': {'service_type': str, 'success': bool},
    'asset_upload': {'asset_type': str},
    'template_use': {'template_id': int},
    'collaboration_invite': {'project_id': int, 'role': str, 'workspace_id': str},
    'activation': {'workspace_id': str, 'milestone': str},
    'design_edit': {'project_id': int, 'workspace_id': str, 'operation_count': int},
    'editor_error': {'project_id': int, 'workspace_id': str, 'category': str, 'code': str},
    'brand_component_reuse': {'project_id': int, 'workspace_id': str, 'component_id': str},
    'retention_return': {'workspace_id': str, 'day_bucket': str},
    'search_activity': {'search_type': str, 'result_count': int, 'workspace_id': str},
}
ALLOWED_ENUMS = {
    ('project_create', 'project_type'): {'graphic', 'ui_ux', 'logo'},
    ('project_create', 'project_type'): {'graphic', 'ui_ux', 'logo'},
    ('project_export', 'format'): {
        'png', 'jpg', 'jpeg', 'svg', 'pdf', 'json', 'figma_json',
        'svg_optimized', 'social_pack', 'print_ready_pdf', 'batch_zip', 'template',
    },
    ('ai_generation', 'service_type'): {
        'layout_generation', 'logo_generation', 'image_generation',
        'color_palette', 'font_suggestion', 'design_refinement',
    },
    ('asset_upload', 'asset_type'): {'image', 'vector', 'font', 'document', 'video'},
    ('collaboration_invite', 'role'): {'owner', 'admin', 'editor', 'commenter', 'viewer'},
    ('activation', 'milestone'): {'first_project', 'first_edit', 'first_export'},
    ('editor_error', 'category'): {'save', 'export', 'network', 'validation', 'unknown'},
    ('retention_return', 'day_bucket'): {'1d', '7d', '30d'},
    ('search_activity', 'search_type'): {'projects', 'assets', 'templates', 'teams', 'global'},
}


def sensitive_paths(value, prefix=''):
    if isinstance(value, dict):
        for key, nested in value.items():
            normalized = str(key).strip().lower().replace('-', '_')
            path = f'{prefix}.{key}' if prefix else str(key)
            if normalized in SENSITIVE_KEYS or any(term in normalized for term in ('token', 'password', 'secret')):
                yield path
            yield from sensitive_paths(nested, path)
    elif isinstance(value, list):
        for index, nested in enumerate(value):
            yield from sensitive_paths(nested, f'{prefix}[{index}]')


class TrackActivitySerializer(serializers.Serializer):
    activity_type = serializers.ChoiceField(choices=UserActivity.ACTIVITY_TYPES)
    metadata = serializers.JSONField(required=False, default=dict)
    duration_ms = serializers.IntegerField(required=False, allow_null=True, min_value=0, max_value=86_400_000)
    idempotency_key = serializers.RegexField(r'^[A-Za-z0-9._:-]{1,80}$', required=False)

    def validate_metadata(self, value):
        if not isinstance(value, dict):
            raise serializers.ValidationError('Metadata must be an object.')
        if len(str(value).encode('utf-8')) > 4096:
            raise serializers.ValidationError('Metadata exceeds the 4 KiB limit.')
        sensitive = list(sensitive_paths(value))
        if sensitive:
            raise serializers.ValidationError({'sensitive_fields': sensitive})
        return value

    def validate(self, attrs):
        event_type = attrs['activity_type']
        metadata = attrs.get('metadata', {})
        schema = METADATA_FIELDS[event_type]
        unknown = sorted(set(metadata) - set(schema))
        if unknown:
            raise serializers.ValidationError({'metadata': {'unsupported_fields': unknown}})
        for key, value in metadata.items():
            expected = schema[key]
            if expected is int and (not isinstance(value, int) or isinstance(value, bool) or value < 0):
                raise serializers.ValidationError({'metadata': {key: 'Must be a non-negative integer.'}})
            if expected is str and (not isinstance(value, str) or len(value) > 40):
                raise serializers.ValidationError({'metadata': {key: 'Must be a string of at most 40 characters.'}})
            if expected is bool and not isinstance(value, bool):
                raise serializers.ValidationError({'metadata': {key: 'Must be a boolean.'}})
            allowed = ALLOWED_ENUMS.get((event_type, key))
            if allowed is not None and value not in allowed:
                raise serializers.ValidationError({'metadata': {key: 'Contains an unsupported value.'}})
            if key == 'workspace_id':
                import uuid
                try:
                    uuid.UUID(value)
                except (ValueError, TypeError, AttributeError):
                    raise serializers.ValidationError({'metadata': {key: 'Must be a workspace UUID.'}})
            if key in ('component_id', 'code') and (not value or len(value) > 80):
                raise serializers.ValidationError({'metadata': {key: 'Must be a non-empty stable identifier of at most 80 characters.'}})
            if key in ('component_id', 'code') and not re.fullmatch(r'[A-Za-z0-9._:/-]{1,40}', value):
                raise serializers.ValidationError({'metadata': {key: 'Must contain only identifier characters.'}})
            if key in ('operation_count', 'result_count') and value < 0:
                raise serializers.ValidationError({'metadata': {key: 'Must be non-negative.'}})
        return attrs
