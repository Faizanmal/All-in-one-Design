"""Behavior tests for constrained, editable design-to-code handoff."""
import json
from pathlib import Path
import subprocess
import tempfile

import pytest
from django.contrib.auth.models import User
from django.test import override_settings
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from projects.developer_handoff_models import CodeExport
from projects.models import Project
from projects.supported_code_export import SupportedCodeExportService


FIXTURE = Path(__file__).parent / 'fixtures' / 'design_to_code_minimal.json'


@pytest.fixture
def design():
    return json.loads(FIXTURE.read_text(encoding='utf-8'))


def client_for(user):
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f'Bearer {RefreshToken.for_user(user).access_token}')
    return client


def test_supported_subset_emits_editable_layers_and_stable_files(design):
    source = json.loads(json.dumps(design))
    service = SupportedCodeExportService()
    result = service.export(design, 'html_css')
    again = service.export(design, 'html_css')

    assert result['files'] == again['files']
    assert result['supported_layers'] == 3
    assert result['review_items'] == []
    assert 'class="layer layer-002">Editable design</div>' in result['files']['index.html']
    assert 'position: absolute' in result['files']['styles.css']
    assert '<script' not in result['files']['index.html'].lower()
    assert 'Unsupported layers' in result['files']['REVIEW.md'] or 'No unsupported' in result['files']['REVIEW.md']
    assert design == source


def test_nonempty_fabric_objects_are_used_when_legacy_elements_array_is_empty(design):
    design['elements'] = []
    result = SupportedCodeExportService().export(design, 'html_css')
    assert result['supported_layers'] == 3
    assert 'Editable design' in result['files']['index.html']


def test_unsafe_or_unsupported_content_is_literal_and_reviewed(design):
    design['objects'][2]['text'] = '<img src=x onerror=alert(1)> {{ malicious }}'
    design['objects'].append({'id': 'photo', 'type': 'image', 'src': 'javascript:alert(1)', 'left': 1, 'top': 1, 'width': 40, 'height': 40})
    design['vector_paths'] = [{'path': 'M0 0'}]
    result = SupportedCodeExportService().export(design, 'react_typescript')
    source = result['files']['Design.tsx']

    assert '&lt;img' in source and 'onerror=alert(1)' in source
    assert '<img' not in source and 'javascript:' not in source and '{{' not in source
    assert any(item['code'] == 'unsafe_content' for item in result['review_items'])
    assert any(item['code'] == 'unsupported_layer' for item in result['review_items'])
    assert any(item['layer'] == 'vector_paths' for item in result['review_items'])
    assert 'image' not in source


def test_generated_react_fixture_compiles_as_a_project_subset(design):
    result = SupportedCodeExportService().export(design, 'react_typescript')
    frontend = Path(__file__).parents[2] / 'frontend'
    tsc = frontend / 'node_modules' / 'typescript' / 'bin' / 'tsc'
    if not tsc.exists():
        pytest.skip('Frontend TypeScript compiler is not installed in this checkout.')
    with tempfile.TemporaryDirectory(prefix='.bridge-build-', dir=frontend) as temp_dir:
        project_dir = Path(temp_dir)
        for filename, content in result['files'].items():
            (project_dir / filename).write_text(content, encoding='utf-8')
        (project_dir / 'styles.d.ts').write_text("declare module '*.css';\n", encoding='utf-8')
        (project_dir / 'tsconfig.json').write_text(json.dumps({
            'compilerOptions': {
                'target': 'ES2020', 'module': 'ESNext', 'moduleResolution': 'Bundler',
                'jsx': 'react-jsx', 'strict': True, 'noEmit': True,
                'esModuleInterop': True, 'skipLibCheck': True,
                'types': ['react', 'react-dom'],
            },
            'include': ['Design.tsx', 'styles.d.ts'],
        }), encoding='utf-8')
        completed = subprocess.run(
            ['node', str(tsc), '--project', str(project_dir / 'tsconfig.json')],
            cwd=frontend, capture_output=True, text=True, timeout=60,
        )
        assert completed.returncode == 0, completed.stdout + completed.stderr


