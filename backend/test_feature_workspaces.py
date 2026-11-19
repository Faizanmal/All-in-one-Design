import pytest

ENDPOINTS = ['/v1/accessibility/guidelines/', '/v1/advanced-integrations/connections/', '/v1/advanced-integrations/providers/', '/v1/advanced-integrations/syncs/', '/v1/advanced-integrations/webhooks/', '/v1/branches/branches/', '/v1/branches/commits/', '/v1/branches/merges/', '/v1/branches/reviews/', '/v1/branches/tags/', '/v1/brand-kit/enforcement/', '/v1/comments/comments/', '/v1/comments/reviews/', '/v1/comments/templates/', '/v1/comments/threads/', '/v1/data-binding/bindings/', '/v1/data-binding/collections/', '/v1/data-binding/repeating/', '/v1/data-binding/sources/', '/v1/data-binding/variables/', '/v1/design-systems/systems/', '/v1/font-assets/assets/', '/v1/font-assets/font-collections/', '/v1/font-assets/fonts/', '/v1/font-assets/gradients/', '/v1/font-assets/icon-sets/', '/v1/font-assets/libraries/', '/v1/font-assets/palettes/', '/v1/interactive/components/', '/v1/interactive/templates/', '/v1/offline/logs/', '/v1/offline/projects/', '/v1/offline/settings/', '/v1/offline/sync-queue/', '/v1/optimization/ab-tests/', '/v1/optimization/layout-suggestions/', '/v1/optimization/reports/', '/v1/permissions/branch-protections/', '/v1/permissions/logs/', '/v1/permissions/project-permissions/', '/v1/permissions/roles/', '/v1/permissions/share-links/', '/v1/plugins/installations/', '/v1/plugins/plugins/', '/v1/projects/my_projects/', '/v1/qa/accessibility-issues/', '/v1/qa/accessibility-reports/', '/v1/qa/lint-issues/', '/v1/qa/lint-reports/', '/v1/qa/rule-sets/', '/v1/qa/rules/', '/v1/smart-tools/operations/', '/v1/smart-tools/rename-templates/', '/v1/smart-tools/resize-presets/', '/v1/smart-tools/selection-presets/', '/v1/time-tracking/entries/', '/v1/time-tracking/estimates/', '/v1/time-tracking/goals/', '/v1/time-tracking/invoices/', '/v1/time-tracking/tasks/', '/v1/time-tracking/trackers/', '/v1/timeline/compositions/', '/v1/timeline/exports/', '/v1/timeline/keyframes/', '/v1/timeline/layers/', '/v1/timeline/projects/', '/v1/timeline/tracks/', '/v1/variants/instances/', '/v1/variants/options/', '/v1/variants/properties/', '/v1/variants/sets/', '/v1/variants/variants/', '/v1/whitelabel/agencies/']

@pytest.mark.parametrize("endpoint", ENDPOINTS)
def test_feature_list_and_form_contract(auth_client, endpoint):
    response = auth_client.get("/api" + endpoint)
    assert response.status_code == 200, (endpoint, response.data)
    metadata = auth_client.options("/api" + endpoint)
    assert metadata.status_code == 200, (endpoint, metadata.data)


@pytest.fixture
def canvas(user):
    from projects.models import Project
    return Project.objects.create(user=user, name='Saved canvas', project_type='graphic',
                                  design_data={'objects': [{'id': 'title', 'type': 'textbox', 'text': 'Hello', 'fontSize': 8, 'fill': '#ffffff', 'width': 80, 'height': 20}]})


def post(client, path, data=None):
    response = client.post('/api/v1/' + path, data or {}, format='json')
    assert response.status_code in (200, 201), (path, response.status_code, response.data)
    return response.data


