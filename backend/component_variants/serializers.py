from projects.workspace_serializers import model_serializer
"""
Serializers for Component Variants app.
"""
from rest_framework import serializers
from .models import (
    ComponentSet, ComponentProperty, PropertyOption,
    ComponentVariant, VariantOverride, ComponentInstance,
    InteractiveState, ComponentSlot
)


PropertyOptionSerializer = model_serializer(PropertyOption, "PropertyOptionSerializer")


ComponentPropertySerializer = model_serializer(ComponentProperty, "ComponentPropertySerializer")


InteractiveStateSerializer = model_serializer(InteractiveState, "InteractiveStateSerializer")


VariantOverrideSerializer = model_serializer(VariantOverride, "VariantOverrideSerializer")


ComponentSlotSerializer = model_serializer(ComponentSlot, "ComponentSlotSerializer")


ComponentVariantSerializer = model_serializer(ComponentVariant, "ComponentVariantSerializer")


ComponentSetSerializer = model_serializer(ComponentSet, "ComponentSetSerializer")


ComponentSetListSerializer = model_serializer(ComponentSet, "ComponentSetListSerializer")


ComponentInstanceSerializer = model_serializer(ComponentInstance, "ComponentInstanceSerializer")


class VariantMatchSerializer(serializers.Serializer):
    """Serializer for variant matching request."""
    properties = serializers.JSONField()


class SwapVariantSerializer(serializers.Serializer):
    """Serializer for variant swap request."""
    new_variant_id = serializers.UUIDField()
    preserve_overrides = serializers.BooleanField(default=True)
