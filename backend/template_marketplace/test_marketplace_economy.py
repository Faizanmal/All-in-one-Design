"""Behavior tests for install rights, takedown, moderation and license records."""
import uuid
from decimal import Decimal

import pytest
from django.contrib.admin.sites import AdminSite
from django.test import RequestFactory
from django.urls import reverse
from django.db.models.deletion import ProtectedError
from rest_framework.test import APIClient

from accounts.models import User
from projects.models import Project
from .admin import MarketplaceTemplateAdmin
from .models import (
    MarketplaceTemplate, TemplateLicenseGrant, TemplateModerationEvent,
    TemplatePurchase,
)


@pytest.fixture
def marketplace_users(db):
    creator = User.objects.create_user('economy_creator', password='Pass1234!')
    consumer = User.objects.create_user('economy_consumer', password='Pass1234!')
    other = User.objects.create_user('economy_other', password='Pass1234!')
    return creator, consumer, other


def create_template(creator, **overrides):
    fields = {
        'creator': creator,
        'title': 'Editable poster',
        'slug': 'editable-poster',
        'description': 'A native editable design fixture.',
        'short_description': 'Editable poster fixture',
        'template_data': {
            'schema_version': 1,
            'canvas_background': '#fff',
            'objects': [{'id': 'title', 'type': 'text', 'text': 'Hello', 'left': 10}],
            'vector_paths': [{'id': 'curve', 'path': 'M0 0 L4 4'}],
        },
        'canvas_width': 800,
        'canvas_height': 600,
        'thumbnail': 'https://example.test/template.png',
        'pricing_type': 'free',
        'license_type': 'commercial',
        'commercial_use': True,
        'status': 'approved',
    }
    fields.update(overrides)
    return MarketplaceTemplate.objects.create(**fields)


def client_for(user):
    client = APIClient()
    client.force_authenticate(user)
    return client


@pytest.mark.django_db
def test_free_template_install_survives_publisher_deletion_and_snapshots_license(marketplace_users):
    creator, consumer, _ = marketplace_users
    template = create_template(creator)
    creator.delete()
    template.refresh_from_db()
    assert template.creator_id is None

    client = client_for(consumer)
    response = client.post(
        f'/api/v1/marketplace/templates/{template.slug}/use/',
        {'name': 'My editable poster'}, format='json', HTTP_IDEMPOTENCY_KEY=str(uuid.uuid4()),
    )
    assert response.status_code == 201
    project = Project.objects.get(pk=response.data['project_id'])
    grant = TemplateLicenseGrant.objects.get(pk=response.data['license_grant_id'])
    assert project.user == consumer
    assert project.design_data['objects'][0]['text'] == 'Hello'
    assert project.design_data['vector_paths'][0]['path'] == 'M0 0 L4 4'
    assert grant.template_id == template.id
    assert grant.license_type_snapshot == 'commercial'
    assert grant.commercial_use_snapshot is True
    assert grant.license_terms_version == 1
    assert 'client work' in grant.license_terms_snapshot
    assert 'Former creator' in client.get(f'/api/v1/marketplace/templates/{template.slug}/').data['creator_name']
    license_list = client.get('/api/v1/marketplace/licenses/')
    assert license_list.status_code == 200
    assert license_list.data[0]['license_type_snapshot'] == 'commercial'
    assert license_list.data[0]['project_id'] == project.id


@pytest.mark.django_db
def test_takedown_blocks_new_installs_but_keeps_projects_and_license_records(marketplace_users):
    creator, consumer, _ = marketplace_users
    template = create_template(creator)
    client = client_for(consumer)
    key = str(uuid.uuid4())
    created = client.post(
        f'/api/v1/marketplace/templates/{template.slug}/use/',
        {}, format='json', HTTP_IDEMPOTENCY_KEY=key,
    )
    assert created.status_code == 201
    project_id = created.data['project_id']
    grant_id = created.data['license_grant_id']

    template.status = 'suspended'
    template.save(update_fields=['status', 'updated_at'])
    denied = client.post(f'/api/v1/marketplace/templates/{template.slug}/use/', {}, format='json')
    assert denied.status_code == 404
    assert client.get('/api/v1/marketplace/templates/').status_code == 200
    assert Project.objects.filter(pk=project_id, user=consumer).exists()
    assert TemplateLicenseGrant.objects.filter(pk=grant_id, user=consumer).exists()
    with pytest.raises(ProtectedError):
        template.delete()


