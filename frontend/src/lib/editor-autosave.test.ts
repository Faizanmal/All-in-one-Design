import { describe, expect, it, vi } from 'vitest';
import {
  EditorAutosaveController,
  editorDraftKey,
  getEditorDraft,
  type EditorDraft,
  type EditorDraftStore,
} from './editor-autosave';

class MemoryDraftStore implements EditorDraftStore {
  values = new Map<string, EditorDraft>();
  async get(key: string) { return this.values.get(key); }
  async set(key: string, value: EditorDraft) { this.values.set(key, structuredClone(value)); }
  async delete(key: string) { this.values.delete(key); }
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

describe('EditorAutosaveController', () => {
  it('flushes a recent drag snapshot at the original deadline during continued movement', async () => {
    vi.useFakeTimers();
    const store = new MemoryDraftStore();
    const remote = vi.fn(async (_id: number, data: Record<string, unknown>) => ({ content_revision: 2, ...data }));
    const controller = new EditorAutosaveController({ userId: 2, projectId: 11, store, isOnline: () => true, saveRemote: remote, delayMs: 20 });
    controller.stage({ objects: [{ left: 1 }] });
    await vi.advanceTimersByTimeAsync(10);
    controller.stage({ objects: [{ left: 2 }] });
    await vi.advanceTimersByTimeAsync(10);
    expect(remote).toHaveBeenCalledWith(11, { objects: [{ left: 2 }] }, undefined);
    await controller.dispose();
    vi.useRealTimers();
  });

  it('treats a missing draft as empty and deletes corrupted draft data without opening it', async () => {
    const store = new MemoryDraftStore();
    expect(await getEditorDraft(9, 10, store)).toBeUndefined();
    const cyclic: Record<string, unknown> = { objects: [] };
    cyclic.self = cyclic;
    store.values.set(editorDraftKey(9, 10), {
      userId: 9, projectId: 10, updatedAt: Date.now(), designData: cyclic,
    });
    await expect(getEditorDraft(9, 10, store)).rejects.toThrow(/corrupted/);
    expect(store.values.has(editorDraftKey(9, 10))).toBe(false);
  });

  it('preserves drag snapshots offline and keeps project drafts isolated across switches', async () => {
    const store = new MemoryDraftStore();
    let online = false;
    const remote = vi.fn(async (_id: number, data: Record<string, unknown>) => ({ content_revision: 2, ...data }));
    const first = new EditorAutosaveController({ userId: 7, projectId: 101, baseRevision: 1, store, isOnline: () => online, saveRemote: remote, delayMs: 10_000 });
    for (let x = 1; x <= 40; x += 1) {
      first.stage({ objects: [{ type: 'rect', left: x, top: x * 2 }], plugin: { preserve: true } });
    }
    await first.flush();
    await first.dispose();
    expect((await store.get(editorDraftKey(7, 101)))?.designData.objects).toEqual([{ type: 'rect', left: 40, top: 80 }]);
    expect(remote).not.toHaveBeenCalled();

    const second = new EditorAutosaveController({ userId: 7, projectId: 202, baseRevision: 4, store, isOnline: () => online, saveRemote: remote, delayMs: 10_000 });
    second.stage({ objects: [{ type: 'circle', left: 8 }], plugin: { preserve: true } });
    await second.dispose();
    expect(await store.get(editorDraftKey(7, 101))).toBeDefined();
    expect(await store.get(editorDraftKey(7, 202))).toBeDefined();

    online = true;
    const reopened = await store.get(editorDraftKey(7, 101));
    const retry = new EditorAutosaveController({ userId: 7, projectId: 101, baseRevision: 9, store, isOnline: () => online, saveRemote: remote, delayMs: 10_000 });
    await retry.adoptDraft(reopened!);
    await retry.flush();
    expect(remote).toHaveBeenCalledWith(101, { objects: [{ type: 'rect', left: 40, top: 80 }], plugin: { preserve: true } }, 1);
    expect(await store.get(editorDraftKey(7, 101))).toBeUndefined();
    await retry.dispose();
  });

  it('flushes the latest edit after an earlier network save is still in flight', async () => {
    const store = new MemoryDraftStore();
    let release!: (value: { content_revision: number }) => void;
    const remote = vi.fn()
      .mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
      .mockResolvedValueOnce({ content_revision: 3 });
    const controller = new EditorAutosaveController({ userId: 1, projectId: 5, baseRevision: 1, store, isOnline: () => true, saveRemote: remote, delayMs: 10_000 });
    controller.stage({ objects: [{ left: 1 }] });
    const firstFlush = controller.flush();
    await tick();
    controller.stage({ objects: [{ left: 2 }] });
    release({ content_revision: 2 });
    await firstFlush;
    await tick();
    await controller.flush();
    expect(remote).toHaveBeenNthCalledWith(2, 5, { objects: [{ left: 2 }] }, 2);
    expect(await store.get(editorDraftKey(1, 5))).toBeUndefined();
    await controller.dispose();
  });

  it('retains a local draft after a timed-out request and allows a retry', async () => {
    const store = new MemoryDraftStore();
    let fail = true;
    const statuses: string[] = [];
    const controller = new EditorAutosaveController({
      userId: 3, projectId: 8, baseRevision: 2, store, isOnline: () => true, delayMs: 10_000,
      onStatus: status => statuses.push(status),
      saveRemote: async () => {
        if (fail) throw Object.assign(new Error('request timed out'), { code: 'ECONNABORTED' });
        return { content_revision: 3 };
      },
    });
    controller.stage({ objects: [{ id: 'safe' }] });
    await controller.flush();
    expect(controller.currentStatus).toBe('error');
    expect((await store.get(editorDraftKey(3, 8)))?.designData).toEqual({ objects: [{ id: 'safe' }] });
    fail = false;
    await controller.flush();
    expect(controller.currentStatus).toBe('saved');
    expect(statuses).toContain('saving');
    await controller.dispose();
  });

  it('survives offline edit, refresh, another offline edit, and reconnect without duplicate saves', async () => {
    const store = new MemoryDraftStore();
    let online = false;
    const remote = vi.fn(async (_id: number, _data: Record<string, unknown>, revision?: number) => ({ content_revision: (revision ?? 0) + 1 }));
    const beforeRefresh = new EditorAutosaveController({ userId: 8, projectId: 32, baseRevision: 5, store, isOnline: () => online, saveRemote: remote, delayMs: 60_000 });
    beforeRefresh.stage({ objects: [{ id: 'title', text: 'Offline draft' }] });
    await beforeRefresh.flush();
    await beforeRefresh.dispose();
    expect(remote).not.toHaveBeenCalled();

    const afterRefresh = new EditorAutosaveController({ userId: 8, projectId: 32, baseRevision: 5, store, isOnline: () => online, saveRemote: remote, delayMs: 60_000 });
    const recovered = await getEditorDraft(8, 32, store);
    await afterRefresh.adoptDraft(recovered!);
    afterRefresh.stage({ objects: [{ id: 'title', text: 'Edited after refresh' }] });
    await afterRefresh.flush();
    expect(remote).not.toHaveBeenCalled();

    online = true;
    await afterRefresh.flush();
    await afterRefresh.flush();
    expect(remote).toHaveBeenCalledTimes(1);
    expect(remote).toHaveBeenCalledWith(32, { objects: [{ id: 'title', text: 'Edited after refresh' }] }, 5);
    expect(await store.get(editorDraftKey(8, 32))).toBeUndefined();
    await afterRefresh.dispose();
  });

  it('blocks queued writes after permission is revoked until an explicit retry', async () => {
    const store = new MemoryDraftStore();
    let permissionRevoked = true;
    const remote = vi.fn(async () => {
      if (permissionRevoked) throw Object.assign(new Error('forbidden'), { status: 403, trace_id: 'trace-revoked' });
      return { content_revision: 9 };
    });
    const controller = new EditorAutosaveController({
      userId: 4, projectId: 404, baseRevision: 8, store, isOnline: () => true, delayMs: 10_000,
      onStatus: (_status, traceId) => { if (traceId) expect(traceId).toBe('trace-revoked'); },
      saveRemote: remote,
    });
    controller.stage({ objects: [{ id: 'private' }] });
    await controller.flush();
    expect(controller.currentStatus).toBe('blocked');
    expect((await store.get(editorDraftKey(4, 404)))?.designData).toEqual({ objects: [{ id: 'private' }] });
    await controller.flush();
    expect(remote).toHaveBeenCalledTimes(1);
    permissionRevoked = false;
    await controller.retry();
    expect(remote).toHaveBeenCalledTimes(2);
    expect(controller.currentStatus).toBe('saved');
    expect(await store.get(editorDraftKey(4, 404))).toBeUndefined();
    await controller.dispose();
  });

  it('rebases autosave on an authorized campaign copy replacement without replaying an old draft', async () => {
    const store = new MemoryDraftStore();
    const remote = vi.fn(async (_id: number, _data: Record<string, unknown>, revision?: number) => ({ content_revision: (revision ?? 0) + 1 }));
    const controller = new EditorAutosaveController({ userId: 4, projectId: 404, baseRevision: 7, store, isOnline: () => true, delayMs: 60_000, saveRemote: remote });
    controller.stage({ objects: [{ id: 'headline', text: 'Local pending edit' }] });
    await controller.flush();
    await controller.adoptRemoteReplacement({ objects: [{ id: 'headline', text: 'Campaign-wide copy' }] }, 9);
    expect(await store.get(editorDraftKey(4, 404))).toBeUndefined();
    await controller.stage({ objects: [{ id: 'headline', text: 'Next local edit' }] });
    await controller.flush();
    expect(remote).toHaveBeenLastCalledWith(404, { objects: [{ id: 'headline', text: 'Next local edit' }] }, 9);
    await controller.dispose();
  });

  it('coalesces simultaneous retries into one request', async () => {
    const store = new MemoryDraftStore();
    let release!: (value: { content_revision: number }) => void;
    const remote = vi.fn(() => new Promise<{ content_revision: number }>(resolve => { release = resolve; }));
    const controller = new EditorAutosaveController({ userId: 1, projectId: 29, store, isOnline: () => true, saveRemote: remote });
    controller.stage({ objects: [{ id: 'one' }] });
    const first = controller.flush();
    const second = controller.flush();
    await tick();
    expect(remote).toHaveBeenCalledTimes(1);
    release({ content_revision: 1 });
    await Promise.all([first, second]);
    expect(await store.get(editorDraftKey(1, 29))).toBeUndefined();
    await controller.dispose();
  });

  it('rejects a recovery draft scoped to a different account or project', async () => {
    const store = new MemoryDraftStore();
    const controller = new EditorAutosaveController({ userId: 5, projectId: 77, store, isOnline: () => false, saveRemote: vi.fn() });
    await expect(controller.adoptDraft({
      userId: 6, projectId: 77, updatedAt: Date.now(), designData: { objects: [] },
    })).rejects.toThrow(/scope/);
    expect(store.values.size).toBe(0);
    await controller.dispose();
  });
});
