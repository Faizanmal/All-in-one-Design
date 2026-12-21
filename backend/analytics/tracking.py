"""Small server-side helper for consent-aware, content-minimizing product events."""
from .event_schema import TrackActivitySerializer
from .models import UserActivity
from .privacy import run_with_product_analytics_consent


def record_product_event(user, activity_type, metadata=None, duration_ms=None):
    """Write only validated event metadata and never include request identifiers."""
    serializer = TrackActivitySerializer(data={
        'activity_type': activity_type,
        'metadata': metadata or {},
        'duration_ms': duration_ms,
    })
    if not serializer.is_valid():
        return False

    validated = serializer.validated_data

    def write():
        UserActivity.objects.create(
            user=user,
            activity_type=validated['activity_type'],
            metadata=validated['metadata'],
            duration_ms=validated.get('duration_ms'),
        )
        activation = {
            'design_edit': 'first_edit',
            'project_export': 'first_export',
        }.get(validated['activity_type'])
        workspace_id = validated['metadata'].get('workspace_id')
        already_activated = activation and any(
            metadata.get('milestone') == activation and metadata.get('workspace_id') == workspace_id
            for metadata in UserActivity.objects.filter(
                user=user, activity_type='activation',
            ).values_list('metadata', flat=True)
        )
        if activation and not already_activated:
            UserActivity.objects.create(
                user=user,
                activity_type='activation',
                metadata={'milestone': activation, **({'workspace_id': workspace_id} if workspace_id else {})},
            )

    return run_with_product_analytics_consent(user, write)
