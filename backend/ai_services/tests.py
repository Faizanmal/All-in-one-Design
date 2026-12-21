from django.test import TestCase
from django.contrib.auth.models import User
from rest_framework.test import APITestCase, APIClient
from rest_framework import status
from unittest.mock import patch, MagicMock

import os
from .services import AIDesignService as AIService
from .accessibility_service import AccessibilityAuditor as AccessibilityService
from .models import AIGenerationRequest
from projects.models import Project
from .advanced_ai_models import AIDesignSuggestion


class AIServiceTests(TestCase):
    """Test AI service functionality."""
    
    def setUp(self):
        self.user = User.objects.create_user(
            username='testuser',
            email='test@example.com',
            password='testpass123'
        )
        with patch.dict(os.environ, {'GROQ_API_KEY': 'test_key'}):
            self.ai_service = AIService()
    
    @patch('groq.Groq')  # Mock Groq instead of OpenAI
    def test_generate_design_suggestions(self, mock_groq):
        """Test design suggestion generation."""
        mock_client = MagicMock()
        mock_groq.return_value = mock_client
        mock_client.chat.completions.create.return_value = MagicMock(
            choices=[MagicMock(message=MagicMock(content='Test suggestion'))]
        )
        
        # Since AIDesignService uses Groq, and the method is generate_layout_from_prompt
        # Let's test that method instead
        result = self.ai_service.generate_layout_from_prompt(
            prompt="Create a modern landing page",
            design_type='ui_ux'
        )
        
        self.assertIsInstance(result, dict)
        # The method returns a dict with design structure
    
    def test_ai_generation_model(self):
        """Test AI generation model."""
        generation = AIGenerationRequest.objects.create(
            user=self.user,
            prompt="Test prompt",
            request_type="text_content",
            model_used="gpt-4",
            result={"test": "data"},
            status="completed"
        )
        
        self.assertEqual(generation.user, self.user)
        self.assertEqual(generation.prompt, "Test prompt")
        self.assertEqual(generation.status, "completed")
        self.assertIsNotNone(generation.created_at)


class AccessibilityServiceTests(TestCase):
    """Test accessibility service functionality."""
    
    def setUp(self):
        self.user = User.objects.create_user(
            username='testuser',
            email='test@example.com',
            password='testpass123'
        )
        self.accessibility_service = AccessibilityService()
    
    def test_check_color_contrast(self):
        """Test color contrast checking."""
        result = self.accessibility_service.check_color_contrast(
            foreground="#000000",
            background="#FFFFFF"
        )
        
        self.assertIsInstance(result, dict)
        self.assertIn('ratio', result)
        self.assertIn('compliant', result)
        self.assertTrue(result['compliant'])  # Black on white should be compliant
    
    def test_accessibility_report_model(self):
        """Test accessibility auditor returns expected format."""
        result = self.accessibility_service.check_color_contrast(
            foreground="#FFFFFF",
            background="#000000"
        )
        
        self.assertIsInstance(result, dict)
        self.assertIn('ratio', result)


class AIServiceAPITests(APITestCase):
    """Test AI service API endpoints."""
    
    def setUp(self):
        self.user = User.objects.create_user(
            username='testuser',
            email='test@example.com',
            password='testpass123'
        )
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)
    
    def test_generate_suggestions_endpoint(self):
        """Suggestion listing returns only the authenticated user's records."""
        own_project = Project.objects.create(user=self.user, name='Mine', project_type='ui_ux')
        other_user = User.objects.create_user(username='other', password='testpass123')
        other_project = Project.objects.create(user=other_user, name='Theirs', project_type='ui_ux')
        own = AIDesignSuggestion.objects.create(
            project=own_project, suggestion_type='layout', title='Own suggestion', description='Try a grid'
        )
        AIDesignSuggestion.objects.create(
            project=other_project, suggestion_type='layout', title='Private suggestion', description='Hidden'
        )

        response = self.client.get('/api/v1/ai/suggestions/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual([row['id'] for row in response.data['results']], [own.id])
    
    def test_accessibility_check_endpoint(self):
        """Test accessibility check API endpoint."""
        url = '/api/v1/ai/accessibility/check-contrast/'
        data = {
            'foreground': '#000000',
            'background': '#FFFFFF'
        }
        
        response = self.client.post(url, data, format='json')
        
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(response.data['passes_wcag_aa'])
