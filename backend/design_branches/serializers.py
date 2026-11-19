from projects.workspace_serializers import model_serializer
"""
Serializers for Design Branches app.
"""
from rest_framework import serializers
from .models import (
    DesignBranch, DesignCommit, BranchMerge, MergeConflict,
    BranchReview, ReviewComment, DesignTag, BranchComparison
)


DesignCommitSerializer = model_serializer(DesignCommit, "DesignCommitSerializer")


DesignCommitListSerializer = model_serializer(DesignCommit, "DesignCommitListSerializer")


MergeConflictSerializer = model_serializer(MergeConflict, "MergeConflictSerializer")


BranchMergeSerializer = model_serializer(BranchMerge, "BranchMergeSerializer")


ReviewCommentSerializer = model_serializer(ReviewComment, "ReviewCommentSerializer")


BranchReviewSerializer = model_serializer(BranchReview, "BranchReviewSerializer")


DesignTagSerializer = model_serializer(DesignTag, "DesignTagSerializer")


BranchComparisonSerializer = model_serializer(BranchComparison, "BranchComparisonSerializer")


DesignBranchSerializer = model_serializer(DesignBranch, "DesignBranchSerializer")


DesignBranchListSerializer = model_serializer(DesignBranch, "DesignBranchListSerializer")


class CreateBranchSerializer(serializers.Serializer):
    """Serializer for creating a branch from a commit."""
    name = serializers.CharField(max_length=100)
    description = serializers.CharField(required=False, allow_blank=True)
    branch_type = serializers.ChoiceField(
        choices=['feature', 'experiment', 'release', 'hotfix'],
        default='feature'
    )
    from_commit = serializers.UUIDField(required=False)


class MergeRequestSerializer(serializers.Serializer):
    """Serializer for merge requests."""
    target_branch_id = serializers.UUIDField()
    merge_strategy = serializers.ChoiceField(
        choices=['fast_forward', 'merge', 'squash', 'rebase'],
        default='merge'
    )
    squash_message = serializers.CharField(required=False, allow_blank=True)
    auto_resolve = serializers.BooleanField(default=False)


class ConflictResolutionSerializer(serializers.Serializer):
    """Serializer for resolving conflicts."""
    resolution = serializers.ChoiceField(choices=['source', 'target', 'manual'])
    resolved_value = serializers.JSONField(required=False)
