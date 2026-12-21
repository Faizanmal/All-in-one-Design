from rest_framework import serializers
from django.contrib.auth.models import User
from .models import Workspace, WorkspaceMembership, WorkspaceInvitation, WorkspaceAuditEvent


class WorkspaceMemberUserSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ('id', 'username', 'email', 'first_name', 'last_name')


class WorkspaceMembershipSerializer(serializers.ModelSerializer):
    user = WorkspaceMemberUserSerializer(read_only=True)

    class Meta:
        model = WorkspaceMembership
        fields = ('id', 'user', 'role', 'is_active', 'joined_at')
        read_only_fields = fields


class WorkspaceSerializer(serializers.ModelSerializer):
    owner = WorkspaceMemberUserSerializer(read_only=True)
    member_count = serializers.IntegerField(read_only=True)
    my_role = serializers.SerializerMethodField()

    class Meta:
        model = Workspace
        fields = ('id', 'name', 'slug', 'owner', 'personal', 'is_active', 'max_members', 'member_count', 'my_role', 'created_at')
        read_only_fields = ('id', 'slug', 'owner', 'personal', 'is_active', 'member_count', 'my_role', 'created_at')

    def get_my_role(self, obj):
        user = self.context['request'].user
        return obj.memberships.filter(user=user, is_active=True).values_list('role', flat=True).first()

    def validate_max_members(self, value):
        if value < 1 or value > 500:
            raise serializers.ValidationError('Member limit must be between 1 and 500.')
        return value


class WorkspaceCreateSerializer(serializers.ModelSerializer):
    class Meta:
        model = Workspace
        fields = ('name', 'max_members')

    def validate_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError('Workspace name is required.')
        return value

    def validate_max_members(self, value):
        if value < 2 or value > 500:
            raise serializers.ValidationError('Shared workspace member limit must be between 2 and 500.')
        return value


class WorkspaceInviteRequestSerializer(serializers.Serializer):
    email = serializers.EmailField()
    role = serializers.ChoiceField(choices=[('admin', 'Admin'), ('editor', 'Editor'), ('commenter', 'Commenter'), ('viewer', 'Viewer')])
    resend = serializers.BooleanField(required=False, default=False)

    def validate_email(self, value):
        return value.strip().casefold()


class WorkspaceInvitationSerializer(serializers.ModelSerializer):
    workspace_name = serializers.CharField(source='workspace.name', read_only=True)
    class Meta:
        model = WorkspaceInvitation
        fields = ('id', 'workspace', 'workspace_name', 'email', 'role', 'status', 'expires_at', 'created_at')
        read_only_fields = fields


class WorkspaceInviteCreatedSerializer(WorkspaceInvitationSerializer):
    token = serializers.CharField(read_only=True)

    class Meta(WorkspaceInvitationSerializer.Meta):
        fields = WorkspaceInvitationSerializer.Meta.fields + ('token',)


class WorkspaceAuditSerializer(serializers.ModelSerializer):
    actor_name = serializers.CharField(source='actor.username', read_only=True, allow_null=True)
    target_name = serializers.CharField(source='target_user.username', read_only=True, allow_null=True)

    class Meta:
        model = WorkspaceAuditEvent
        fields = ('id', 'workspace_id_snapshot', 'actor_name', 'target_name', 'event_type', 'details', 'trace_id', 'created_at')
        read_only_fields = fields
