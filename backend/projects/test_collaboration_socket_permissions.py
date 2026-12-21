import pytest
from asgiref.sync import sync_to_async
from channels.routing import URLRouter
from channels.testing import WebsocketCommunicator
from django.urls import path

from projects.collaboration_consumer import CollaborativeCanvasConsumer
from projects.models import Project


class InjectUser:
    def __init__(self, app, user):
        self.app = app
        self.user = user

    async def __call__(self, scope, receive, send):
        return await self.app({**scope, 'user': self.user}, receive, send)


def _socket(user, project_id):
    router = URLRouter([
        path('ws/canvas/<int:project_id>/', CollaborativeCanvasConsumer.as_asgi()),
    ])
    return WebsocketCommunicator(InjectUser(router, user), f'/ws/canvas/{project_id}/')


@pytest.mark.django_db(transaction=True)
@pytest.mark.asyncio
async def test_private_project_socket_rejects_another_account(user, user2):
    project = await sync_to_async(Project.objects.create)(
        user=user, name='Private socket', project_type='graphic', is_public=False,
    )
    socket = _socket(user2, project.pk)
    connected, _ = await socket.connect()
    assert connected is False


@pytest.mark.django_db(transaction=True)
@pytest.mark.asyncio
async def test_public_viewer_can_join_but_cannot_send_full_document_sync(user, user2):
    project = await sync_to_async(Project.objects.create)(
        user=user, name='Public review', project_type='graphic', is_public=True,
    )
    socket = _socket(user2, project.pk)
    assert (await socket.connect())[0]
    assert (await socket.receive_json_from())['type'] == 'active_users'
    await socket.send_json_to({
        'action': 'design_sync',
        'design_data': {'objects': [{'id': 'overwrite'}]},
        'timestamp': 1,
    })
    denied = await socket.receive_json_from()
    assert denied['type'] == 'error'
    assert denied['code'] == 'permission_denied'
    await socket.disconnect()


@pytest.mark.django_db(transaction=True)
@pytest.mark.asyncio
async def test_revoked_collaborator_is_denied_on_next_socket_message(user, user2):
    project = await sync_to_async(Project.objects.create)(
        user=user, name='Revocable socket', project_type='graphic', is_public=False,
    )
    await sync_to_async(project.collaborators.add)(user2)
    socket = _socket(user2, project.pk)
    assert (await socket.connect())[0]
    await socket.receive_json_from()
    await sync_to_async(project.collaborators.remove)(user2)
    await socket.send_json_to({'action': 'cursor_move', 'position': {'x': 1, 'y': 2}})
    closed = await socket.receive_output(timeout=2)
    assert closed['type'] == 'websocket.close'
    assert closed['code'] == 4003
