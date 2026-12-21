import asyncio

import pytest
from channels.routing import URLRouter
from channels.testing import WebsocketCommunicator
from django.core.cache import cache
from django.test import override_settings
from django.urls import path
from asgiref.sync import sync_to_async

from projects.crdt_consumer import CRDTCollaborationConsumer
from projects.crdt_engine import CRDTClock, CRDTDocumentStore, CRDTOperation
from projects.models import Project


@pytest.fixture
def project(db, user):
    return Project.objects.create(user=user, name='Realtime test', project_type='graphic')


class InjectUser:
    def __init__(self, app, user):
        self.app = app
        self.user = user

    async def __call__(self, scope, receive, send):
        return await self.app({**scope, 'user': self.user}, receive, send)


def _socket(user, project_id):
    router = URLRouter([
        path('ws/project/<int:project_id>/crdt/', CRDTCollaborationConsumer.as_asgi()),
    ])
    return WebsocketCommunicator(InjectUser(router, user), f'/ws/project/{project_id}/crdt/')


@pytest.mark.django_db
def test_store_timeout_is_reported_instead_of_overwriting_a_locked_document():
    document_id = 'lock-timeout-test'
    lock_key = f'{CRDTDocumentStore.LOCK_PREFIX}{document_id}'
    CRDTDocumentStore.remove(document_id)
    cache.add(lock_key, 'another-writer', timeout=5)
    operation = CRDTOperation(
        'add_element', 'node', '', {}, CRDTClock(1, 0, 'writer'), 'writer', 'timeout-op',
    )
    with pytest.raises(TimeoutError):
        CRDTDocumentStore.apply_batch(document_id, [operation])
    cache.delete(lock_key)
    CRDTDocumentStore.remove(document_id)


async def _until_type(socket, wanted, limit=10):
    for _ in range(limit):
        message = await socket.receive_json_from(timeout=2)
        if message.get('type') == wanted:
            return message
    raise AssertionError(f'Missing {wanted} message')


@pytest.mark.django_db(transaction=True)
@pytest.mark.asyncio
@override_settings(REALTIME_CRDT_ENABLED=True)
async def test_two_clients_concurrent_adds_converge_after_reconnect(user, project):
    project.user = user
    await sync_to_async(project.save)()
    document_id = str(project.pk)
    CRDTDocumentStore.remove(document_id)
    first, second = _socket(user, project.pk), _socket(user, project.pk)
    assert (await first.connect())[0]
    assert (await first.receive_json_from())['type'] == 'snapshot'
    assert (await first.receive_json_from())['type'] == 'state_vector'
    assert (await second.connect())[0]
    assert (await second.receive_json_from())['type'] == 'snapshot'
    assert (await second.receive_json_from())['type'] == 'state_vector'

    async def add(socket, element_id, op_id, value):
        await socket.send_json_to({
            'action': 'crdt_op',
            'op': {
                'op_type': 'add_element', 'element_id': element_id, 'prop': '',
                'value': {'text': value}, 'origin': op_id, 'op_id': op_id,
                'clock': {'physical': 1000, 'logical': 0, 'node_id': op_id},
            },
        })

    await asyncio.gather(add(first, 'a', 'client-a-1', 'A'), add(second, 'b', 'client-b-1', 'B'))
    await _until_type(first, 'crdt_ops')
    await _until_type(first, 'crdt_ops')
    await _until_type(second, 'crdt_ops')
    await _until_type(second, 'crdt_ops')

    for socket in (first, second):
        await socket.send_json_to({'action': 'snapshot_request'})
    snapshot_a = await _until_type(first, 'snapshot')
    snapshot_b = await _until_type(second, 'snapshot')
    assert snapshot_a['data'] == snapshot_b['data']
    assert snapshot_a['data']['elements'] == {'a': {'text': 'A'}, 'b': {'text': 'B'}}

    await first.disconnect()
    await second.disconnect()
    reconnect = _socket(user, project.pk)
    assert (await reconnect.connect())[0]
    reopened = await reconnect.receive_json_from()
    assert reopened['type'] == 'snapshot'
    assert reopened['data'] == snapshot_a['data']
    await reconnect.disconnect()
    CRDTDocumentStore.remove(document_id)


@pytest.mark.django_db(transaction=True)
@pytest.mark.asyncio
@override_settings(REALTIME_CRDT_ENABLED=True)
async def test_other_account_cannot_join_and_revoked_collaborator_cannot_edit(user, user2, project):
    project.user = user
    await sync_to_async(project.save)()
    stranger = _socket(user2, project.pk)
    connected, _ = await stranger.connect()
    assert connected is False

    await sync_to_async(project.collaborators.add)(user2)
    collaborator = _socket(user2, project.pk)
    assert (await collaborator.connect())[0]
    await collaborator.receive_json_from()
    await collaborator.receive_json_from()
    await sync_to_async(project.collaborators.remove)(user2)
    await collaborator.send_json_to({
        'action': 'crdt_op',
        'op': {
            'op_type': 'add_element', 'element_id': 'blocked', 'prop': '',
            'value': {}, 'origin': 'revoked', 'op_id': 'revoked-1',
            'clock': {'physical': 1000, 'logical': 0, 'node_id': 'revoked'},
        },
    })
    closed = await collaborator.receive_output(timeout=2)
    assert closed['type'] == 'websocket.close'
    assert closed['code'] == 4003


@pytest.mark.django_db(transaction=True)
@pytest.mark.asyncio
@override_settings(REALTIME_CRDT_ENABLED=True)
async def test_malformed_operation_is_reported_and_not_applied(user, project):
    project.user = user
    await sync_to_async(project.save)()
    CRDTDocumentStore.remove(str(project.pk))
    socket = _socket(user, project.pk)
    assert (await socket.connect())[0]
    await socket.receive_json_from()
    await socket.receive_json_from()
    await socket.send_json_to({'action': 'crdt_op', 'op': {'op_type': 'bad'}})
    error = await _until_type(socket, 'error')
    assert error['code'] == 'invalid_operation'
    assert error['trace_id']
    await socket.send_to(text_data='{corrupt json')
    malformed = await _until_type(socket, 'error')
    assert malformed['code'] == 'invalid_message'
    await socket.send_json_to({'action': 'snapshot_request'})
    snapshot = await _until_type(socket, 'snapshot')
    assert snapshot['data']['elements'] == {}
    await socket.disconnect()
    CRDTDocumentStore.remove(str(project.pk))


@pytest.mark.django_db(transaction=True)
@pytest.mark.asyncio
@override_settings(REALTIME_CRDT_ENABLED=False)
async def test_rollout_flag_refuses_crdt_socket(user, project):
    project.user = user
    await sync_to_async(project.save)()
    socket = _socket(user, project.pk)
    connected, _ = await socket.connect()
    assert connected is False