@pytest.mark.parametrize('document', [None, [], {}, {'objects': 'corrupt'}, {'objects': [{'type': 'rect', 'width': float('nan'), 'height': 10}]}])
def test_missing_or_corrupted_document_is_rejected(document):
    with pytest.raises(ValueError):
        SupportedCodeExportService().export(document, 'html_css')


def test_nested_layers_and_bad_layout_get_actionable_review_or_validation(design):
    design['objects'][0]['objects'] = [{'type': 'rect'}]
    result = SupportedCodeExportService().export(design, 'html_css')
    assert result['supported_layers'] == 2
    assert any(item['code'] == 'nested_layer' for item in result['review_items'])
    with pytest.raises(ValueError, match='layout'):
        SupportedCodeExportService().export({'objects': [], 'layout': 'bad'}, 'html_css')


@pytest.mark.django_db
def test_export_and_download_are_owner_scoped_and_reviewed(design):
    owner = User.objects.create_user('code_owner', password='Pass1234!')
    stranger = User.objects.create_user('code_stranger', password='Pass1234!')
    project = Project.objects.create(user=owner, name='A & B design', project_type='graphic', design_data=design)
    endpoint = f'/api/v1/projects/{project.id}/export-code/'

    denied = client_for(stranger).post(endpoint, {'format': 'html_css'}, format='json')
    assert denied.status_code == 404
    assert 'files' not in denied.data
    created = client_for(owner).post(endpoint, {'format': 'html_css'}, format='json')
    assert created.status_code == 200
    assert created.data['supported_layers'] == 3
    assert 'REVIEW.md' in created.data['files']
    repeated = client_for(owner).post(endpoint, {'format': 'html_css'}, format='json')
    assert repeated.status_code == 200
    assert repeated.data['files'] == created.data['files']
    assert project.design_data == design
    export = CodeExport.objects.get(pk=created.data['export_id'])
    url = f'/api/v1/projects/code-exports/{export.id}/download/'
    assert client_for(stranger).get(url).status_code == 404
    downloaded = client_for(owner).get(url)
    assert downloaded.status_code == 200
    assert downloaded['Content-Type'] == 'application/zip'
    assert 'a-b-design' in downloaded['Content-Disposition']


@pytest.mark.django_db
def test_invalid_format_and_disabled_flag_are_explicit(design):
    user = User.objects.create_user('code_flag_user', password='Pass1234!')
    project = Project.objects.create(user=user, name='Flags', project_type='graphic', design_data=design)
    endpoint = f'/api/v1/projects/{project.id}/export-code/'
    client = client_for(user)
    bad = client.post(endpoint, {'format': ['react']}, format='json')
    assert bad.status_code == 400 and bad.data['code'] == 'unsupported_export_format'
    with override_settings(DESIGN_TO_CODE_EXPORT_ENABLED=False):
        disabled = client.post(endpoint, {'format': 'html_css'}, format='json')
        legacy_safe_export = CodeExport.objects.create(
            user=user, project=project, format='html_css', status='completed',
            options={'exporter_version': 'constrained-v1'}, output_files={'REVIEW.md': 'safe'},
        )
        disabled_download = client.get(f'/api/v1/projects/code-exports/{legacy_safe_export.id}/download/')
    assert disabled.status_code == 503 and disabled.data['trace_id']
    assert disabled_download.status_code == 503 and disabled_download.data['trace_id']
    assert Project.objects.filter(pk=project.pk).exists()


@pytest.mark.django_db
def test_legacy_export_download_requires_safe_regeneration(design):
    owner = User.objects.create_user('code_legacy_user', password='Pass1234!')
    project = Project.objects.create(user=owner, name='Legacy', project_type='graphic', design_data=design)
    export = CodeExport.objects.create(user=owner, project=project, format='react', status='completed', output_files={'bad/path.jsx': 'unsafe'})
    response = client_for(owner).get(f'/api/v1/projects/code-exports/{export.id}/download/')
    assert response.status_code == 410
    assert response.data['code'] == 'legacy_export_requires_regeneration'
