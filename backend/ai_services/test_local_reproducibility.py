"""
Local reproducibility tests: missing AI credentials, permissions, bad inputs.
"""
import os
from unittest.mock import patch

import pytest
from rest_framework import status

from ai_services.enhanced_generation_engine import (
    EnhancedGenerationEngine,
    GenerationConfig,
    DesignCategory,
)
from ai_services.resilient_gateway import reset_resilient_gateway
from projects.models import Project


@pytest.fixture(autouse=True)
def _reset_gateway():
    reset_resilient_gateway()
    yield
    reset_resilient_gateway()


@pytest.mark.api
class TestMissingAICredentials:
    """Missing/invalid credentials must not look like successful designs."""

    def test_engine_returns_fallback_when_no_providers(self):
        env = {
            'GROQ_API_KEY': '',
            'OPENAI_API_KEY': '',
            'GOOGLE_API_KEY': '',
            'NVIDIA_API_KEY': '',
            'NEBIOUS_API_KEY': '',
            'NEBIUS_API_KEY': '',
            'ANTHROPIC_API_KEY': '',
        }
        with patch.dict(os.environ, env, clear=False):
            reset_resilient_gateway()
            engine = EnhancedGenerationEngine()
            result = engine.generate_design(
                GenerationConfig(
                    category=DesignCategory.LOGO,
                    prompt='Acme Corp modern logo',
                    canvas_width=512,
                    canvas_height=512,
                )
            )
        assert result['metadata']['status'] == 'fallback'
        assert result['components'] == []
        assert 'API' in result['metadata']['message'] or 'provider' in result['metadata']['message'].lower()

    def test_generate_layout_endpoint_returns_503_without_keys(self, auth_client):
        env = {
            'GROQ_API_KEY': '',
            'OPENAI_API_KEY': '',
            'GOOGLE_API_KEY': '',
            'NVIDIA_API_KEY': '',
            'NEBIOUS_API_KEY': '',
            'NEBIUS_API_KEY': '',
            'ANTHROPIC_API_KEY': '',
        }
        with patch.dict(os.environ, env, clear=False):
            reset_resilient_gateway()
            # Clear singleton engine so it picks up reset gateway
            import ai_services.enhanced_generation_engine as ege
            ege._engine = None
            response = auth_client.post(
                '/api/v1/ai/generate-layout/',
                {
                    'prompt': 'Modern landing page for a coffee brand',
                    'design_type': 'ui_ux',
                },
                format='json',
            )
        assert response.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
        assert response.data.get('error') == 'AI generation unavailable'
        assert (response.data.get('metadata') or {}).get('status') == 'fallback'
        # Must not look like a completed design payload
        assert not response.data.get('components')

    def test_generate_logo_endpoint_returns_503_without_keys(self, auth_client):
        env = {
            'GROQ_API_KEY': '',
            'OPENAI_API_KEY': '',
            'GOOGLE_API_KEY': '',
            'NVIDIA_API_KEY': '',
            'NEBIOUS_API_KEY': '',
            'NEBIUS_API_KEY': '',
            'ANTHROPIC_API_KEY': '',
        }
        with patch.dict(os.environ, env, clear=False):
            reset_resilient_gateway()
            import ai_services.enhanced_generation_engine as ege
            ege._engine = None
            response = auth_client.post(
                '/api/v1/ai/generate-logo/',
                {'company_name': 'SkyTrip', 'style': 'modern'},
                format='json',
            )
        assert response.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
        assert response.data.get('error') == 'AI generation unavailable'


@pytest.mark.api
class TestProjectLocalLoop:
    """Create → save → reopen → export + permission / validation."""

    def test_create_returns_id(self, auth_client):
        response = auth_client.post(
            '/api/v1/projects/',
            {
                'name': 'Local Repro Project',
                'project_type': 'graphic',
                'canvas_width': 800,
                'canvas_height': 600,
            },
            format='json',
        )
        assert response.status_code == status.HTTP_201_CREATED
        assert 'id' in response.data
        assert isinstance(response.data['id'], int)

    def test_save_reopen_export_and_other_account_denied(
        self, auth_client, auth_client2, user2
    ):
        create = auth_client.post(
            '/api/v1/projects/',
            {'name': 'Owned', 'project_type': 'graphic'},
            format='json',
        )
        assert create.status_code == 201
        project_id = create.data['id']

        design = {
            'version': '5.3.0',
            'objects': [{'type': 'textbox', 'text': 'Hello', 'left': 10, 'top': 10}],
            'background': '#fff',
        }
        save = auth_client.post(
            f'/api/v1/projects/{project_id}/save_design/',
            {'design_data': design},
            format='json',
        )
        assert save.status_code in (200, 201)

        reopen = auth_client.get(f'/api/v1/projects/{project_id}/')
        assert reopen.status_code == 200
        assert (reopen.data.get('design_data') or {}).get('objects')

        export = auth_client.post(f'/api/v1/projects/{project_id}/export_svg/')
        assert export.status_code == 200

        # Negative permission — other account
        assert auth_client2.get(f'/api/v1/projects/{project_id}/').status_code in (
            403,
            404,
        )
        assert auth_client2.post(
            f'/api/v1/projects/{project_id}/save_design/',
            {'design_data': design},
            format='json',
        ).status_code in (403, 404)

    def test_missing_design_data_returns_400(self, auth_client, user):
        project = Project.objects.create(
            user=user, name='Blank', project_type='graphic'
        )
        response = auth_client.post(
            f'/api/v1/projects/{project.id}/save_design/',
            {},
            format='json',
        )
        assert response.status_code == status.HTTP_400_BAD_REQUEST
        assert 'design_data' in str(response.data).lower()

    def test_repeated_save_is_idempotent_enough(self, auth_client, user):
        project = Project.objects.create(
            user=user, name='Repeat', project_type='graphic', design_data={}
        )
        payload = {'design_data': {'objects': [{'type': 'rect'}]}}
        first = auth_client.post(
            f'/api/v1/projects/{project.id}/save_design/', payload, format='json'
        )
        second = auth_client.post(
            f'/api/v1/projects/{project.id}/save_design/', payload, format='json'
        )
        assert first.status_code in (200, 201)
        assert second.status_code in (200, 201)
