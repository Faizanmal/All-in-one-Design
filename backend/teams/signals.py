"""Maintain a personal workspace for accounts created after the data migration."""
from django.conf import settings
from django.db.models.signals import post_save
from django.dispatch import receiver


@receiver(post_save, sender=settings.AUTH_USER_MODEL)
def ensure_personal_workspace(sender, instance, created, raw=False, **kwargs):
    if not created or raw:
        return
    from .models import Workspace, WorkspaceMembership
    workspace, _ = Workspace.objects.get_or_create(
        slug=f'personal-{instance.pk}',
        defaults={
            'name': f"{instance.get_username()}'s workspace",
            'owner_id': instance.pk,
            'personal': True,
            'max_members': 1,
        },
    )
    WorkspaceMembership.objects.get_or_create(
        workspace=workspace,
        user=instance,
        defaults={'role': 'owner', 'is_active': True},
    )
