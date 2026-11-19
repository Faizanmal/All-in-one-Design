"""QA endpoints using the persisted canvas and the current QA model schema."""
from copy import deepcopy
from django.db import transaction
from django.db.models import Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from projects.models import Project
from projects.design_inspection import inspect_project
from . import models
import re


def visible_projects(user):
    return Project.objects.filter(Q(user=user) | Q(collaborators=user)).distinct()


def model_serializer(model, read_only=()):
    class CurrentSerializer(serializers.ModelSerializer):
        class Meta:
            fields = '__all__'
            read_only_fields = tuple(read_only) + ('id', 'user', 'created_by', 'triggered_by', 'created_at', 'updated_at')
    CurrentSerializer.Meta.model = model
    return CurrentSerializer


class RuleSetAccess:
    permission_classes = [IsAuthenticated]

    def check_owned(self, rule_set):
        if rule_set.user_id != self.request.user.id:
            raise PermissionDenied('Only the owner can change this rule set.')


class LintRuleSetViewSet(RuleSetAccess, viewsets.ModelViewSet):
    serializer_class = model_serializer(models.LintRuleSet)

    def get_queryset(self):
        return models.LintRuleSet.objects.filter(Q(user=self.request.user) | Q(is_public=True) | Q(ruleset_type='system'))

    def perform_create(self, serializer):
        serializer.save(user=self.request.user, ruleset_type='custom')

    def perform_update(self, serializer):
        self.check_owned(serializer.instance)
        serializer.save(ruleset_type='custom')

    def perform_destroy(self, instance):
        self.check_owned(instance)
        instance.delete()

    @action(detail=True, methods=['post'])
    def duplicate(self, request, pk=None):
        original = self.get_object()
        duplicate = models.LintRuleSet.objects.create(user=request.user, name=f'{original.name} (Copy)', description=original.description)
        for rule in original.rules.all():
            rule.pk = None
            rule.rule_set = duplicate
            rule.save()
        return Response(self.get_serializer(duplicate).data, status=201)


class LintRuleViewSet(RuleSetAccess, viewsets.ModelViewSet):
    serializer_class = model_serializer(models.LintRule)

    def get_queryset(self):
        return models.LintRule.objects.filter(Q(rule_set__user=self.request.user) | Q(rule_set__is_public=True) | Q(rule_set__ruleset_type='system'))

    def perform_create(self, serializer):
        self.check_owned(serializer.validated_data['rule_set'])
        serializer.save()

    def perform_update(self, serializer):
        self.check_owned(serializer.instance.rule_set)
        self.check_owned(serializer.validated_data.get('rule_set', serializer.instance.rule_set))
        serializer.save()

    def perform_destroy(self, instance):
        self.check_owned(instance.rule_set)
        instance.delete()

    @action(detail=True, methods=['post'])
    def toggle(self, request, pk=None):
        rule = self.get_object()
        self.check_owned(rule.rule_set)
        rule.enabled = not rule.enabled
        rule.save(update_fields=['enabled'])
        return Response(self.get_serializer(rule).data)


class ProjectReportViewSet(viewsets.ReadOnlyModelViewSet):
    permission_classes = [IsAuthenticated]
    model = None

    def get_queryset(self):
        return self.model.objects.filter(project__in=visible_projects(self.request.user)).order_by('-created_at')