def test_animation_saved_timeline_and_export(auth_client, canvas, settings, tmp_path):
    settings.MEDIA_ROOT = tmp_path
    project = post(auth_client, 'timeline/projects/', {'project': canvas.pk, 'name': 'Intro', 'frame_rate': 30})
    comp = post(auth_client, 'timeline/compositions/', {'animation_project': project['id'], 'name': 'Scene', 'duration': 2})
    layer = post(auth_client, 'timeline/layers/', {'composition': comp['id'], 'name': 'Background', 'layer_type': 'solid'})
    track = post(auth_client, 'timeline/tracks/', {'layer': layer['id'], 'property_type': 'opacity'})
    post(auth_client, 'timeline/keyframes/', {'track': track['id'], 'time': 0, 'value': 0})
    post(auth_client, 'timeline/keyframes/', {'track': track['id'], 'time': 1, 'value': 100})
    timeline = auth_client.get(f"/api/v1/timeline/compositions/{comp['id']}/timeline/")
    assert timeline.status_code == 200
    assert [frame['value'] for frame in timeline.data['layers'][0]['tracks'][0]['keyframes']] == [0, 100]
    export = post(auth_client, f"timeline/compositions/{comp['id']}/export_lottie/")
    assert export['lottie_data']['fr'] == 30
    assert export['lottie_data']['layers'][0]['ks']['o']['k'][1]['t'] == 30
    assert list(tmp_path.rglob('*.json'))
    duplicate = post(auth_client, f"timeline/projects/{project['id']}/duplicate/")
    assert duplicate['id'] != project['id']
    from animation_timeline.models import AnimationKeyframe
    assert AnimationKeyframe.objects.filter(track__layer__composition__animation_project_id=duplicate['id']).count() == 2


def test_variants_save_default_and_duplicate(auth_client, canvas):
    component = post(auth_client, 'variants/sets/', {'project': canvas.pk, 'name': 'Button'})
    prop = post(auth_client, 'variants/properties/', {'component_set': component['id'], 'name': 'Size', 'property_type': 'variant'})
    post(auth_client, 'variants/options/', {'property': prop['id'], 'value': 'large', 'label': 'Large'})
    variant = post(auth_client, 'variants/variants/', {'component_set': component['id'], 'name': 'Large', 'design_data': {'fill': '#123456'}})
    post(auth_client, f"variants/variants/{variant['id']}/set_default/")
    detail = auth_client.get(f"/api/v1/variants/sets/{component['id']}/")
    assert str(detail.data['default_variant']) == str(variant['id'])
    copy = post(auth_client, f"variants/variants/{variant['id']}/duplicate/")
    assert copy['design_data'] == {'fill': '#123456'}


def test_branch_save_archive_restore_and_list_existing_records(auth_client, canvas, user):
    branch = post(auth_client, 'branches/branches/', {'project': canvas.pk, 'name': 'Experiment'})
    snapshot = post(auth_client, f"branches/branches/{branch['id']}/commit/")
    assert snapshot['design_data'] == canvas.design_data
    from design_branches.models import DesignCommit
    commit = DesignCommit.objects.create(branch_id=branch['id'], author=user, message='Initial design', design_data=canvas.design_data)
    post(auth_client, 'branches/tags/', {'project': canvas.pk, 'commit': str(commit.pk), 'name': 'v1'})
    post(auth_client, f"branches/branches/{branch['id']}/archive/")
    post(auth_client, f"branches/branches/{branch['id']}/restore/")
    for endpoint in ('branches/branches/', 'branches/commits/', 'branches/tags/'):
        response = auth_client.get('/api/v1/' + endpoint)
        assert response.status_code == 200
        rows = response.data.get('results', []) if isinstance(response.data, dict) else response.data
        assert rows


def test_qa_checks_and_fixes_the_saved_canvas(auth_client, canvas):
    report = post(auth_client, 'qa/lint-reports/run/', {'project_id': canvas.pk})
    assert report['total_issues'] >= 2
    result = post(auth_client, f"qa/lint-reports/{report['id']}/auto_fix/")
    assert result['fixed'] == 1
    canvas.refresh_from_db()
    assert canvas.design_data['objects'][0]['fontSize'] == 12
    accessibility = post(auth_client, 'qa/accessibility-reports/run/', {'project_id': canvas.pk})
    assert accessibility['failed_checks'] > 0


def test_optimization_uses_repeatable_canvas_checks(auth_client, canvas):
    first = post(auth_client, 'optimization/reports/generate/', {'project_id': canvas.pk})
    second = post(auth_client, 'optimization/reports/generate/', {'project_id': canvas.pk})
    assert first['overall_score'] == second['overall_score']
    assert first['accessibility_score'] < 100


