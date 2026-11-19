from projects.workspace_serializers import model_serializer
"""
Serializers for Animation Timeline app.
"""
from rest_framework import serializers
from .models import (
    AnimationProject, AnimationComposition, AnimationLayer,
    AnimationTrack, AnimationKeyframe, EasingPreset,
    AnimationEffect, LottieExport, AnimationSequence
)


AnimationKeyframeSerializer = model_serializer(AnimationKeyframe, "AnimationKeyframeSerializer")


AnimationTrackSerializer = model_serializer(AnimationTrack, "AnimationTrackSerializer")


AnimationEffectSerializer = model_serializer(AnimationEffect, "AnimationEffectSerializer")


AnimationLayerSerializer = model_serializer(AnimationLayer, "AnimationLayerSerializer")


AnimationLayerListSerializer = model_serializer(AnimationLayer, "AnimationLayerListSerializer")


AnimationSequenceSerializer = model_serializer(AnimationSequence, "AnimationSequenceSerializer")


AnimationCompositionSerializer = model_serializer(AnimationComposition, "AnimationCompositionSerializer")


AnimationCompositionListSerializer = model_serializer(AnimationComposition, "AnimationCompositionListSerializer")


LottieExportSerializer = model_serializer(LottieExport, "LottieExportSerializer")


AnimationProjectSerializer = model_serializer(AnimationProject, "AnimationProjectSerializer")


AnimationProjectListSerializer = model_serializer(AnimationProject, "AnimationProjectListSerializer")


EasingPresetSerializer = model_serializer(EasingPreset, "EasingPresetSerializer")


class TimelineDataSerializer(serializers.Serializer):
    """Serializer for timeline data request."""
    start_frame = serializers.IntegerField(required=False, default=0)
    end_frame = serializers.IntegerField(required=False)
    include_keyframes = serializers.BooleanField(default=True)


class KeyframeBatchSerializer(serializers.Serializer):
    """Serializer for batch keyframe operations."""
    keyframes = serializers.ListField(
        child=serializers.DictField()
    )
    operation = serializers.ChoiceField(
        choices=['create', 'update', 'delete', 'shift']
    )
    shift_frames = serializers.IntegerField(required=False, default=0)


class ExportLottieSerializer(serializers.Serializer):
    """Serializer for Lottie export request."""
    format = serializers.ChoiceField(
        choices=['json', 'dotlottie'],
        default='json'
    )
    include_assets = serializers.BooleanField(default=True)
    optimize = serializers.BooleanField(default=False)
    target_size = serializers.IntegerField(required=False)
