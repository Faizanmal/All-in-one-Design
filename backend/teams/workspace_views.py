import hashlib
import secrets
import uuid
import logging
from datetime import timedelta

from django.contrib.auth.models import User
from django.db import transaction
from django.db.models import Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.text import slugify
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import NotFound, PermissionDenied
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from projects.models import Project
from projects.serializers import ProjectSerializer
from .models import Workspace, WorkspaceMembership, WorkspaceInvitation, WorkspaceAuditEvent
from .workspace_serializers import (
    WorkspaceSerializer, WorkspaceCreateSerializer, WorkspaceMembershipSerializer,
    WorkspaceInvitationSerializer, WorkspaceInviteRequestSerializer, WorkspaceAuditSerializer,
)


logger = logging.getLogger(__name__)


def _membership(workspace, user):
    return WorkspaceMembership.objects.filter(workspace=workspace, user=user, is_active=True).first()


def _require_member(workspace, user):
    membership = _membership(workspace, user)
    if not workspace.is_active or membership is None:
        raise NotFound('Workspace not found.')
    return membership


def _require_admin(workspace, user):
    membership = _require_member(workspace, user)
    if membership.role not in ('owner', 'admin'):
        raise PermissionDenied({'code': 'workspace_role_required', 'required': ['owner', 'admin']})
    return membership


def _audit(workspace, actor, event_type, *, target=None, details=None):
    return WorkspaceAuditEvent.objects.create(
        workspace=workspace,
        workspace_id_snapshot=workspace.pk,
        actor=actor,
        target_user=target,
        event_type=event_type,
        details=details or {},
    )


def _revoke_member_rooms(project_ids, user_id):
    """Close live project sockets after membership removal commits."""
    try:
        from asgiref.sync import async_to_sync
        from channels.layers import get_channel_layer
        layer = get_channel_layer()
        if layer is None:
            return
        for project_id in project_ids:
            for prefix in ('project_collab_', 'canvas_', 'crdt_'):
                async_to_sync(layer.group_send)(f'{prefix}{project_id}', {
                    'type': 'workspace.access_revoked', 'user_id': user_id,
                })
    except Exception:
        logger.exception('Failed to dispatch workspace socket revocation for user=%s', user_id)