def test_timer_start_preserves_active_timer(auth_client, canvas):
    first = post(auth_client, 'time-tracking/trackers/', {'project': canvas.pk, 'description': 'Design'})
    second = auth_client.post('/api/v1/time-tracking/trackers/', {'project': canvas.pk}, format='json')
    assert second.status_code == 400
    from time_tracking.models import TimeTracker, TimeEntry
    assert TimeTracker.objects.filter(pk=first['id'], is_active=True).exists()
    post(auth_client, f"time-tracking/trackers/{first['id']}/stop/")
    assert TimeEntry.objects.filter(project=canvas, description='Design').exists()


def test_feature_relations_reject_other_users_projects(auth_client, user2):
    from projects.models import Project
    foreign = Project.objects.create(user=user2, name='Private', project_type='graphic')
    for endpoint in ('timeline/projects/', 'variants/sets/', 'branches/branches/'):
        response = auth_client.post('/api/v1/' + endpoint, {'project': foreign.pk, 'name': 'Unauthorized'}, format='json')
        assert response.status_code == 400
    response = auth_client.post('/api/v1/optimization/reports/generate/', {'project_id': foreign.pk}, format='json')
    assert response.status_code == 404


def test_provider_sync_counts_real_items_and_rejects_failure(auth_client, user, monkeypatch):
    from unittest.mock import Mock
    from advanced_integrations.models import IntegrationProvider, UserIntegration, IntegrationSync
    from advanced_integrations import connection_flow
    provider = IntegrationProvider.objects.create(name='Drive', slug='google-drive', provider_type='storage', api_base_url='https://www.googleapis.com/drive/v3/')
    connection = UserIntegration.objects.create(user=user, provider=provider, access_token='test-token')
    reply = Mock()
    reply.json.return_value = {'files': [{'id': 'a'}, {'id': 'b'}]}
    monkeypatch.setattr(connection_flow.requests, 'get', Mock(return_value=reply))
    result = post(auth_client, f'advanced-integrations/connections/{connection.pk}/sync/')
    assert result['items_synced'] == 2
    connection.refresh_from_db()
    assert len(connection.metadata['last_snapshot']) == 2
    connection_flow.requests.get.side_effect = connection_flow.requests.RequestException('offline')
    response = auth_client.post(f'/api/v1/advanced-integrations/connections/{connection.pk}/sync/')
    assert response.status_code == 502
    assert IntegrationSync.objects.filter(user_integration=connection, status='failed').exists()


def test_oauth_state_exchange_and_replay(auth_client, monkeypatch):
    from unittest.mock import Mock
    from urllib.parse import parse_qs, urlparse
    from advanced_integrations.models import IntegrationProvider, UserIntegration
    from advanced_integrations import connection_flow
    provider = IntegrationProvider.objects.create(name='Test service', slug='test-service', provider_type='storage', oauth_url='https://service.example/authorize', token_url='https://service.example/token')
    monkeypatch.setenv('TEST_SERVICE_CLIENT_ID', 'id')
    monkeypatch.setenv('TEST_SERVICE_CLIENT_SECRET', 'secret')
    result = post(auth_client, f'advanced-integrations/providers/{provider.pk}/authorize/')
    state = parse_qs(urlparse(result['authorization_url']).query)['state'][0]
    reply = Mock()
    reply.json.return_value = {'access_token': 'verified-provider-token', 'expires_in': 3600}
    monkeypatch.setattr(connection_flow.requests, 'post', Mock(return_value=reply))
    callback = '/api/v1/advanced-integrations/oauth/callback/test-service/'
    assert auth_client.get(callback, {'state': 'forged', 'code': 'code'}).status_code == 400
    response = auth_client.get(callback, {'state': state, 'code': 'code'})
    assert response.status_code == 302
    assert UserIntegration.objects.get(provider=provider).access_token == 'verified-provider-token'
    assert auth_client.get(callback, {'state': state, 'code': 'code'}).status_code == 400


