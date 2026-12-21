"""
CRDT-aware WebSocket consumer for conflict-free real-time collaboration.

Wraps the existing CollaborativeCanvasConsumer with CRDT operation
handling so that concurrent edits from multiple users are merged
automatically using LWW (Last-Writer-Wins) semantics and a Hybrid
Logical Clock.
"""

import uuid
import logging
import json
import math
import time
from django.conf import settings
from channels.generic.websocket import AsyncJsonWebsocketConsumer
from channels.db import database_sync_to_async

from .crdt_engine import (
    CRDTClock,
    CRDTOperation,
    CRDTDocumentStore,
)

logger = logging.getLogger(__name__)


class CRDTCollaborationConsumer(AsyncJsonWebsocketConsumer):
    """
    WebSocket consumer using CRDT operations for conflict-free editing.

    Protocol messages (client → server):
      { "action": "crdt_op",       "op": <CRDTOperation dict> }
      { "action": "crdt_batch",    "ops": [<CRDTOperation dict>, ...] }
      { "action": "sync_request",  "since_version": <int> }
      { "action": "snapshot_request" }
      { "action": "cursor_move",   "position": {x, y} }
      { "action": "presence_update", "status": "idle" | "editing" | "away" }
      { "action": "ping" }

    Protocol messages (server → client):
      { "type": "crdt_ops",      "ops": [...], "version": <int> }
      { "type": "snapshot",      "data": {...} }
      { "type": "state_vector",  "data": {...} }
      { "type": "cursor_update", ... }
      { "type": "user_joined",   ... }
      { "type": "user_left",     ... }
      { "type": "pong" }
    """

    async def connect(self):
        self.joined = False
        self.user = self.scope['user']
        self.project_id = self.scope['url_route']['kwargs']['project_id']
        self.room = f'crdt_{self.project_id}'
        self.session_id = str(uuid.uuid4())

        if not getattr(settings, 'REALTIME_CRDT_ENABLED', False):
            await self.close(code=1013)
            return

        if not self.user or self.user.is_anonymous:
            await self.close(code=4001)
            return

        has_access = await self._check_access()
        if not has_access:
            await self.close(code=4003)
            return

        # Join channel group
        await self.channel_layer.group_add(self.room, self.channel_name)
        self.joined = True
        await self.accept()

        # The cache backend is Redis in production so worker restarts and reconnects
        # load the same snapshot and operation log.
        self.doc = await self._load_document()

        # Initialise per-session HLC
        self.clock = CRDTClock(node_id=self.session_id)

        # Send current state to the newly connected client
        await self.send_json({
            'type': 'snapshot',
            'data': self.doc.snapshot(),
        })
        await self.send_json({
            'type': 'state_vector',
            'data': self.doc.state_vector(),
        })

        # Announce presence
        await self.channel_layer.group_send(self.room, {
            'type': 'presence.joined',
            'user_id': self.user.id,
            'username': self.user.username,
            'session_id': self.session_id,
        })

        logger.info(
            'CRDT session %s opened for project %s by %s',
            self.session_id, self.project_id, self.user.username,
        )

    async def disconnect(self, close_code):
        if getattr(self, 'joined', False):
            if getattr(self, 'user', None) and self.user.is_authenticated:
                await self.channel_layer.group_send(self.room, {
                    'type': 'presence.left',
                    'user_id': self.user.id,
                    'username': self.user.username,
                    'session_id': self.session_id,
                })
            await self.channel_layer.group_discard(self.room, self.channel_name)

    # ------------------------------------------------------------------
    # Receive dispatcher
    # ------------------------------------------------------------------

    async def receive(self, text_data=None, bytes_data=None):
        """Reject malformed or oversized frames with a recoverable protocol error."""
        if text_data is None or len(text_data) > 1_100_000:
            await self._send_error('invalid_message', 'Message is missing or exceeds the 1 MiB limit')
            return
        try:
            content = json.loads(text_data)
        except (TypeError, ValueError):
            await self._send_error('invalid_message', 'Message must contain valid JSON')
            return
        await self.receive_json(content)

    async def receive_json(self, content: dict, **kwargs):
        if not isinstance(content, dict):
            await self._send_error('invalid_message', 'Message must be a JSON object')
            return
        action = content.get('action', '')

        if action != 'ping' and not await self._check_access():
            await self._send_error('permission_denied', 'Room access was revoked')
            await self.close(code=4003)
            return

        handlers = {
            'crdt_op': self._handle_crdt_op,
            'crdt_batch': self._handle_crdt_batch,
            'sync_request': self._handle_sync_request,
            'snapshot_request': self._handle_snapshot_request,
            'cursor_move': self._handle_cursor_move,
            'presence_update': self._handle_presence_update,
            'ping': self._handle_ping,
        }

        handler = handlers.get(action)
        if handler:
            if action in {'crdt_op', 'crdt_batch'} and not await self._check_edit():
                await self._send_error('permission_denied', 'Edit access was revoked or this account is view-only')
                return
            try:
                await handler(content)
            except (TypeError, ValueError, KeyError, OverflowError) as exc:
                logger.warning('Rejected malformed CRDT request for project %s: %s', self.project_id, exc)
                await self._send_error('invalid_operation', 'The collaboration operation is invalid')
            except Exception:
                trace_id = str(uuid.uuid4())
                logger.exception('CRDT operation failed trace_id=%s project=%s', trace_id, self.project_id)
                await self._send_error('operation_failed', 'Could not apply collaboration operation', trace_id)
        else:
            await self._send_error('unknown_action', 'Unknown collaboration action')

    async def _send_error(self, code: str, message: str, trace_id: str | None = None):
        await self.send_json({
            'type': 'error',
            'code': code,
            'message': message,
            'trace_id': trace_id or str(uuid.uuid4()),
        })

    @staticmethod
    def _parse_operation(raw: dict) -> CRDTOperation:
        if not isinstance(raw, dict):
            raise ValueError('operation must be an object')
        op = CRDTOperation.from_dict(raw)
        if op.op_type not in {'set', 'delete', 'add_element', 'remove_element'}:
            raise ValueError('unsupported operation')
        if not op.element_id or len(op.element_id) > 128:
            raise ValueError('invalid element id')
        if op.op_type in {'set', 'delete'} and (not op.prop or len(op.prop) > 128):
            raise ValueError('invalid property')
        if op.op_type == 'add_element' and not isinstance(op.value, dict):
            raise ValueError('add operation requires object properties')
        try:
            encoded = json.dumps(op.value, allow_nan=False, separators=(',', ':'))
        except (TypeError, ValueError) as exc:
            raise ValueError('operation value must be valid JSON') from exc
        if len(encoded) > 262144:
            raise ValueError('operation payload exceeds 256 KiB')
        clock = raw.get('clock')
        if not isinstance(clock, dict):
            raise ValueError('invalid operation clock')
        physical, logical = clock.get('physical'), clock.get('logical')
        if (not isinstance(physical, (int, float)) or not math.isfinite(physical)
                or physical < 0 or physical > (time.time() + 300) * 1000
                or not isinstance(logical, int) or logical < 0):
            raise ValueError('invalid operation clock')
        # Older clients did not send operation IDs. Accept them for wire
        # compatibility, but generate a non-replayable ID for this delivery.
        if not op.op_id:
            op.op_id = str(uuid.uuid4())
        if len(op.op_id) > 128:
            raise ValueError('operation id is too long')
        return op

    # ------------------------------------------------------------------
    # CRDT handlers
    # ------------------------------------------------------------------

    async def _handle_crdt_op(self, content: dict):
        op = self._parse_operation(content.get('op'))
        op.origin = self.session_id

        # Merge clocks
        self.clock = self.clock.merge(op.clock)
        op.clock = self.clock.tick()

        applied, self.doc = await self._apply_operations([op])
        if applied:
            await self.channel_layer.group_send(self.room, {
                'type': 'crdt.broadcast',
                'ops': [item.to_dict() for item in applied],
                'version': self.doc.version,
                'origin': self.session_id,
            })
        else:
            await self.send_json({'type': 'crdt_ack', 'op_ids': [op.op_id], 'version': self.doc.version})

    async def _handle_crdt_batch(self, content: dict):
        raw_ops = content.get('ops', [])
        if not isinstance(raw_ops, list) or not raw_ops or len(raw_ops) > 100:
            raise ValueError('batch must contain 1 to 100 operations')
        if len(json.dumps(raw_ops, allow_nan=False, separators=(',', ':'))) > 1_000_000:
            raise ValueError('batch payload exceeds 1 MiB')
        ops = [self._parse_operation(d) for d in raw_ops]
        for op in ops:
            op.origin = self.session_id
            self.clock = self.clock.merge(op.clock)
            op.clock = self.clock.tick()

        applied, self.doc = await self._apply_operations(ops)
        if applied:
            await self.channel_layer.group_send(self.room, {
                'type': 'crdt.broadcast',
                'ops': [op.to_dict() for op in applied],
                'version': self.doc.version,
                'origin': self.session_id,
            })
        await self.send_json({
            'type': 'crdt_ack',
            'op_ids': [op.op_id for op in ops],
            'version': self.doc.version,
        })

    async def _handle_sync_request(self, content: dict):
        since = content.get('since_version', 0)
        if not isinstance(since, int) or since < 0:
            raise ValueError('since_version must be a non-negative integer')
        self.doc = await self._load_document()
        ops = self.doc.ops_since(since)
        await self.send_json({
            'type': 'crdt_ops',
            'ops': ops,
            'version': self.doc.version,
        })

    async def _handle_snapshot_request(self, _content: dict):
        self.doc = await self._load_document()
        await self.send_json({
            'type': 'snapshot',
            'data': self.doc.snapshot(),
        })

    async def _handle_cursor_move(self, content: dict):
        await self.channel_layer.group_send(self.room, {
            'type': 'cursor.broadcast',
            'user_id': self.user.id,
            'username': self.user.username,
            'position': content.get('position', {}),
            'session_id': self.session_id,
        })

    async def _handle_presence_update(self, content: dict):
        await self.channel_layer.group_send(self.room, {
            'type': 'presence.update',
            'user_id': self.user.id,
            'username': self.user.username,
            'status': content.get('status', 'idle'),
            'session_id': self.session_id,
        })

    async def _handle_ping(self, _content: dict):
        await self.send_json({'type': 'pong'})

    # ------------------------------------------------------------------
    # Group message handlers (channel layer → WebSocket)
    # ------------------------------------------------------------------

    async def crdt_broadcast(self, event: dict):
        """Forward CRDT ops to all clients (including origin for ack)."""
        if not await self._check_access():
            await self.close(code=4003)
            return
        await self.send_json({
            'type': 'crdt_ops',
            'ops': event['ops'],
            'version': event['version'],
            'origin': event.get('origin', ''),
        })

    async def workspace_access_revoked(self, event: dict):
        if int(event.get('user_id', -1)) != self.user.id:
            return
        await self._send_error('workspace_access_revoked', 'Workspace access was removed.')
        await self.close(code=4003)

    async def cursor_broadcast(self, event: dict):
        if not await self._check_access():
            await self.close(code=4003)
            return
        if event.get('session_id') != self.session_id:
            await self.send_json({
                'type': 'cursor_update',
                'user_id': event['user_id'],
                'username': event['username'],
                'position': event['position'],
            })

    async def presence_joined(self, event: dict):
        if not await self._check_access():
            await self.close(code=4003)
            return
        if event.get('session_id') != self.session_id:
            await self.send_json({
                'type': 'user_joined',
                'user_id': event['user_id'],
                'username': event['username'],
            })

    async def presence_left(self, event: dict):
        if not await self._check_access():
            await self.close(code=4003)
            return
        await self.send_json({
            'type': 'user_left',
            'user_id': event['user_id'],
            'username': event['username'],
        })

    async def presence_update(self, event: dict):
        if not await self._check_access():
            await self.close(code=4003)
            return
        if event.get('session_id') != self.session_id:
            await self.send_json({
                'type': 'presence_update',
                'user_id': event['user_id'],
                'username': event['username'],
                'status': event['status'],
            })

    # ------------------------------------------------------------------
    # Helpers
    # ------------------------------------------------------------------

    @database_sync_to_async
    def _check_access(self) -> bool:
        from .models import Project
        from .object_access import can
        project = Project.objects.filter(id=self.project_id).first()
        return bool(project and can(self.user, project, 'join_room'))

    @database_sync_to_async
    def _load_document(self):
        return CRDTDocumentStore.get_or_create(self.project_id)

    @database_sync_to_async
    def _apply_operations(self, operations):
        return CRDTDocumentStore.apply_batch(self.project_id, operations)

    @database_sync_to_async
    def _check_edit(self) -> bool:
        from .models import Project
        from .object_access import can
        project = Project.objects.filter(id=self.project_id).first()
        return bool(project and can(self.user, project, 'edit_room'))