class WorkspaceViewSet(viewsets.ModelViewSet):
    permission_classes = [IsAuthenticated]
    serializer_class = WorkspaceSerializer
    http_method_names = ['get', 'post', 'patch', 'head', 'options']

    def get_queryset(self):
        return Workspace.objects.filter(
            is_active=True,
            memberships__user=self.request.user,
            memberships__is_active=True,
        ).select_related('owner').distinct()

    def get_serializer_class(self):
        return WorkspaceCreateSerializer if self.action == 'create' else WorkspaceSerializer

    @transaction.atomic
    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        name = serializer.validated_data['name']
        base_slug = slugify(name)[:180] or 'workspace'
        slug = f'{base_slug}-{uuid.uuid4().hex[:10]}'
        workspace = Workspace.objects.create(
            name=name,
            slug=slug,
            owner=request.user,
            max_members=serializer.validated_data['max_members'],
        )
        WorkspaceMembership.objects.create(workspace=workspace, user=request.user, role='owner')
        _audit(workspace, request.user, 'workspace_created')
        output = WorkspaceSerializer(workspace, context=self.get_serializer_context())
        return Response(output.data, status=status.HTTP_201_CREATED)

    @transaction.atomic
    def perform_update(self, serializer):
        workspace = Workspace.objects.select_for_update().get(pk=self.get_object().pk)
        membership = _require_admin(workspace, self.request.user)
        if workspace.personal:
            raise PermissionDenied({'code': 'personal_workspace_managed_by_owner'})
        if membership.role != 'owner' and 'max_members' in serializer.validated_data:
            raise PermissionDenied({'code': 'owner_role_required'})
        new_limit = serializer.validated_data.get('max_members', workspace.max_members)
        pending = workspace.invitations.filter(status='pending', expires_at__gt=timezone.now()).count()
        active = workspace.memberships.filter(is_active=True).count()
        if new_limit < active + pending:
            raise PermissionDenied({'code': 'member_limit_below_current_usage', 'active': active, 'pending': pending})
        old_limit = workspace.max_members
        serializer.save()
        if new_limit != old_limit:
            _audit(workspace, self.request.user, 'member_limit_changed', details={'from': old_limit, 'to': new_limit})

    @action(detail=True, methods=['post'])
    @transaction.atomic
    def archive(self, request, pk=None):
        workspace = Workspace.objects.select_for_update().get(pk=self.get_object().pk)
        membership = _require_member(workspace, request.user)
        if membership.role != 'owner' or workspace.personal:
            raise PermissionDenied({'code': 'workspace_owner_required'})
        workspace.is_active = False
        workspace.save(update_fields=['is_active', 'updated_at'])
        _audit(workspace, request.user, 'workspace_archived')
        return Response({'status': 'archived'})

    @action(detail=True, methods=['get'])
    def members(self, request, pk=None):
        workspace = self.get_object()
        _require_member(workspace, request.user)
        members = workspace.memberships.filter(is_active=True).select_related('user').order_by('joined_at')
        return Response(WorkspaceMembershipSerializer(members, many=True).data)

    @action(detail=True, methods=['post'])
    @transaction.atomic
    def invite(self, request, pk=None):
        workspace = Workspace.objects.select_for_update().get(pk=self.get_object().pk)
        actor = _require_admin(workspace, request.user)
        serializer = WorkspaceInviteRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        if data['role'] == 'admin' and actor.role != 'owner':
            raise PermissionDenied({'code': 'owner_role_required_for_admin_invite'})
        if data['email'] == request.user.email.casefold():
            return Response({'code': 'already_a_member', 'error': 'You already own or belong to this workspace.'}, status=status.HTTP_409_CONFLICT)

        existing_member = WorkspaceMembership.objects.filter(
            workspace=workspace, user__email__iexact=data['email'], is_active=True,
        ).first()
        if existing_member:
            return Response({'code': 'already_a_member', 'error': 'This person is already a workspace member.'}, status=status.HTTP_409_CONFLICT)

        now = timezone.now()
        # Expired invitations are made terminal before counting or reusing them.
        WorkspaceInvitation.objects.filter(workspace=workspace, status='pending', expires_at__lte=now).update(status='expired')
        current = WorkspaceInvitation.objects.filter(workspace=workspace, status='pending', expires_at__gt=now, email__iexact=data['email']).first()
        if current and not data['resend']:
            body = WorkspaceInvitationSerializer(current).data
            body.update({'code': 'invitation_already_pending', 'trace_id': str(uuid.uuid4())})
            return Response(body, status=status.HTTP_200_OK)
        active_count = workspace.memberships.filter(is_active=True).count()
        pending_count = workspace.invitations.filter(status='pending', expires_at__gt=now).count()
        if not current and active_count + pending_count >= workspace.max_members:
            return Response({'code': 'member_limit_reached', 'error': 'The workspace member limit is full.'}, status=status.HTTP_409_CONFLICT)

        raw_token = secrets.token_urlsafe(32)
        token_hash = hashlib.sha256(raw_token.encode()).hexdigest()
        if current:
            current.status = 'revoked'
            current.save(update_fields=['status'])
        invitation = WorkspaceInvitation.objects.create(
            workspace=workspace,
            email=data['email'],
            role=data['role'],
            token_hash=token_hash,
            invited_by=request.user,
            expires_at=now + timedelta(days=7),
        )
        _audit(workspace, request.user, 'invitation_created', details={'email': data['email'], 'role': data['role'], 'invitation_id': invitation.pk})
        body = WorkspaceInvitationSerializer(invitation).data
        body['token'] = raw_token  # Returned once; only the SHA-256 digest is persisted.
        body['trace_id'] = str(uuid.uuid4())
        return Response(body, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'])
    @transaction.atomic
    def remove_member(self, request, pk=None):
        workspace = Workspace.objects.select_for_update().get(pk=self.get_object().pk)
        actor = _require_admin(workspace, request.user)
        target_id = request.data.get('user_id')
        if not target_id:
            return Response({'code': 'user_id_required', 'error': 'user_id is required.'}, status=status.HTTP_400_BAD_REQUEST)
        target = get_object_or_404(WorkspaceMembership.objects.select_related('user'), workspace=workspace, user_id=target_id, is_active=True)
        if target.role == 'owner' or target.user_id == workspace.owner_id:
            return Response({'code': 'owner_transfer_required', 'error': 'Transfer ownership before removing the owner.'}, status=status.HTTP_409_CONFLICT)
        if actor.role != 'owner' and target.role in ('owner', 'admin'):
            raise PermissionDenied({'code': 'owner_role_required'})
        target_user = target.user
        project_ids = list(Project.objects.filter(workspace=workspace).values_list('id', flat=True))
        target.delete()
        _audit(workspace, request.user, 'member_removed', target=target_user, details={'role': target.role})
        transaction.on_commit(lambda ids=project_ids, uid=target_user.pk: _revoke_member_rooms(ids, uid))
        return Response({'status': 'removed'})

    @action(detail=True, methods=['post'])
    @transaction.atomic
    def update_member_role(self, request, pk=None):
        workspace = Workspace.objects.select_for_update().get(pk=self.get_object().pk)
        actor = _require_admin(workspace, request.user)
        target_id = request.data.get('user_id')
        role = request.data.get('role')
        allowed_roles = {choice[0] for choice in WorkspaceMembership.ROLE_CHOICES} - {'owner'}
        if not target_id or role not in allowed_roles:
            return Response({'code': 'invalid_member_role', 'error': 'user_id and a non-owner role are required.'}, status=status.HTTP_400_BAD_REQUEST)
        if role == 'admin' and actor.role != 'owner':
            raise PermissionDenied({'code': 'owner_role_required_for_admin_assignment'})
        target = get_object_or_404(WorkspaceMembership.objects.select_related('user'), workspace=workspace, user_id=target_id, is_active=True)
        if target.role == 'owner' or target.user_id == workspace.owner_id:
            return Response({'code': 'owner_transfer_required', 'error': 'Use transfer ownership to change the owner.'}, status=status.HTTP_409_CONFLICT)
        old_role = target.role
        target.role = role
        target.save(update_fields=['role', 'updated_at'])
        _audit(workspace, request.user, 'member_role_changed', target=target.user, details={'from': old_role, 'to': role})
        return Response(WorkspaceMembershipSerializer(target).data)

    @action(detail=True, methods=['post'])
    @transaction.atomic
    def transfer_ownership(self, request, pk=None):
        workspace = Workspace.objects.select_for_update().get(pk=self.get_object().pk)
        _require_member(workspace, request.user)
        if workspace.owner_id != request.user.id:
            raise PermissionDenied({'code': 'workspace_owner_required'})
        target = get_object_or_404(WorkspaceMembership.objects.select_related('user'), workspace=workspace, user_id=request.data.get('user_id'), is_active=True)
        old_owner = workspace.owner
        old_membership = WorkspaceMembership.objects.select_for_update().get(workspace=workspace, user=old_owner, is_active=True)
        old_membership.role = 'admin'
        old_membership.save(update_fields=['role', 'updated_at'])
        target.role = 'owner'
        target.save(update_fields=['role', 'updated_at'])
        workspace.owner = target.user
        workspace.save(update_fields=['owner', 'updated_at'])
        # Keep the legacy Team API's owner and role records aligned with the
        # canonical workspace owner so the compatibility routes cannot diverge.
        if workspace.legacy_team_id:
            from .models import Team, TeamMembership
            legacy_team = Team.objects.select_for_update().get(pk=workspace.legacy_team_id)
            legacy_team.owner = target.user
            legacy_team.save(update_fields=['owner', 'updated_at'])
            TeamMembership.objects.update_or_create(
                team=legacy_team, user=old_owner,
                defaults={'role': 'admin', 'is_active': True},
            )
            TeamMembership.objects.update_or_create(
                team=legacy_team, user=target.user,
                defaults={'role': 'owner', 'is_active': True},
            )
        _audit(workspace, request.user, 'ownership_transferred', target=target.user, details={'previous_owner_id': old_owner.pk})
        return Response(WorkspaceSerializer(workspace, context=self.get_serializer_context()).data)

    @action(detail=True, methods=['post'])
    @transaction.atomic
    def revoke_invitation(self, request, pk=None):
        workspace = Workspace.objects.select_for_update().get(pk=self.get_object().pk)
        _require_admin(workspace, request.user)
        invitation = get_object_or_404(WorkspaceInvitation, pk=request.data.get('invitation_id'), workspace=workspace, status='pending')
        invitation.status = 'revoked'
        invitation.save(update_fields=['status'])
        _audit(workspace, request.user, 'invitation_revoked', details={'invitation_id': invitation.pk})
        return Response({'status': 'revoked'})

    @action(detail=True, methods=['get'])
    def audit(self, request, pk=None):
        workspace = self.get_object()
        membership = _require_member(workspace, request.user)
        if membership.role not in ('owner', 'admin'):
            raise PermissionDenied({'code': 'workspace_role_required', 'required': ['owner', 'admin']})
        events = WorkspaceAuditEvent.objects.filter(workspace_id_snapshot=workspace.pk).select_related('actor', 'target_user')[:100]
        return Response(WorkspaceAuditSerializer(events, many=True).data)

    @action(detail=True, methods=['get'])
    def projects(self, request, pk=None):
        workspace = self.get_object()
        _require_member(workspace, request.user)
        projects = Project.objects.filter(workspace=workspace, deleted_at__isnull=True).order_by('-updated_at')
        return Response(ProjectSerializer(projects, many=True, context={'request': request}).data)


class WorkspaceInvitationViewSet(viewsets.ReadOnlyModelViewSet):
    permission_classes = [IsAuthenticated]
    serializer_class = WorkspaceInvitationSerializer
    http_method_names = ['get', 'post', 'head', 'options']

    def get_queryset(self):
        user = self.request.user
        return WorkspaceInvitation.objects.filter(
            workspace__is_active=True,
            email__iexact=user.email,
        ).filter(
            Q(status='pending') | Q(status='accepted', accepted_by=user)
        ).select_related('workspace')

    @action(detail=True, methods=['post'])
    @transaction.atomic
    def accept(self, request, pk=None):
        invitation = get_object_or_404(self.get_queryset().select_for_update(), pk=pk)
        supplied = request.data.get('token', '')
        if not isinstance(supplied, str) or not secrets.compare_digest(
            invitation.token_hash, hashlib.sha256(supplied.encode()).hexdigest(),
        ):
            raise NotFound('Invitation not found.')
        if invitation.status == 'accepted' and invitation.accepted_by_id == request.user.id:
            return Response({'status': 'accepted', 'workspace_id': str(invitation.workspace_id), 'idempotent': True})
        if invitation.status != 'pending':
            return Response({'code': 'invitation_unavailable', 'error': 'This invitation is no longer available.'}, status=status.HTTP_410_GONE)
        if invitation.email.casefold() != request.user.email.casefold():
            raise NotFound('Invitation not found.')
        now = timezone.now()
        if invitation.expires_at <= now:
            invitation.status = 'expired'
            invitation.save(update_fields=['status'])
            return Response({'code': 'invitation_expired', 'error': 'This invitation has expired.'}, status=status.HTTP_410_GONE)
        workspace = Workspace.objects.select_for_update().get(pk=invitation.workspace_id)
        if not workspace.is_active:
            return Response({'code': 'workspace_inactive', 'error': 'This workspace is unavailable.'}, status=status.HTTP_410_GONE)
        existing = WorkspaceMembership.objects.filter(workspace=workspace, user=request.user).first()
        if existing and existing.is_active:
            membership = existing
        else:
            active_count = workspace.memberships.filter(is_active=True).count()
            pending_count = workspace.invitations.filter(status='pending', expires_at__gt=now).count()
            if active_count + pending_count > workspace.max_members:
                return Response({'code': 'member_limit_reached', 'error': 'The workspace member limit is full.'}, status=status.HTTP_409_CONFLICT)
            membership, _ = WorkspaceMembership.objects.update_or_create(
                workspace=workspace, user=request.user,
                defaults={'role': invitation.role, 'is_active': True},
            )
        invitation.status = 'accepted'
        invitation.accepted_by = request.user
        invitation.accepted_at = now
        invitation.save(update_fields=['status', 'accepted_by', 'accepted_at'])
        _audit(workspace, request.user, 'invitation_accepted', target=request.user, details={'invitation_id': invitation.pk, 'role': membership.role})
        return Response({'status': 'accepted', 'workspace_id': str(workspace.pk), 'idempotent': False})