def test_custom_qa_rules_run_and_respect_toggle(auth_client, canvas):
    rule_set = post(auth_client, 'qa/rule-sets/', {'name': 'Brand checks'})
    rule = post(auth_client, 'qa/rules/', {'rule_set': rule_set['id'], 'name': 'Approved colors', 'description': 'Use approved brand colors.', 'code': 'brand-color', 'category': 'color', 'rule_config': {'allowed_colors': ['#123456']}})
    report = post(auth_client, 'qa/lint-reports/run/', {'project_id': canvas.pk})
    from design_qa.models import LintIssue
    assert LintIssue.objects.filter(report_id=report['id'], rule_id=rule['id']).exists()
    post(auth_client, f"qa/rules/{rule['id']}/toggle/")
    report = post(auth_client, 'qa/lint-reports/run/', {'project_id': canvas.pk})
    assert not LintIssue.objects.filter(report_id=report['id'], rule_id=rule['id']).exists()


def test_role_creation_requires_team_administrator(auth_client, user2):
    from teams.models import Team
    team = Team.objects.create(owner=user2, name='Private team', slug='private-team')
    response = auth_client.post('/api/v1/permissions/roles/', {'team': team.pk, 'name': 'Editor', 'slug': 'editor'}, format='json')
    assert response.status_code == 403


def test_settings_profile_and_preferences_persist(auth_client, user):
    response = auth_client.patch('/api/v1/auth/users/me/', {'first_name': 'Saved', 'company': 'My studio'}, format='json')
    assert response.status_code == 200
    user.refresh_from_db()
    assert user.first_name == 'Saved'
    response = auth_client.patch('/api/v1/auth/preferences/', {'theme': 'light', 'notify_on_comment': False}, format='json')
    assert response.status_code == 200
    saved = auth_client.get('/api/v1/auth/preferences/').data
    assert saved['theme'] == 'light' and saved['notify_on_comment'] is False


def test_nested_agency_and_brand_resources(auth_client, user, user2):
    from whitelabel.models import Agency
    from design_systems.models import DesignSystem
    agency = Agency.objects.create(owner=user, name='Studio', slug='studio')
    system = DesignSystem.objects.create(user=user, name='Studio brand')
    guide = post(auth_client, f'design-systems/systems/{system.pk}/style-guide/', {'brand_overview': 'Our studio guidelines'})
    assert guide['brand_overview'] == 'Our studio guidelines'
    endpoints = [f'whitelabel/agencies/{agency.pk}/{suffix}/' for suffix in ['clients', 'brand-libraries', 'feedback']]
    endpoints += [f'design-systems/systems/{system.pk}/{suffix}/' for suffix in ['tokens', 'style-guide']]
    for endpoint in endpoints:
        response = auth_client.get('/api/v1/' + endpoint)
        assert response.status_code == 200, (endpoint, response.data)
        assert isinstance(response.data, list) or 'results' in response.data
        assert auth_client.options('/api/v1/' + endpoint).status_code == 200
    foreign = Agency.objects.create(owner=user2, name='Private agency', slug='private-agency')
    assert auth_client.get(f'/api/v1/whitelabel/agencies/{foreign.pk}/clients/').status_code == 404


def test_main_canvas_saves_preserve_independent_workspaces(auth_client, canvas):
    canvas.design_data = {'objects': [], 'vector_paths': [{'id': 'path'}], 'whiteboard_elements': [{'id': 'note'}]}
    canvas.save()
    response = auth_client.patch(f'/api/v1/projects/{canvas.pk}/', {'design_data': {'objects': [{'id': 'new'}]}}, format='json')
    assert response.status_code == 200
    assert response.data['design_data']['vector_paths'] == [{'id': 'path'}]
    saved = post(auth_client, f'projects/{canvas.pk}/save_design/', {'design_data': {'objects': []}})
    assert saved['design_data']['whiteboard_elements'] == [{'id': 'note'}]
    response = auth_client.patch(f'/api/v1/projects/{canvas.pk}/', {'design_data': {'whiteboard_elements': []}}, format='json')
    assert response.status_code == 200
    assert response.data['design_data']['whiteboard_elements'] == []
