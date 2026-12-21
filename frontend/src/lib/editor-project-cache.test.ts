import { describe, expect, it } from 'vitest';
import type { Project } from '@/lib/design-api';
import { editorDraftKey, type EditorDraft, type EditorDraftStore } from './editor-autosave';
import {
  cacheEditorProject,
  editorProjectCacheKey,
  getCachedEditorProject,
  loadEditorProjectWithRecovery,
  type EditorProjectCache,
  type EditorProjectCacheStore,
} from './editor-project-cache';

class MemoryProjectCache implements EditorProjectCacheStore {
  values = new Map<string, EditorProjectCache>();
  async get(key: string) { return this.values.get(key); }
  async set(key: string, value: EditorProjectCache) { this.values.set(key, structuredClone(value)); }
  async delete(key: string) { this.values.delete(key); }
}

class MemoryDrafts implements EditorDraftStore {
  values = new Map<string, EditorDraft>();
  async get(key: string) { return this.values.get(key); }
  async set(key: string, value: EditorDraft) { this.values.set(key, structuredClone(value)); }
  async delete(key: string) { this.values.delete(key); }
}

const project = (id = 14): Project => ({
  id, name: 'Offline poster', description: '', project_type: 'graphic', canvas_width: 800, canvas_height: 600,
  canvas_background: '#fff', design_data: { objects: [{ id: 'server-title', text: 'Saved title' }] }, content_revision: 3,
  ai_prompt: '', color_palette: [], suggested_fonts: [], created_at: '', updated_at: '', is_public: false,
  user_name: '', collaborator_names: [], components: [],
});

describe('offline editor project recovery', () => {
  it('reopens the account-scoped cached project and latest local draft after a refresh with no network', async () => {
    const projects = new MemoryProjectCache();
    const drafts = new MemoryDrafts();
    await cacheEditorProject(9, project(), projects);
    drafts.values.set(editorDraftKey(9, 14), {
      userId: 9, projectId: 14, baseRevision: 3, updatedAt: Date.now(),
      designData: { objects: [{ id: 'title', text: 'Edited before refresh' }] },
    });

    const recovered = await loadEditorProjectWithRecovery({
      userId: 9, projectId: 14, isOnline: false,
      fetchProject: async () => { throw Object.assign(new Error('offline'), { code: 'ERR_NETWORK', isAxiosError: true }); },
      projectStore: projects, draftStore: drafts,
    });

    expect(recovered.offlineRecovery).toBe(true);
    expect(recovered.project.name).toBe('Offline poster');
    expect(recovered.project.design_data).toEqual({ objects: [{ id: 'server-title', text: 'Saved title' }] });
    expect(recovered.draft?.designData).toEqual({ objects: [{ id: 'title', text: 'Edited before refresh' }] });
  });

  it('never uses cached private data for revoked or unauthorized project access', async () => {
    const projects = new MemoryProjectCache();
    await cacheEditorProject(9, project(), projects);
    await expect(loadEditorProjectWithRecovery({
      userId: 9, projectId: 14, isOnline: true,
      fetchProject: async () => { throw Object.assign(new Error('forbidden'), { response: { status: 403 } }); },
      projectStore: projects, draftStore: new MemoryDrafts(),
    })).rejects.toMatchObject({ response: { status: 403 } });
  });

  it('rejects corrupted cache records and keeps cache isolated across accounts', async () => {
    const projects = new MemoryProjectCache();
    await cacheEditorProject(9, project(), projects);
    await expect(getCachedEditorProject(10, 14, projects)).resolves.toBeUndefined();
    projects.values.set(editorProjectCacheKey(9, 14), { userId: 10, projectId: 14, cachedAt: Date.now(), project: project() });
    await expect(getCachedEditorProject(9, 14, projects)).rejects.toThrow(/corrupt|another account/i);
    expect(projects.values.has(editorProjectCacheKey(9, 14))).toBe(false);
  });
});
