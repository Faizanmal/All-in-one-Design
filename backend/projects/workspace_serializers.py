"""Model-backed forms with project ownership checks for feature workspaces."""
from rest_framework import serializers


def can_edit_resource(obj, user, seen=None):
    seen = set() if seen is None else seen
    key = (obj._meta.label, obj.pk)
    if key in seen:
        return True
    seen.add(key)
    if obj._meta.label == 'projects.Project':
        return obj.user_id == user.pk or obj.collaborators.filter(pk=user.pk).exists()
    for name in ('project', 'animation_project', 'composition', 'layer', 'track',
                 'component_set', 'variant', 'property', 'branch', 'review', 'commit'):
        parent = getattr(obj, name, None)
        if parent is not None and hasattr(parent, '_meta'):
            return can_edit_resource(parent, user, seen)
    for name in ('user_id', 'created_by_id', 'owner_id'):
        owner = getattr(obj, name, None)
        if owner is not None:
            return owner == user.pk
    return False


class WorkspaceModelSerializer(serializers.ModelSerializer):
    def validate(self, attrs):
        request = self.context.get('request')
        if request:
            for name, value in attrs.items():
                if hasattr(value, '_meta') and not can_edit_resource(value, request.user):
                    raise serializers.ValidationError({name: 'Choose a resource in a project you can edit.'})
        return attrs


def model_serializer(model, name=None):
    readonly = ('id', 'user', 'created_by', 'author', 'reviewer', 'created_at', 'updated_at',
                'commit_hash', 'short_hash', 'variant_key', 'use_count', 'instance_count')
    meta = type('Meta', (), {'model': model, 'fields': '__all__', 'read_only_fields': readonly})
    return type(name or model.__name__ + 'Serializer', (WorkspaceModelSerializer,), {'Meta': meta})
