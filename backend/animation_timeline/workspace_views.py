"""Timeline endpoints backed by the current animation model schema."""
import json
from django.core.files.base import ContentFile
from django.db import transaction
from django.db.models import Q
from rest_framework import viewsets, serializers
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from projects.workspace_serializers import model_serializer
from . import models


class TimelineResource(viewsets.ModelViewSet):
    permission_classes = [IsAuthenticated]
    project_path = ''

    def get_queryset(self):
        prefix = self.project_path
        user = self.request.user
        return self.serializer_class.Meta.model.objects.filter(
            Q(**{prefix + 'user': user}) | Q(**{prefix + 'collaborators': user}) |
            Q(**{prefix.removesuffix('project__') + 'user': user})
        ).distinct()


class AnimationProjectViewSet(TimelineResource):
    serializer_class = model_serializer(models.AnimationProject)
    project_path = 'project__'

    def perform_create(self, serializer):
        serializer.save(user=self.request.user)

    @action(detail=True, methods=['post'])
    def duplicate(self, request, pk=None):
        def clone(instance, **changes):
            values = {field.attname: getattr(instance, field.attname) for field in instance._meta.concrete_fields
                      if not field.primary_key and not getattr(field, 'auto_now', False) and not getattr(field, 'auto_now_add', False)}
            values.update(changes)
            return type(instance).objects.create(**values)

        with transaction.atomic():
            source = self.get_object()
            duplicate = clone(source, user_id=request.user.pk, name=source.name + ' (copy)')
            compositions = list(source.compositions.all())
            composition_map = {item.pk: clone(item, animation_project_id=duplicate.pk) for item in compositions}
            layer_map = {}
            originals = []
            for composition in compositions:
                for layer in composition.layers.all():
                    originals.append(layer)
                    copied = clone(layer, composition_id=composition_map[composition.pk].pk,
                                   nested_composition_id=composition_map[layer.nested_composition_id].pk if layer.nested_composition_id in composition_map else layer.nested_composition_id,
                                   parent_layer_id=None, track_matte_layer_id=None)
                    layer_map[layer.pk] = copied
                    for effect in layer.effects.all():
                        clone(effect, layer_id=copied.pk)
                    for track in layer.tracks.all():
                        copied_track = clone(track, layer_id=copied.pk)
                        for frame in track.keyframes.all():
                            clone(frame, track_id=copied_track.pk)
            for layer in originals:
                copied = layer_map[layer.pk]
                copied.parent_layer = layer_map.get(layer.parent_layer_id)
                copied.track_matte_layer = layer_map.get(layer.track_matte_layer_id)
                copied.save(update_fields=['parent_layer', 'track_matte_layer'])
            for sequence in source.sequences.all():
                clone(sequence, animation_project_id=duplicate.pk)
            return Response(self.get_serializer(duplicate).data, status=201)