class DesignLintReportViewSet(ProjectReportViewSet):
    model = models.DesignLintReport
    serializer_class = model_serializer(model)

    @action(detail=False, methods=['post'])
    def run(self, request):
        project = get_object_or_404(visible_projects(request.user), pk=request.data.get('project_id'))
        inspection = inspect_project(project)
        if not inspection['nodes']:
            raise serializers.ValidationError('Add design elements before running QA checks.')
        rule_set = None
        if request.data.get('rule_set_id'):
            rule_set = get_object_or_404(models.LintRuleSet.objects.filter(Q(user=request.user) | Q(is_public=True) | Q(ruleset_type='system')), pk=request.data['rule_set_id'])
        failures = [issue for result in inspection['results'].values() for issue in result['issues']]
        # Deduplicate checks shared by accessibility and export-content analysis.
        failures = list({(item['element_id'], item['code']): item for item in failures}.values())
        active_rules = models.LintRule.objects.filter(enabled=True, rule_set__is_active=True)
        active_rules = active_rules.filter(rule_set=rule_set) if rule_set else active_rules.filter(rule_set__user=request.user)
        for rule in active_rules:
            config = rule.rule_config if isinstance(rule.rule_config, dict) else {}
            for node in inspection['nodes']:
                violations = []
                for prop, allowed in [('fill', config.get('allowed_colors')), ('stroke', config.get('allowed_colors')), ('fontFamily', config.get('allowed_fonts')), ('fontSize', config.get('allowed_sizes'))]:
                    if allowed and node.get(prop) is not None and node[prop] not in allowed:
                        violations.append(f'{prop} must use one of {allowed}.')
                if rule.category == 'spacing' and config.get('allowed_values'):
                    for prop in ('paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'gap'):
                        if node.get(prop) is not None and node[prop] not in config['allowed_values']:
                            violations.append(f'{prop} must use one of {config["allowed_values"]}.')
                if config.get('pattern'):
                    try:
                        if not re.match(config['pattern'], node['name']):
                            violations.append('Element name does not match the configured naming pattern.')
                    except re.error:
                        raise serializers.ValidationError({'rule_set': f'{rule.name} has an invalid naming pattern.'})
                if config.get('property'):
                    value = node.get(config['property'])
                    if 'equals' in config and value != config['equals']:
                        violations.append(f'{config["property"]} must equal {config["equals"]}.')
                    if config.get('required') and value in (None, ''):
                        violations.append(f'{config["property"]} is required.')
                if violations:
                    failures.append({'rule': rule, 'element_id': node['id'], 'element_type': node['type'], 'element_name': node['name'], 'severity': rule.severity, 'message': f'{rule.name}: ' + ' '.join(violations)})
        error_count = sum(issue.get('severity') == 'error' for issue in failures)
        warning_count = sum(issue.get('severity', 'warning') == 'warning' for issue in failures)
        with transaction.atomic():
            report = self.model.objects.create(project=project, rule_set=rule_set, triggered_by=request.user, status='completed', total_issues=len(failures), error_count=error_count, warning_count=warning_count, elements_checked=len(inspection['nodes']), passed=bool(inspection['nodes']) and not failures, health_score=inspection['overall_score'], started_at=timezone.now(), completed_at=timezone.now())
            for issue in failures:
                models.LintIssue.objects.create(report=report, rule=issue.get('rule'), element_id=issue['element_id'], element_type=issue['element_type'], element_name=issue['element_name'], severity=issue.get('severity', 'warning'), message=issue['message'], suggested_fix=issue.get('fix'), auto_fixable=bool(issue.get('fix')))
        return Response(self.get_serializer(report).data, status=201)

    @action(detail=True, methods=['post'])
    def auto_fix(self, request, pk=None):
        report = self.get_object()
        fixed = 0
        for issue in report.issues.filter(auto_fixable=True, status='open'):
            if apply_fix(issue, request.user):
                fixed += 1
        return Response({'fixed': fixed, 'message': 'Saved fixes to the project. Run checks again to verify the design.'})


def apply_fix(issue, user):
    if not issue.auto_fixable or not issue.suggested_fix:
        return False
    project = issue.report.project
    data = deepcopy(project.design_data or {})
    roots = data if isinstance(data, list) else data.get('objects') or data.get('nodes') or data.get('components') or data.get('elements') or (data.get('canvas') or {}).get('objects', [])
    counter = [0]
    def update(items):
        for node in items:
            identifier = str(node.get('id') or f'element-{counter[0]}')
            counter[0] += 1
            if identifier == issue.element_id:
                target = node.get('properties') if isinstance(node.get('properties'), dict) else node
                target.update(issue.suggested_fix)
                return True
            if update(node.get('objects') or node.get('children') or []):
                return True
        return False
    if not update(roots):
        component = project.components.filter(pk=issue.element_id).first() if issue.element_id.isdigit() else None
        if not component:
            return False
        component.properties = {**component.properties, **issue.suggested_fix}
        component.save(update_fields=['properties'])
    else:
        project.design_data = data
        project.save(update_fields=['design_data'])
    issue.status = 'fixed'
    issue.fix_applied = True
    issue.resolved_by = user
    issue.resolved_at = timezone.now()
    issue.save()
    return True


class LintIssueViewSet(viewsets.ReadOnlyModelViewSet):
    permission_classes = [IsAuthenticated]
    serializer_class = model_serializer(models.LintIssue)

    def get_queryset(self):
        return models.LintIssue.objects.filter(report__project__in=visible_projects(self.request.user))

    @action(detail=True, methods=['post'])
    def ignore(self, request, pk=None):
        issue = self.get_object()
        issue.status = 'ignored'
        issue.resolution_note = str(request.data.get('reason', ''))
        issue.save()
        return Response(self.get_serializer(issue).data)

    @action(detail=True, methods=['post'])
    def resolve(self, request, pk=None):
        issue = self.get_object()
        issue.status = 'fixed'
        issue.resolved_by = request.user
        issue.resolved_at = timezone.now()
        issue.save()
        return Response(self.get_serializer(issue).data)

    @action(detail=True, methods=['post'])
    def fix(self, request, pk=None):
        if not apply_fix(self.get_object(), request.user):
            return Response({'error': 'This issue requires a manual change in the editor.'}, status=400)
        return Response({'status': 'fixed'})


class AccessibilityCheckViewSet(LintRuleViewSet):
    serializer_class = model_serializer(models.AccessibilityCheck)

    def get_queryset(self):
        return models.AccessibilityCheck.objects.filter(Q(rule_set__user=self.request.user) | Q(rule_set__is_public=True) | Q(rule_set__ruleset_type='system'))


class AccessibilityReportViewSet(ProjectReportViewSet):
    model = models.AccessibilityReport
    serializer_class = model_serializer(model)

    @action(detail=False, methods=['post'])
    def run(self, request):
        project = get_object_or_404(visible_projects(request.user), pk=request.data.get('project_id'))
        analysis = inspect_project(project)
        result = analysis['results']['accessibility']
        if not result['checks_run']:
            raise serializers.ValidationError('Add text, images, or interactive elements before running accessibility checks.')
        with transaction.atomic():
            report = self.model.objects.create(project=project, triggered_by=request.user, wcag_level=request.data.get('target_level', 'AA'), status='completed', total_elements=len(analysis['nodes']), passed_checks=result['checks_run'] - len(result['issues']), failed_checks=len(result['issues']), serious_issues=len(result['issues']), compliance_score=result['score'], is_compliant=bool(result['checks_run']) and not result['issues'], started_at=timezone.now(), completed_at=timezone.now())
            for issue in result['issues']:
                models.AccessibilityIssue.objects.create(report=report, element_id=issue['element_id'], element_type=issue['element_type'], element_name=issue['element_name'], impact='serious', message=issue['message'], fix_suggestion=issue['message'])
        return Response({**self.get_serializer(report).data, 'notice': analysis['notice']}, status=201)


class AccessibilityIssueViewSet(viewsets.ReadOnlyModelViewSet):
    permission_classes = [IsAuthenticated]
    serializer_class = model_serializer(models.AccessibilityIssue)

    def get_queryset(self):
        return models.AccessibilityIssue.objects.filter(report__project__in=visible_projects(self.request.user))

    @action(detail=True, methods=['post'])
    def resolve(self, request, pk=None):
        issue = self.get_object()
        issue.status = 'fixed'
        issue.save(update_fields=['status'])
        return Response(self.get_serializer(issue).data)


class StyleUsageReportViewSet(ProjectReportViewSet):
    model = models.StyleUsageReport
    serializer_class = model_serializer(model)


class LintIgnoreRuleViewSet(viewsets.ModelViewSet):
    permission_classes = [IsAuthenticated]
    serializer_class = model_serializer(models.LintIgnoreRule)

    def get_queryset(self):
        return models.LintIgnoreRule.objects.filter(project__in=visible_projects(self.request.user))

    def perform_create(self, serializer):
        get_object_or_404(visible_projects(self.request.user), pk=serializer.validated_data['project'].pk)
        serializer.save(created_by=self.request.user)