@pytest.mark.django_db
def test_license_grants_are_scoped_and_idempotency_returns_same_copy(marketplace_users):
    creator, consumer, other = marketplace_users
    template = create_template(creator)
    consumer_client = client_for(consumer)
    key = str(uuid.uuid4())
    url = f'/api/v1/marketplace/templates/{template.slug}/use/'
    first = consumer_client.post(url, {}, format='json', HTTP_IDEMPOTENCY_KEY=key)
    repeated = consumer_client.post(url, {}, format='json', HTTP_IDEMPOTENCY_KEY=key)
    conflict = consumer_client.post(
        f'/api/v1/marketplace/templates/{create_template(creator, title="Another", slug="another").slug}/use/',
        {}, format='json', HTTP_IDEMPOTENCY_KEY=key,
    )
    other_licenses = client_for(other).get('/api/v1/marketplace/licenses/')
    assert first.status_code == 201
    assert repeated.status_code == 200
    assert repeated.data['project_id'] == first.data['project_id']
    assert conflict.status_code == 409
    assert other_licenses.data == []
    assert Project.objects.filter(user=consumer).count() == 1
    assert TemplateLicenseGrant.objects.filter(user=consumer).count() == 1


@pytest.mark.django_db
def test_taken_down_purchase_history_preserves_policy_record(marketplace_users):
    creator, consumer, _ = marketplace_users
    template = create_template(creator, pricing_type='paid', license_type='extended', price=Decimal('25.00'))
    purchase = TemplatePurchase.objects.create(
        template=template, user=consumer, amount=Decimal('25.00'), status='completed',
        license_type_snapshot='extended', commercial_use_snapshot=True,
        license_terms_version=1, license_terms_snapshot='Historic extended grant terms.',
    )
    template.status = 'suspended'
    template.save(update_fields=['status', 'updated_at'])
    history = client_for(consumer).get('/api/v1/marketplace/purchased/')
    new_install = client_for(consumer).post(f'/api/v1/marketplace/templates/{template.slug}/use/', {}, format='json')
    assert history.status_code == 200
    assert history.data[0]['id'] == purchase.id
    assert history.data[0]['license_type_snapshot'] == 'extended'
    assert new_install.status_code == 404


@pytest.mark.django_db
def test_paid_checkout_never_grants_entitlement_without_payment_provider(marketplace_users):
    creator, consumer, _ = marketplace_users
    template = create_template(creator, pricing_type='paid', price=Decimal('15.00'))
    result = client_for(consumer).post(f'/api/v1/marketplace/templates/{template.slug}/purchase/', {}, format='json')
    assert result.status_code == 503
    assert result.data['code'] == 'template_checkout_unavailable'
    assert not TemplatePurchase.objects.filter(template=template, user=consumer).exists()


@pytest.mark.django_db
def test_only_template_owner_can_edit_and_malformed_template_cannot_be_installed(marketplace_users):
    creator, consumer, other = marketplace_users
    template = create_template(creator)
    unauthorized = client_for(other).patch(
        f'/api/v1/marketplace/templates/{template.slug}/', {'title': 'Hijacked'}, format='json',
    )
    assert unauthorized.status_code == 404
    transfer = client_for(creator).patch(
        f'/api/v1/marketplace/templates/{template.slug}/', {'creator': other.pk}, format='json',
    )
    template.refresh_from_db()
    assert transfer.status_code == 200
    assert template.creator_id == creator.pk
    template.template_data = ['corrupt']
    template.save(update_fields=['template_data', 'updated_at'])
    malformed = client_for(consumer).post(f'/api/v1/marketplace/templates/{template.slug}/use/', {}, format='json')
    assert malformed.status_code == 400
    assert malformed.data['code'] == 'template_document_invalid'
    assert Project.objects.filter(user=consumer).count() == 0


@pytest.mark.django_db
def test_moderation_actions_record_review_and_takedown_audit(marketplace_users):
    creator, _, _ = marketplace_users
    moderator = User.objects.create_superuser('marketplace_moderator', 'moderator@example.test', 'Pass1234!')
    template = create_template(creator, slug='pending-poster', status='pending')
    model_admin = MarketplaceTemplateAdmin(MarketplaceTemplate, AdminSite())
    request = RequestFactory().post('/admin/template_marketplace/marketplacetemplate/')
    request.user = moderator
    model_admin.approve_templates(request, MarketplaceTemplate.objects.filter(pk=template.pk))
    template.refresh_from_db()
    assert template.status == 'approved'
    model_admin.suspend_templates(request, MarketplaceTemplate.objects.filter(pk=template.pk))
    template.refresh_from_db()
    assert template.status == 'suspended'
    transitions = list(TemplateModerationEvent.objects.filter(template=template).order_by('id').values_list('from_status', 'to_status'))
    assert transitions == [('pending', 'approved'), ('approved', 'suspended')]
