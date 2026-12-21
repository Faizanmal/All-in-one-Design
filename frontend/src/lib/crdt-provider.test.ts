import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CRDTProvider } from './crdt-provider';

class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  sent: string[] = [];
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  constructor(public url: string) { FakeSocket.instances.push(this); }
  send(data: string) { this.sent.push(data); }
  close(code = 1000) {
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.({ code } as CloseEvent);
  }
  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.(new Event('open'));
  }
  receive(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent);
  }
}

describe('CRDTProvider reconnect behavior', () => {
  beforeEach(() => {
    FakeSocket.instances = [];
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    localStorage.setItem('access_token', 'session-jwt');
  });

  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('keeps unacknowledged operations for retry, drops acknowledged ones, and stops reconnecting after disconnect', () => {
    const provider = new CRDTProvider('42');
    provider.connect();
    expect(FakeSocket.instances[0].url).toContain('token=session-jwt');
    FakeSocket.instances[0].open();

    provider.addElement('node-a', { text: 'persist me' });
    const firstOperation = JSON.parse(FakeSocket.instances[0].sent.at(-1)!).op;
    expect(firstOperation.op_id).toBeTruthy();
    FakeSocket.instances[0].receive({ type: 'crdt_ack', op_ids: [firstOperation.op_id], version: 1 });

    provider.setProperty('node-a', 'fill', '#123456');
    const secondOperation = JSON.parse(FakeSocket.instances[0].sent.at(-1)!).op;
    FakeSocket.instances[0].close(1006);
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.instances).toHaveLength(2);
    FakeSocket.instances[1].open();
    const retryBatch = JSON.parse(FakeSocket.instances[1].sent[0]);
    expect(retryBatch.action).toBe('crdt_batch');
    expect(retryBatch.ops.map((operation: { op_id: string }) => operation.op_id)).toEqual([secondOperation.op_id]);

    provider.disconnect();
    vi.advanceTimersByTime(60000);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('surfaces authentication and permission failures without reconnect loops', () => {
    const provider = new CRDTProvider('42');
    const errors: unknown[] = [];
    provider.on('connection_error', (error) => errors.push(error));
    provider.connect();
    FakeSocket.instances[0].close(4003);
    vi.advanceTimersByTime(60000);
    expect(errors).toHaveLength(1);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('does not open a socket without an account token', () => {
    localStorage.removeItem('access_token');
    const provider = new CRDTProvider('42');
    const errors: unknown[] = [];
    provider.on('connection_error', (error) => errors.push(error));
    provider.connect();
    expect(FakeSocket.instances).toHaveLength(0);
    expect(errors).toHaveLength(1);
  });
});
