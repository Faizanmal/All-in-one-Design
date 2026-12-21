import { del, get, set } from 'idb-keyval';

export interface EditorDraft {
  userId: number;
  projectId: number;
  baseRevision?: number;
  updatedAt: number;
  designData: Record<string, unknown>;
}

export interface EditorDraftStore {
  get(key: string): Promise<EditorDraft | undefined>;
  set(key: string, value: EditorDraft): Promise<void>;
  delete(key: string): Promise<void>;
}

export const editorDraftStore: EditorDraftStore = {
  get: key => typeof indexedDB === 'undefined' ? Promise.resolve(undefined) : get<EditorDraft>(key),
  set: (key, value) => typeof indexedDB === 'undefined'
    ? Promise.reject(new Error('Local draft storage is unavailable in this browser context'))
    : set(key, value),
  delete: key => typeof indexedDB === 'undefined' ? Promise.resolve() : del(key),
};

export const editorDraftKey = (userId: number, projectId: number): string =>
  `editor-draft:${userId}:${projectId}`;

const MAX_DRAFT_BYTES = 20 * 1024 * 1024;
const isJsonValue = (value: unknown, path: string, ancestors: Set<object>, depth: number, count: { value: number }): boolean => {
  count.value += 1;
  if (depth > 64 || count.value > 100_000) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object') return false;
  if (ancestors.has(value)) return false;
  ancestors.add(value);
  let valid = true;
  if (Array.isArray(value)) {
    valid = value.every((item, index) => isJsonValue(item, `${path}[${index}]`, ancestors, depth + 1, count));
  } else {
    const object = value as Record<string, unknown>;
    valid = Object.getPrototypeOf(object) === Object.prototype || Object.getPrototypeOf(object) === null;
    if (valid) {
      for (const [key, child] of Object.entries(object)) {
        const assetField = ['src', 'url', 'uri', 'href', 'asset_url', 'asset_data'].includes(key.toLowerCase());
        if (assetField && typeof child === 'string') {
          if ((child.startsWith('data:') && child.length > 7 * 1024 * 1024) ||
            (!child.startsWith('data:') && child.length > 4096)) {
            valid = false;
            break;
          }
        }
        if (!isJsonValue(child, `${path}.${key}`, ancestors, depth + 1, count)) {
          valid = false;
          break;
        }
      }
    }
  }
  ancestors.delete(value);
  return valid;
};

const isValidEditorDraft = (draft: unknown, userId: number, projectId: number): draft is EditorDraft => {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return false;
  const candidate = draft as Partial<EditorDraft>;
  if (candidate.userId !== userId || candidate.projectId !== projectId || !Number.isFinite(candidate.updatedAt)) return false;
  if (candidate.baseRevision !== undefined && (!Number.isInteger(candidate.baseRevision) || candidate.baseRevision < 0)) return false;
  if (!candidate.designData || typeof candidate.designData !== 'object' || Array.isArray(candidate.designData)) return false;
  try {
    const encoded = JSON.stringify(candidate.designData);
    return Boolean(encoded && encoded.length * 3 <= MAX_DRAFT_BYTES &&
      isJsonValue(candidate.designData, 'design_data', new Set(), 0, { value: 0 }));
  } catch {
    return false;
  }
};

export const getEditorDraft = async (
  userId: number,
  projectId: number,
  store: EditorDraftStore = editorDraftStore,
): Promise<EditorDraft | undefined> => {
  const key = editorDraftKey(userId, projectId);
  const draft = await store.get(key);
  if (draft === undefined) return undefined;
  if (!isValidEditorDraft(draft, userId, projectId)) {
    await store.delete(key);
    throw new Error('Local recovery data was corrupted or exceeded its limits and was not opened.');
  }
  return draft;
};

export type AutosaveStatus = 'idle' | 'pending' | 'saving' | 'saved' | 'offline' | 'error' | 'conflict' | 'blocked';

export interface AutosaveResult { content_revision?: number; }

export interface AutosaveControllerOptions {
  userId: number;
  projectId: number;
  baseRevision?: number;
  delayMs?: number;
  store?: EditorDraftStore;
  isOnline?: () => boolean;
  saveRemote: (projectId: number, data: Record<string, unknown>, baseRevision?: number) => Promise<AutosaveResult>;
  onStatus?: (status: AutosaveStatus, traceId?: string) => void;
  onSaved?: (revision: number | undefined, data: Record<string, unknown>) => void;
}

const clone = <T>(value: T): T => structuredClone(value);

/** Durable, user/project-scoped draft queue with serialized writes and optimistic saves. */
export class EditorAutosaveController {
  private readonly store: EditorDraftStore;
  private readonly isOnline: () => boolean;
  private readonly delayMs: number;
  private latest: Record<string, unknown> | null = null;
  private revision?: number;
  private sequence = 0;
  private syncedSequence = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writeChain: Promise<void> = Promise.resolve();
  private flushPromise: Promise<void> | null = null;
  private disposed = false;
  private status: AutosaveStatus = 'idle';
  private authorizationBlocked = false;
  readonly key: string;

