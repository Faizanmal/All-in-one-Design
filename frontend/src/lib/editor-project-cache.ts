import { del, get, set } from 'idb-keyval';
import type { Project } from '@/lib/design-api';
import { editorDraftStore, getEditorDraft, type EditorDraft, type EditorDraftStore } from '@/lib/editor-autosave';

export interface EditorProjectCache {
  userId: number;
  projectId: number;
  cachedAt: number;
  project: Project;
}

export interface EditorProjectCacheStore {
  get(key: string): Promise<EditorProjectCache | undefined>;
  set(key: string, value: EditorProjectCache): Promise<void>;
  delete(key: string): Promise<void>;
}

export const editorProjectCacheKey = (userId: number, projectId: number) =>
  `editor-project-cache:${userId}:${projectId}`;

export const editorProjectCacheStore: EditorProjectCacheStore = {
  get: key => typeof indexedDB === 'undefined' ? Promise.resolve(undefined) : get<EditorProjectCache>(key),
  set: (key, value) => typeof indexedDB === 'undefined'
    ? Promise.reject(new Error('Project recovery storage is unavailable in this browser context'))
    : set(key, value),
  delete: key => typeof indexedDB === 'undefined' ? Promise.resolve() : del(key),
};

const isValidCache = (value: unknown, userId: number, projectId: number): value is EditorProjectCache => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const cache = value as Partial<EditorProjectCache>;
  if (cache.userId !== userId || cache.projectId !== projectId || !Number.isFinite(cache.cachedAt)) return false;
  const project = cache.project as Project | undefined;
  if (!project || typeof project !== 'object' || Number(project.id) !== projectId || typeof project.name !== 'string') return false;
  try {
    const serialized = JSON.stringify(project);
    return Boolean(serialized && serialized.length * 3 <= 20 * 1024 * 1024);
  } catch {
    return false;
  }
};

export async function cacheEditorProject(
  userId: number,
  project: Project,
  store: EditorProjectCacheStore = editorProjectCacheStore,
): Promise<void> {
  if (!Number.isInteger(userId) || userId < 1 || !Number.isInteger(Number(project.id))) return;
  const cache: EditorProjectCache = {
    userId,
    projectId: Number(project.id),
    cachedAt: Date.now(),
    project: structuredClone(project),
  };
  if (!isValidCache(cache, userId, Number(project.id))) {
    throw new Error('This project is too large or invalid for offline recovery.');
  }
  await store.set(editorProjectCacheKey(userId, Number(project.id)), cache);
}

export async function getCachedEditorProject(
  userId: number,
  projectId: number,
  store: EditorProjectCacheStore = editorProjectCacheStore,
): Promise<Project | undefined> {
  const key = editorProjectCacheKey(userId, projectId);
  const cached = await store.get(key);
  if (cached === undefined) return undefined;
  if (!isValidCache(cached, userId, projectId)) {
    await store.delete(key);
    throw new Error('Cached project recovery data was corrupt or belonged to another account.');
  }
  return structuredClone(cached.project);
}

export function canRecoverEditorProjectOffline(error: unknown, isOnline: boolean): boolean {
  if (!isOnline) return true;
  if (!error || typeof error !== 'object') return false;
  const failure = error as { response?: { status?: number }; code?: string; isAxiosError?: boolean };
  if (failure.response?.status === 401 || failure.response?.status === 403) return false;
  return failure.isAxiosError === true && (
    failure.response === undefined || ['ERR_NETWORK', 'ECONNABORTED', 'ETIMEDOUT'].includes(failure.code ?? '')
  );
}

export interface EditorProjectLoadResult {
  project: Project;
  draft?: EditorDraft;
  offlineRecovery: boolean;
  recoveryError?: Error;
}

export async function loadEditorProjectWithRecovery(options: {
  userId: number;
  projectId: number;
  isOnline: boolean;
  fetchProject: () => Promise<Project>;
  projectStore?: EditorProjectCacheStore;
  draftStore?: EditorDraftStore;
}): Promise<EditorProjectLoadResult> {
  const draftStore = options.draftStore ?? editorDraftStore;
  const projectStore = options.projectStore ?? editorProjectCacheStore;
  const [remoteResult, draftResult] = await Promise.allSettled([
    options.fetchProject(),
    getEditorDraft(options.userId, options.projectId, draftStore),
  ]);

  if (remoteResult.status === 'fulfilled') {
    try { await cacheEditorProject(options.userId, remoteResult.value, projectStore); } catch { /* Remote data remains usable if local cache quota is exhausted. */ }
    return {
      project: remoteResult.value,
      draft: draftResult.status === 'fulfilled' ? draftResult.value : undefined,
      offlineRecovery: false,
      recoveryError: draftResult.status === 'rejected' ? (draftResult.reason instanceof Error ? draftResult.reason : new Error('Local recovery draft is unavailable.')) : undefined,
    };
  }

  if (!canRecoverEditorProjectOffline(remoteResult.reason, options.isOnline)) throw remoteResult.reason;
  if (draftResult.status === 'rejected') throw draftResult.reason;
  const cachedProject = await getCachedEditorProject(options.userId, options.projectId, projectStore);
  if (!cachedProject) throw remoteResult.reason;
  return { project: cachedProject, draft: draftResult.value, offlineRecovery: true };
}