class AnimationCompositionViewSet(TimelineResource):
    serializer_class = model_serializer(models.AnimationComposition)
    project_path = 'animation_project__project__'

    @action(detail=True, methods=['get'])
    def timeline(self, request, pk=None):
        composition = self.get_object()
        layers = []
        for layer in composition.layers.order_by('order'):
            data = model_serializer(models.AnimationLayer)(layer).data
            tracks = []
            for track in layer.tracks.all():
                track_data = model_serializer(models.AnimationTrack)(track).data
                track_data['keyframes'] = model_serializer(models.AnimationKeyframe)(
                    track.keyframes.order_by('time'), many=True).data
                tracks.append(track_data)
            data['tracks'] = tracks
            layers.append(data)
        return Response({'composition': self.get_serializer(composition).data, 'layers': layers})

    @action(detail=True, methods=['post'])
    def export_lottie(self, request, pk=None):
        composition = self.get_object()
        fps = composition.frame_rate or composition.animation_project.frame_rate
        layers = list(composition.layers.filter(visible=True).order_by('-order'))
        unsupported = sorted({layer.layer_type for layer in layers if layer.layer_type not in ('solid', 'null')})
        unsupported_tracks = sorted(set(models.AnimationTrack.objects.filter(layer__in=layers, enabled=True).exclude(property_type__in=['opacity', 'rotation']).values_list('property_type', flat=True)))
        if unsupported or unsupported_tracks or any(layer.effects.filter(enabled=True).exists() or layer.blend_mode != 'normal' for layer in layers):
            raise serializers.ValidationError({'detail': 'Lottie export supports solid and null layers, static transforms, and opacity/rotation animation without effects or custom blend modes.', 'unsupported_types': unsupported, 'unsupported_tracks': unsupported_tracks})

        def prop(layer, kind, default):
            track = layer.tracks.filter(property_type=kind, enabled=True).first()
            frames = list(track.keyframes.order_by('time')) if track else []
            if not frames:
                return {'a': 0, 'k': default}
            keys = []
            for frame in frames:
                value = frame.value if isinstance(frame.value, list) else [frame.value]
                keys.append({'t': frame.time * fps, 's': value,
                             'h': 1 if frame.interpolation == 'hold' else 0,
                             'i': {'x': [0.667], 'y': [0.667]}, 'o': {'x': [0.333], 'y': [0.333]}})
            return {'a': 1, 'k': keys}

        data = {'v': '5.9.0', 'fr': fps, 'ip': 0, 'op': composition.duration * fps,
                'w': composition.width, 'h': composition.height, 'nm': composition.name,
                'ddd': 0, 'assets': [], 'layers': []}
        for index, layer in enumerate(layers):
            item = {'ddd': 0, 'ind': index + 1, 'ty': 1 if layer.layer_type == 'solid' else 3,
                    'nm': layer.name, 'ip': layer.in_point * fps,
                    'op': (layer.out_point if layer.out_point is not None else composition.duration) * fps,
                    'st': layer.start_offset * fps,
                    'ks': {'o': prop(layer, 'opacity', layer.opacity),
                           'r': prop(layer, 'rotation', layer.rotation),
                           'p': prop(layer, 'position', [layer.position_x, layer.position_y, layer.position_z]),
                           'a': {'a': 0, 'k': [layer.anchor_x, layer.anchor_y, 0]},
                           's': prop(layer, 'scale', [layer.scale_x, layer.scale_y, layer.scale_z])}}
            if layer.layer_type == 'solid':
                item.update(sc=layer.content_data.get('color', '#000000'),
                            sw=layer.content_data.get('width', composition.width),
                            sh=layer.content_data.get('height', composition.height))
            data['layers'].append(item)
        export = models.LottieExport(composition=composition, user=request.user, lottie_data=data,
                                     duration=composition.duration, frame_count=round(composition.duration * fps),
                                     layer_count=len(layers), supported_features=['solid', 'null', 'static transforms', 'opacity and rotation keyframes'])
        content = json.dumps(data).encode()
        export.file_size = len(content)
        export.lottie_file.save(f'{composition.pk}.json', ContentFile(content), save=True)
        return Response(model_serializer(models.LottieExport)(export, context={'request': request}).data, status=201)


class AnimationLayerViewSet(TimelineResource):
    serializer_class = model_serializer(models.AnimationLayer)
    project_path = 'composition__animation_project__project__'

    @action(detail=True, methods=['post'])
    def toggle_visibility(self, request, pk=None):
        layer = self.get_object()
        layer.visible = not layer.visible
        layer.save(update_fields=['visible'])
        return Response(self.get_serializer(layer).data)


class AnimationTrackViewSet(TimelineResource):
    serializer_class = model_serializer(models.AnimationTrack)
    project_path = 'layer__composition__animation_project__project__'


class AnimationKeyframeViewSet(TimelineResource):
    serializer_class = model_serializer(models.AnimationKeyframe)
    project_path = 'track__layer__composition__animation_project__project__'


class AnimationEffectViewSet(TimelineResource):
    serializer_class = model_serializer(models.AnimationEffect)
    project_path = 'layer__composition__animation_project__project__'


class AnimationSequenceViewSet(TimelineResource):
    serializer_class = model_serializer(models.AnimationSequence)
    project_path = 'animation_project__project__'


class LottieExportViewSet(TimelineResource):
    serializer_class = model_serializer(models.LottieExport)
    project_path = 'composition__animation_project__project__'
    http_method_names = ['get', 'delete', 'head', 'options']


class EasingPresetViewSet(TimelineResource):
    serializer_class = model_serializer(models.EasingPreset)

    def get_queryset(self):
        return models.EasingPreset.objects.filter(user=self.request.user)

    def perform_create(self, serializer):
        serializer.save(user=self.request.user)