  constructor(private readonly options: AutosaveControllerOptions) {
    this.store = options.store || editorDraftStore;
    this.isOnline = options.isOnline || (() => typeof navigator === 'undefined' || navigator.onLine);
    this.delayMs = options.delayMs ?? 1000;
    this.revision = options.baseRevision;
    this.key = editorDraftKey(options.userId, options.projectId);
  }

  get currentStatus(): AutosaveStatus { return this.status; }

  stage(data: Record<string, unknown>): void {
    if (this.disposed) return;
    this.latest = clone(data);
    this.sequence += 1;
    const draft = this.makeDraft(this.latest);
    this.writeChain = this.writeChain.catch(() => undefined).then(() => this.store.set(this.key, draft));
    this.setStatus('pending');
    // Throttle to a fixed flush deadline so continuous dragging still syncs.
    if (!this.timer) this.timer = setTimeout(() => { void this.flush(); }, this.delayMs);
    // Local recovery is written independently of network availability.
    void this.writeChain.catch(() => this.setStatus('error'));
  }

  async adoptDraft(draft: EditorDraft): Promise<void> {
    if (!isValidEditorDraft(draft, this.options.userId, this.options.projectId)) {
      throw new Error('Draft scope does not match the active account and project');
    }
    this.revision = draft.baseRevision;
    this.stage(draft.designData);
  }

  async discardAndReset(data: Record<string, unknown>, revision?: number): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.sequence += 1;
    this.syncedSequence = this.sequence;
    this.latest = clone(data);
    this.revision = revision;
    this.authorizationBlocked = false;
    await this.writeChain;
    await this.store.delete(this.key);
    this.setStatus('saved');
  }

  /** Adopt an authorized server-side document replacement and its new revision. */
  async adoptRemoteReplacement(data: Record<string, unknown>, revision: number): Promise<void> {
    if (this.disposed || !Number.isInteger(revision) || revision < 0) throw new Error('A live autosave controller and valid server revision are required.');
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.flushPromise;
    this.sequence += 1;
    this.syncedSequence = this.sequence;
    this.latest = clone(data);
    this.revision = revision;
    this.authorizationBlocked = false;
    await this.writeChain.catch(() => undefined);
    await this.store.delete(this.key);
    this.setStatus('saved');
  }

  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.flushPromise) return this.flushPromise;
    if (!this.latest || this.disposed || this.authorizationBlocked || this.syncedSequence === this.sequence) return;
    const sequence = this.sequence;
    this.flushPromise = this.flushLatest().then(shouldContinue => {
      this.flushPromise = null;
      if (shouldContinue && !this.disposed && this.latest && this.sequence !== sequence) void this.flush();
    });
    return this.flushPromise;
  }

  /** Retry a permission-blocked draft only after the user has restored access. */
  async retry(): Promise<void> {
    this.authorizationBlocked = false;
    await this.flush();
  }

  async dispose(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.disposed = true;
    await this.writeChain.catch(() => undefined);
  }

  private async flushLatest(): Promise<boolean> {
    let localDraftWritten = true;
    await this.writeChain.catch(() => {
      localDraftWritten = false;
      this.setStatus('error');
    });
    const savedSequence = this.sequence;
    const snapshot = clone(this.latest!);
    if (!this.isOnline()) {
      this.setStatus(localDraftWritten ? 'offline' : 'error');
      return false;
    }
    this.setStatus('saving');
    try {
      const result = await this.options.saveRemote(this.options.projectId, snapshot, this.revision);
      if (result.content_revision !== undefined) this.revision = result.content_revision;
      this.syncedSequence = savedSequence;
      this.options.onSaved?.(this.revision, snapshot);
      if (savedSequence === this.sequence) {
        await this.store.delete(this.key);
        this.setStatus('saved');
      } else {
        // The server accepted an older in-flight snapshot. Rebase the still-local
        // latest draft on its new revision before the queued follow-up save.
        const latestDraft = this.makeDraft(this.latest!);
        this.writeChain = this.writeChain.catch(() => undefined).then(() => this.store.set(this.key, latestDraft));
        await this.writeChain;
        this.setStatus('pending');
      }
      return true;
    } catch (error) {
      const shaped = error as { status?: number; response?: { status?: number; data?: { trace_id?: string } }; trace_id?: string };
      const statusCode = shaped.response?.status ?? shaped.status;
      if (statusCode === 401 || statusCode === 403) this.authorizationBlocked = true;
      this.setStatus(statusCode === 401 || statusCode === 403 ? 'blocked' : statusCode === 409 ? 'conflict' : this.isOnline() ? 'error' : 'offline',
        shaped.response?.data?.trace_id ?? shaped.trace_id);
      return false;
    }
  }

  private makeDraft(data: Record<string, unknown>): EditorDraft {
    return {
      userId: this.options.userId,
      projectId: this.options.projectId,
      baseRevision: this.revision,
      updatedAt: Date.now(),
      designData: clone(data),
    };
  }

  private setStatus(status: AutosaveStatus, traceId?: string): void {
    this.status = status;
    this.options.onStatus?.(status, traceId);
  }
}
