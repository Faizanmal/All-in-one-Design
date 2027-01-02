"use client";

import React, { Suspense, useState, useCallback, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { CanvasEditor } from '@/components/canvas/CanvasEditor';
import { CanvasToolbar } from '@/components/canvas/CanvasToolbar';
import { AdvancedAIGenerateDialog } from '@/components/canvas/AdvancedAIGenerateDialog';
import { DesignCritiquePanel } from '@/components/canvas/DesignCritiquePanel';
import { SemanticEditPanel } from '@/components/canvas/SemanticEditPanel';
import { StyleTransferPanel } from '@/components/canvas/StyleTransferPanel';
import { PropertiesPanel } from '@/components/canvas/PropertiesPanel';
import { LayersPanel } from '@/components/canvas/LayersPanel';
import { CollaborationBar, CollaborationCursorsOverlay } from '@/components/collaboration/CollaborationBar';
import { CommentsPanel } from '@/components/collaboration/CommentsPanel';
import { ShareProjectDialog } from '@/components/collaboration/ShareProjectDialog';
import { VersionHistory } from '@/components/version/VersionHistory';
import { ExportModal } from '@/components/export/ExportModal';
import { MagicResize } from '@/components/export/MagicResize';
import { useCollaborativeCanvas, type CanvasUpdate } from '@/hooks/useCollaborativeCanvas';
import { useToast } from '@/hooks/use-toast';
import { projectsAPI, type Project } from '@/lib/design-api';
import { getErrorTraceId } from '@/lib/api-error';
import { EditorAutosaveController, editorDraftStore, editorDraftKey, type AutosaveStatus, type EditorDraft } from '@/lib/editor-autosave';
import { loadEditorProjectWithRecovery } from '@/lib/editor-project-cache';
import { createStarterDesign, STARTER_DESIGN_ID } from '@/lib/starter-design';
import { Loader2, ZoomIn, ZoomOut, Maximize, Keyboard, Download, History } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { Canvas as FabricCanvas, FabricObject } from 'fabric';
import type { CritiqueOperation } from '@/lib/design-critique';
import type { DesignStyleId, StyleTransferResult } from '@/lib/style-transfer';
import type { SemanticEditPlan } from '@/lib/semantic-edit-agent';
import { auditAIComponents, compileBrandPolicy, type BrandViolation } from '@/lib/brand-policy';
import { BrandViolationPanel } from '@/components/brand-kit/BrandViolationPanel';
import { CodeExport } from '@/components/developer/CodeExport';

declare global {
  interface Window {
    canvasEditor?: {
      canvas?: FabricCanvas;
      addText?: (text?: string, position?: { x: number; y: number }) => void;
      addRectangle?: (position?: { x: number; y: number }) => void;
      addCircle?: (position?: { x: number; y: number }) => void;
      addTriangle?: () => void;
      addLine?: () => void;
      addImage?: (url?: string, position?: { x: number; y: number }) => void;
      deleteSelected?: () => void;
      cloneSelected?: () => void;
      bringToFront?: () => void;
      sendToBack?: () => void;
      groupSelected?: () => void;
      ungroupSelected?: () => void;
      zoomIn?: () => void;
      zoomOut?: () => void;
      zoomToFit?: () => void;
      undo?: () => void;
      redo?: () => void;
      exportAsPNG?: (opts?: { multiplier?: number; quality?: number; includeBackground?: boolean; fileName?: string }) => void;
      exportAsSVG?: () => void;
      exportAsJPG?: (opts?: { multiplier?: number; quality?: number; includeBackground?: boolean; fileName?: string }) => void;
      exportAsPDF?: (projectId: number) => void;
      exportAsFigmaJSON?: () => void;
      handleSave?: () => void;
      renderAIDesign?: (result: Record<string, unknown>) => boolean;
      getCanvasData?: () => Record<string, unknown> | null;
      loadCanvasData?: (data: Record<string, unknown>) => Promise<unknown>;
      applyObjectProperty?: (property: string, value: unknown) => void;
      getSelectedObjects?: () => FabricObject[];
      applyCritiqueFix?: (elementId: string, operations: CritiqueOperation[]) => { ok: boolean; reason?: string };
      applySemanticEdit?: (plan: SemanticEditPlan) => { ok: boolean; reason?: string };
      applyDesignStyle?: (styleId: DesignStyleId) => { ok: boolean; reason?: string; receipt?: StyleTransferResult };
    };
  }
}

// Client-only component: contains all the editor logic which relies on
// browser APIs and next/navigation hooks.
const EditorPageClient = () => {
  "use client";

  // The editor depends on browser-only canvas and persisted auth state. Render a
  // stable shell during SSR and the first hydration pass before mounting it.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const searchParams = useSearchParams();
  const projectParam = searchParams.get('project') || searchParams.get('projectId');
  const starterParam = searchParams.get('starter');
  const starterMode = !projectParam && starterParam === STARTER_DESIGN_ID;
  const invalidStarter = Boolean(!projectParam && starterParam && !starterMode);
  const projectId = projectParam ? parseInt(projectParam, 10) : null;
  const { user } = useAuth();
  const [project, setProject] = useState<Project | null>(null);
  const [projectLoadError, setProjectLoadError] = useState('');
  const [projectLoadTraceId, setProjectLoadTraceId] = useState<string>();
  const [projectLoadAttempt, setProjectLoadAttempt] = useState(0);
  const [offlineRecovery, setOfflineRecovery] = useState(false);
  const [editorInitialData, setEditorInitialData] = useState<Record<string, unknown> | undefined>();
  const [pendingDraft, setPendingDraft] = useState<EditorDraft | null>(null);
  const [autosaveStatus, setAutosaveStatus] = useState<AutosaveStatus>('idle');
  const [autosaveTraceId, setAutosaveTraceId] = useState<string | undefined>();
  const [missingFonts, setMissingFonts] = useState<string[]>([]);
  const compatibilityReadOnly = project?.design_compat?.editable === false;
  const [hasSelection, setHasSelection] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [selectedElements, setSelectedElements] = useState<FabricObject[]>([]);
  const [fabricCanvas, setFabricCanvas] = useState<FabricCanvas | null>(null);
  const [loading, setLoading] = useState(!!projectId);
  const isProjectLoading = loading || Boolean(projectId && project?.id !== projectId);
  const [saving, setSaving] = useState(false);
  const [lastSaved, setLastSaved] = useState<Date | null>(null);
  const [showExportModal, setShowExportModal] = useState(false);
  const [showResizeDialog, setShowResizeDialog] = useState(false);
  const [showCodeExport, setShowCodeExport] = useState(false);
  const [showVersionHistory, setShowVersionHistory] = useState(false);
  const [showAIDialog, setShowAIDialog] = useState(false);
  const [brandViolations, setBrandViolations] = useState<BrandViolation[]>([]);
  const [starterFunnel, setStarterFunnel] = useState({ edited: false, saved: false, exported: false });
  const [rightPanel, setRightPanel] = useState<'properties' | 'layers' | 'comments'>('properties');
  const autosaveControllerRef = useRef<EditorAutosaveController | null>(null);
  const projectRef = useRef<Project | null>(project);
  projectRef.current = project;
  const pendingDraftRef = useRef<EditorDraft | null>(pendingDraft);
  pendingDraftRef.current = pendingDraft;
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const canvasAreaRef = useRef<HTMLDivElement | null>(null);
  const { toast } = useToast();

  useEffect(() => {
    if (!starterMode) return;
    const onEdit = () => setStarterFunnel((current) => ({ ...current, edited: true }));
    const onExport = () => setStarterFunnel((current) => ({ ...current, exported: true }));
    window.addEventListener('canvas-local-change', onEdit);
    window.addEventListener('canvas-exported', onExport);
    return () => {
      window.removeEventListener('canvas-local-change', onEdit);
      window.removeEventListener('canvas-exported', onExport);
    };
  }, [starterMode]);

  // Keep toolbar + properties panel in sync with Fabric selection
  useEffect(() => {
    const onSelection = (event: Event) => {
      const detail = (event as CustomEvent<{ objects?: FabricObject[]; hasSelection?: boolean }>).detail;
      const objects = detail?.objects || [];
      setSelectedElements(objects);
      setHasSelection(Boolean(detail?.hasSelection ?? objects.length > 0));
    };
    const onExportFallback = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string }>).detail;
      toast({
        title: 'Export fallback',
        description: detail?.message || 'PDF failed; exported PNG instead.',
        variant: 'destructive',
      });
    };
    const onCommandError = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string }>).detail;
      toast({
        title: 'Canvas command failed',
        description: detail?.message || 'The current document state was preserved. Retry the action.',
        variant: 'destructive',
      });
    };
    const onHistoryChange = (event: Event) => {
      const detail = (event as CustomEvent<{ canUndo?: boolean; canRedo?: boolean }>).detail;
      setCanUndo(Boolean(detail?.canUndo));
      setCanRedo(Boolean(detail?.canRedo));
    };
    const onFontWarning = (event: Event) => {
      const detail = (event as CustomEvent<{ missingFonts?: string[] }>).detail;
      setMissingFonts(detail?.missingFonts || []);
    };
    window.addEventListener('canvas-selection-change', onSelection);
    window.addEventListener('canvas-export-fallback', onExportFallback);
    window.addEventListener('canvas-command-error', onCommandError);
    window.addEventListener('canvas-history-change', onHistoryChange);
    window.addEventListener('canvas-font-warning', onFontWarning);
    return () => {
      window.removeEventListener('canvas-selection-change', onSelection);
      window.removeEventListener('canvas-export-fallback', onExportFallback);
      window.removeEventListener('canvas-command-error', onCommandError);
      window.removeEventListener('canvas-history-change', onHistoryChange);
      window.removeEventListener('canvas-font-warning', onFontWarning);
    };
  }, [toast]);

  const handlePropertyChange = useCallback((property: string, value: unknown) => {
    if (property === 'group') {
      window.canvasEditor?.groupSelected?.();
      return;
    }
    window.canvasEditor?.applyObjectProperty?.(property, value);
  }, []);

  const handleCanvasReady = useCallback((canvas: FabricCanvas) => {
    setFabricCanvas(canvas);
  }, []);

  const {
    isConnected,
    activeUsers,
    sendCursorPosition,
    syncDesign,
    markApplyingRemote,
    recordAppliedSync,
  } = useCollaborativeCanvas(projectId);

  const broadcastDesign = useCallback(() => {
    if (projectId && (loading || !project || project.id !== projectId || project.design_compat?.editable === false)) return;
    const canvasData = window.canvasEditor?.getCanvasData?.();
    if (canvasData) {
      syncDesign(canvasData);
    }
  }, [loading, project, projectId, syncDesign]);

  // Load project data
  React.useEffect(() => {
    let active = true;
    if (projectId) {
      setLoading(true);
      setProjectLoadError('');
      setProjectLoadTraceId(undefined);
      setOfflineRecovery(false);
      setProject(null);
      setEditorInitialData(undefined);
      setPendingDraft(null);
      setAutosaveStatus('idle');
      setAutosaveTraceId(undefined);
      setCanUndo(false);
      setCanRedo(false);
      const loadProject = user?.id
        ? loadEditorProjectWithRecovery({
          userId: user.id,
          projectId,
          isOnline: navigator.onLine,
          fetchProject: () => projectsAPI.get(projectId),
        })
        : projectsAPI.get(projectId).then(data => ({ project: data, draft: undefined, offlineRecovery: false, recoveryError: undefined }));
      loadProject
        .then(({ project: data, draft, offlineRecovery: recoveredOffline, recoveryError }) => {
          if (!active) return;
          if (recoveryError) toast({ title: 'Local recovery draft unavailable', description: recoveryError.message, variant: 'destructive' });
          setProject(data);
          setOfflineRecovery(recoveredOffline);
          setPendingDraft(data.design_compat?.editable === false ? null : draft ?? null);
          setEditorInitialData(data.design_compat?.editable === false
            ? undefined
            : draft?.designData ?? data.design_data ?? undefined);
          setLoading(false);
        })
        .catch((err) => {
          if (!active) return;
          setLoading(false);
          setProjectLoadError(err instanceof Error ? err.message : 'Project could not be loaded. Retry or return to your projects.');
          setProjectLoadTraceId(getErrorTraceId(err));
          toast({
            title: 'Error loading project',
            description: err.message || 'Failed to load project. Please check your connection and try again.',
            variant: 'destructive',
          });
        });
    } else {
      setProject(null);
      setEditorInitialData(starterMode ? createStarterDesign() : undefined);
      setPendingDraft(null);
      setLoading(false);
    }
    return () => { active = false; };
  }, [projectId, projectLoadAttempt, starterMode, toast, user?.id]);

  // One persistence queue per account/project. The IndexedDB draft is staged before network I/O.
  useEffect(() => {
    const activeProject = projectRef.current;
    const recoveredDraft = pendingDraftRef.current;
    if (!user?.id || !projectId || !activeProject || activeProject.id !== projectId || loading || compatibilityReadOnly) return;
    const controller = new EditorAutosaveController({
      userId: user.id,
      projectId,
      baseRevision: recoveredDraft?.baseRevision ?? activeProject.content_revision,
      saveRemote: async (id, designData, revision) => {
        const saved = await projectsAPI.saveDesign(id, designData, { base_revision: revision });
        return { content_revision: saved.content_revision };
      },
      onStatus: (status, traceId) => {
        if (!active) return;
        setAutosaveStatus(status);
        setAutosaveTraceId(traceId);
        if (status === 'saved') {
          setOfflineRecovery(false);
          setLastSaved(new Date());
          setPendingDraft(null);
        }
      },
      onSaved: (revision, designData) => setProject(current => current?.id === projectId
        ? { ...current, content_revision: revision, design_data: designData }
        : current),
    });
    let active = true;
    autosaveControllerRef.current = controller;
    if (recoveredDraft) void controller.adoptDraft(recoveredDraft);

    const onCanvasChange = (event: Event) => {
      const detail = (event as CustomEvent<{ design_data?: Record<string, unknown> }>).detail;
      const snapshot = detail?.design_data || window.canvasEditor?.getCanvasData?.();
      if (snapshot) controller.stage(snapshot);
    };
    const onOnline = () => { void controller.flush(); };
    const onOffline = () => { void controller.flush(); };
    window.addEventListener('canvas-local-change', onCanvasChange);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      active = false;
      window.removeEventListener('canvas-local-change', onCanvasChange);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      if (autosaveControllerRef.current === controller) autosaveControllerRef.current = null;
      void controller.dispose();
    };
  }, [compatibilityReadOnly, loading, projectId, user?.id]);

  // Apply remote design snapshots from collaborators
  useEffect(() => {
    const onCanvasUpdate = (event: Event) => {
      const detail = (event as CustomEvent<CanvasUpdate>).detail;
      if (loading || !project || project.id !== projectId || project.design_compat?.editable === false || detail?.type !== 'design_synced' || !detail.design_data) return;

      markApplyingRemote(true);
      recordAppliedSync(detail.timestamp);
      Promise.resolve(window.canvasEditor?.loadCanvasData?.(detail.design_data))
        .catch(() => undefined)
        .finally(() => {
          // Small delay so our own object:modified handlers don't echo the sync
          setTimeout(() => markApplyingRemote(false), 250);
        });
    };

    window.addEventListener('canvas-update', onCanvasUpdate);
    return () => window.removeEventListener('canvas-update', onCanvasUpdate);
  }, [loading, markApplyingRemote, project, recordAppliedSync]);

  // Debounced design sync after local edits
  useEffect(() => {
    const scheduleSync = () => {
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
      syncTimerRef.current = setTimeout(() => {
        broadcastDesign();
      }, 800);
    };

    const onObjectChanged = () => scheduleSync();
    // Fabric events bubble via window.canvasEditor lifecycle; listen on document for custom hooks
    window.addEventListener('canvas-local-change', onObjectChanged);
    return () => {
      window.removeEventListener('canvas-local-change', onObjectChanged);
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    };
  }, [broadcastDesign]);

  // Cursor presence over the canvas area
  useEffect(() => {
    const area = canvasAreaRef.current;
    if (!area || !projectId) return;

    const onMove = (e: MouseEvent) => {
      const rect = area.getBoundingClientRect();
      sendCursorPosition(e.clientX - rect.left, e.clientY - rect.top);
    };

    area.addEventListener('mousemove', onMove);
    return () => area.removeEventListener('mousemove', onMove);
  }, [projectId, sendCursorPosition]);
  // handleSave moved above keyboard effect to avoid "used before declaration" errors
  const prepareSharedCampaignCopyUpdate = useCallback(async () => {
    if (!navigator.onLine) throw new Error('Reconnect before synchronizing copy across campaign variants.');
    const controller = autosaveControllerRef.current;
    if (!controller) return;
    await controller.flush();
    if (!['idle', 'saved'].includes(controller.currentStatus)) {
      throw new Error('Resolve the current project sync status before changing campaign copy. Your local draft remains available.');
    }
  }, []);

  const handleSharedCampaignCopyUpdated = useCallback(async (updates: Array<{ id: number; content_revision: number; design_data: Record<string, unknown> }>) => {
    const source = updates.find(update => update.id === projectId);
    if (!projectId || !source) return;
    await autosaveControllerRef.current?.adoptRemoteReplacement(source.design_data, source.content_revision);
    setProject(current => current?.id === projectId
      ? { ...current, content_revision: source.content_revision, design_data: source.design_data }
      : current);
    setEditorInitialData(source.design_data);
    setPendingDraft(null);
    setLastSaved(new Date());
    syncDesign(source.design_data);
  }, [projectId, syncDesign]);

  const handleSave = useCallback(async () => {
    if (project?.design_compat?.editable === false) return;
    if (projectId && (loading || !project || project.id !== projectId)) {
      toast({ title: 'Project unavailable', description: 'Wait for the project to finish loading, then try again.', variant: 'destructive' });
      return;
    }
    setSaving(true);
    try {
      const canvasData = window.canvasEditor?.getCanvasData?.();

      if (!projectId) {
        if (!canvasData) {
          toast({ title: 'Canvas is still loading', description: 'Wait for the starter to finish loading, then retry Save.', variant: 'destructive' });
          return;
        }
        if (starterMode) {
          const blob = new Blob([JSON.stringify(canvasData, null, 2)], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = 'editable-starter-design.json';
          link.click();
          URL.revokeObjectURL(url);
          setStarterFunnel((current) => ({ ...current, saved: true }));
          toast({ title: 'Editable copy downloaded', description: 'Your text and shapes are preserved in the JSON file.' });
          return;
        }
        toast({
          title: 'No project',
          description: 'Create or open a project first to save your work.',
          variant: 'destructive',
        });
        setSaving(false);
        return;
      }

      if (!canvasData) {
        toast({
          title: 'Nothing to save',
          description: 'Canvas is not ready yet. Wait a moment and try again.',
          variant: 'destructive',
        });
        setSaving(false);
        return;
      }

      const controller = autosaveControllerRef.current;
      if (controller) {
        controller.stage(canvasData);
        await controller.flush();
        if (controller.currentStatus !== 'saved') {
          const message = controller.currentStatus === 'offline'
            ? 'Changes are saved on this device and will sync when you reconnect.'
            : controller.currentStatus === 'conflict'
              ? 'The server has newer edits. Your local draft is preserved; reload or merge before saving.'
              : 'Changes are preserved on this device. Use Retry sync when the connection recovers.';
          toast({ title: 'Sync pending', description: message, variant: 'destructive' });
          return;
        }
      } else {
        const saved = await projectsAPI.saveDesign(projectId, canvasData, { base_revision: project?.content_revision });
        setProject(current => current ? { ...current, content_revision: saved.content_revision } : current);
      }
      syncDesign(canvasData);

      setLastSaved(new Date());
      toast({
        title: 'Saved',
        description: 'Project saved successfully',
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to save project';
      toast({
        title: 'Save failed',
        description: message + '. Please try again or check your connection.',
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  }, [loading, project, projectId, starterMode, toast, syncDesign]);

  const prepareVersionRestore = useCallback(async () => {
    await autosaveControllerRef.current?.flush();
    const status = autosaveControllerRef.current?.currentStatus;
    if (status && !['saved', 'idle'].includes(status)) {
      throw new Error('Unsaved changes could not be synced. Retry sync before restoring a version.');
    }
  }, []);

  const applyRestoredVersion = useCallback(async () => {
    if (!projectId) return;
    const restored = await projectsAPI.get(projectId);
    if (!restored.design_data || restored.design_compat?.editable === false) {
      throw new Error('Restored revision is not available as editable canvas data. It remains in version history.');
    }
    await window.canvasEditor?.loadCanvasData?.(restored.design_data);
    await autosaveControllerRef.current?.discardAndReset(restored.design_data, restored.content_revision);
    setProject(restored);
    setEditorInitialData(restored.design_data);
    setPendingDraft(null);
    setAutosaveStatus('saved');
    setLastSaved(new Date());
  }, [projectId]);

  const discardRecoveredDraft = useCallback(async () => {
    if (!user?.id || !projectId || !project) return;
    const serverState = project.design_data || {};
    try {
      await window.canvasEditor?.loadCanvasData?.(serverState);
      if (autosaveControllerRef.current) {
        await autosaveControllerRef.current.discardAndReset(serverState, project.content_revision);
      } else {
        await editorDraftStore.delete(editorDraftKey(user.id, projectId));
      }
      setPendingDraft(null);
      setEditorInitialData(serverState);
      setAutosaveStatus('saved');
    } catch {
      toast({ title: 'Could not discard recovery draft', description: 'The local draft is still available. Retry after the canvas finishes loading.', variant: 'destructive' });
    }
  }, [project, projectId, toast, user?.id]);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const target = e.target instanceof Element ? e.target : null;
      const isTextEntry = Boolean(target?.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]'));
      const isControlFocused = Boolean(target?.closest('button, a, [role="button"], [role="menuitem"]'));
      if (isTextEntry || isControlFocused) return;
      const ctrl = e.ctrlKey || e.metaKey;
      
      if (ctrl && e.key === 'z' && !e.shiftKey) {
        e.preventDefault();
        window.canvasEditor?.undo?.();
      } else if (ctrl && (e.key === 'y' || (e.key === 'z' && e.shiftKey))) {
        e.preventDefault();
        window.canvasEditor?.redo?.();
      } else if (ctrl && e.key === 's') {
        e.preventDefault();
        handleSave();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        window.canvasEditor?.deleteSelected?.();
      } else if (ctrl && e.key === 'd') {
        e.preventDefault();
        window.canvasEditor?.cloneSelected?.();
      } else if (ctrl && e.key === 'g') {
        e.preventDefault();
        if (e.shiftKey) {
          window.canvasEditor?.ungroupSelected?.();
        } else {
          window.canvasEditor?.groupSelected?.();
        }
      } else if (!ctrl && !e.altKey) {
        switch (e.key.toLowerCase()) {
          case 't': window.canvasEditor?.addText?.('New Text'); break;
          case 'r': window.canvasEditor?.addRectangle?.(); break;
          case 'o': window.canvasEditor?.addCircle?.(); break;
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleSave]);

  // Canvas toolbar handlers
  const handleAddText = () => {
    window.canvasEditor?.addText?.('New Text');
    toast({ title: 'Text added' });
  };

  const handleAddRectangle = () => {
    window.canvasEditor?.addRectangle?.();
    toast({ title: 'Rectangle added' });
  };

  const handleAddCircle = () => {
    window.canvasEditor?.addCircle?.();
    toast({ title: 'Circle added' });
  };

  const handleAddImage = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = (e: Event) => {
      const target = e.target as HTMLInputElement;
      const file = target.files?.[0];
      if (file) {
        const reader = new FileReader();
        reader.onload = () => {
          const url = typeof reader.result === 'string' ? reader.result : undefined;
          if (url) {
            window.canvasEditor?.addImage?.(url);
            toast({ title: 'Image added to canvas' });
          }
        };
        reader.readAsDataURL(file);
      }
    };
    input.click();
  };

  const handleDelete = () => {
    window.canvasEditor?.deleteSelected?.();
    toast({ title: 'Object deleted' });
  };

  const handleClone = () => {
    window.canvasEditor?.cloneSelected?.();
    toast({ title: 'Object cloned' });
  };

  const handleBringToFront = () => {
    window.canvasEditor?.bringToFront?.();
    toast({ title: 'Brought to front' });
  };

  const handleSendToBack = () => {
    window.canvasEditor?.sendToBack?.();
    toast({ title: 'Sent to back' });
  };

  const handleExportPNG = () => {
    window.canvasEditor?.exportAsPNG?.();
    toast({ title: 'Exporting as PNG...' });
  };

  const handleExportSVG = () => {
    window.canvasEditor?.exportAsSVG?.();
    toast({ title: 'Exporting as SVG...' });
  };

  const handleExportJSON = () => {
    window.canvasEditor?.exportAsFigmaJSON?.();
    toast({ title: 'Exporting as Figma JSON...' });
  };

  // handleSave already defined earlier; duplicate removed


  const handleAIGenerate = (result: Record<string, unknown>) => {
    const metadata = (result.metadata as Record<string, unknown> | undefined)
      || ((result.result as Record<string, unknown> | undefined)?.metadata as Record<string, unknown> | undefined);
    if (metadata?.status === 'fallback') {
      toast({
        title: 'AI generation unavailable',
        description: (metadata.message as string) || 'The AI service could not generate a design. Check your API keys and try again.',
        variant: 'destructive',
      });
      return;
    }

    const brandPolicy = compileBrandPolicy(project?.design_data);
    const nestedResult = result.result as Record<string, unknown> | undefined;
    const aiComponents = (result.components as unknown[] | undefined) || (nestedResult?.components as unknown[] | undefined) || [];
    const policyFindings = brandPolicy ? auditAIComponents(aiComponents, brandPolicy) : [];
    if (policyFindings.length > 0 || brandPolicy?.errors.length) {
      setBrandViolations(policyFindings);
      toast({
        title: 'AI result conflicts with locked brand rules',
        description: policyFindings.length
          ? `${policyFindings.length} element-level violation(s) were blocked. See the brand policy panel before retrying.`
          : brandPolicy?.errors.join(' '),
        variant: 'destructive',
      });
      return;
    }
    setBrandViolations([]);

    const canvasEditor = window.canvasEditor;

    if (!canvasEditor) {
      toast({
        title: 'Error',
        description: 'Canvas is not ready. Please wait a moment and try again.',
        variant: 'destructive',
      });
      return;
    }

    if (canvasEditor.renderAIDesign) {
      const rendered = canvasEditor.renderAIDesign(result);
      if (rendered) {
        broadcastDesign();
        toast({
          title: 'Success',
          description: 'Design generated and rendered on canvas.',
        });
      } else {
        toast({
          title: 'Nothing to render',
          description: 'AI returned no drawable components. Try a more specific prompt.',
          variant: 'destructive',
        });
      }
      return;
    }

    // Fallback if renderAIDesign is unavailable
    const components = result.components as Array<Record<string, unknown>>;

    if (!components || components.length === 0) {
      toast({
        title: 'Warning',
        description: 'No components in AI response',
        variant: 'destructive',
      });
      return;
    }

    components.forEach((component, index) => {
      const type = component.type as string;
      const text = component.content as string;
      const rawPosition = component.position as unknown;

      let position: { x: number; y: number } | undefined;
      if (rawPosition && typeof rawPosition === 'object' &&
          'x' in rawPosition && 'y' in rawPosition &&
          typeof (rawPosition as Record<string, unknown>).x === 'number' &&
          typeof (rawPosition as Record<string, unknown>).y === 'number') {
        const pos = rawPosition as { x: number; y: number };
        position = {
          x: Math.max(50, Math.min(1820, pos.x)),
          y: Math.max(50, Math.min(980, pos.y))
        };
      }

      try {
        switch (type) {
          case 'text':
          case 'header':
          case 'footer':
          case 'navigation':
            canvasEditor.addText?.(text || type.charAt(0).toUpperCase() + type.slice(1), position);
            break;

          case 'button':
          case 'input':
          case 'container':
          case 'card':
          case 'section':
          case 'rectangle':
          case 'background':
            canvasEditor.addRectangle?.(position);
            break;

          case 'icon':
          case 'symbol':
            canvasEditor.addCircle?.(position);
            break;

          default:
            canvasEditor.addRectangle?.(position);
        }
      } catch (error) {
        console.error(`Error adding component ${index + 1}:`, error);
      }
    });

    toast({
      title: 'Success',
      description: `Added ${components.length} components to canvas.`,
    });
  };

  if (compatibilityReadOnly) {
    const compatibility = project?.design_compat;
    return (
      <main className="min-h-screen flex items-center justify-center bg-gray-50 p-6 dark:bg-gray-950">
        <Alert variant="destructive" className="max-w-xl" aria-live="assertive">
          <AlertTitle>Document opened read-only</AlertTitle>
          <AlertDescription>
            <p>{compatibility?.message || 'This document uses an unsupported schema version. Editing and saving are disabled to protect its contents.'}</p>
            {compatibility?.trace_id && (
              <p className="mt-2 text-xs">Trace ID: <code>{compatibility.trace_id}</code></p>
            )}
            <Link className="mt-4 inline-block underline underline-offset-4 focus-visible:outline focus-visible:outline-2" href="/projects">
              Return to projects
            </Link>
          </AlertDescription>
        </Alert>
      </main>
    );
  }

  if (projectId && projectLoadError) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-gray-50 p-6 dark:bg-gray-950">
        <Alert role="alert" variant="destructive" className="max-w-xl">
          <AlertTitle>Could not open this project</AlertTitle>
          <AlertDescription>
            <p>{projectLoadError}. Your project has not been changed.</p>
            {projectLoadTraceId && <p className="mt-2 text-xs">Trace ID: <code>{projectLoadTraceId}</code></p>}
            <div className="mt-4 flex flex-wrap gap-3">
              <Button onClick={() => setProjectLoadAttempt((attempt) => attempt + 1)}>Retry loading project</Button>
              <Button variant="outline" asChild><Link href="/dashboard">Return to projects</Link></Button>
            </div>
          </AlertDescription>
        </Alert>
      </main>
    );
  }

  if (!mounted) {
    return <div className="min-h-screen p-6" aria-label="Loading design editor"><Skeleton className="h-12 w-full" /><Skeleton className="mt-4 h-[calc(100vh-6rem)] w-full" /></div>;
  }

  return (
    <div className="flex flex-col h-screen">
      {/* Top Toolbar */}
      <CanvasToolbar
        onAddText={handleAddText}
        onAddRectangle={handleAddRectangle}
        onAddCircle={handleAddCircle}
        onAddTriangle={() => { window.canvasEditor?.addTriangle?.(); toast({ title: 'Triangle added' }); }}
        onAddLine={() => { window.canvasEditor?.addLine?.(); toast({ title: 'Line added' }); }}
        onAddImage={handleAddImage}
        onDelete={handleDelete}
        onClone={handleClone}
        onBringToFront={handleBringToFront}
        onSendToBack={handleSendToBack}
        onExportPNG={handleExportPNG}
        onExportSVG={handleExportSVG}
        onExportJSON={handleExportJSON}
        onSave={handleSave}
        canUndo={canUndo}
        canRedo={canRedo}
        onAIGenerate={() => setShowAIDialog(true)}
        onUndo={() => window.canvasEditor?.undo?.()}
        onRedo={() => window.canvasEditor?.redo?.()}
        onGroup={() => { window.canvasEditor?.groupSelected?.(); toast({ title: 'Objects grouped' }); }}
        onUngroup={() => { window.canvasEditor?.ungroupSelected?.(); toast({ title: 'Objects ungrouped' }); }}
        hasSelection={hasSelection}
      />

      {starterMode && (
        <section aria-label="Starter onboarding" className="border-b bg-blue-50 px-4 py-2 text-sm text-blue-950 dark:bg-blue-950/40 dark:text-blue-100">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span><strong>Editable starter template.</strong> No AI key is needed.</span>
            <Link className="underline underline-offset-4 focus-visible:outline focus-visible:outline-2" href="/templates">Browse templates</Link>
          </div>
          <ol aria-label="First design progress" className="mt-1 flex flex-wrap gap-x-5 gap-y-1 text-xs" aria-live="polite">
            <li>{starterFunnel.edited ? '✓ Edited' : '1. Edit the text or add a shape'}</li>
            <li>{starterFunnel.saved ? '✓ Editable JSON saved' : '2. Save an editable copy'}</li>
            <li>{starterFunnel.exported ? '✓ SVG exported' : '3. Export SVG'}</li>
          </ol>
        </section>
      )}
      {invalidStarter && (
        <Alert role="alert" variant="destructive" className="mx-4 my-2">
          <AlertTitle>Starter template unavailable</AlertTitle>
          <AlertDescription className="flex flex-wrap gap-3">
            This starter link is invalid. Your existing projects are unchanged.
            <Link className="underline underline-offset-4" href={`/editor?starter=${STARTER_DESIGN_ID}`}>Open the starter template</Link>
            <Link className="underline underline-offset-4" href="/editor">Start with a blank canvas</Link>
          </AlertDescription>
        </Alert>
      )}

      {brandViolations.length > 0 && <BrandViolationPanel findings={brandViolations} title="AI generation blocked by brand policy" />}

      {/* Main Editor Area */}
      <div className="flex flex-1 overflow-hidden">
        {/* Left Sidebar - AI Generation */}
        <div className="w-64 border-r bg-gray-50 dark:bg-gray-900 p-4 overflow-y-auto flex flex-col">
          <h3 className="font-semibold mb-4">AI Generation</h3>
          <div className="space-y-2 flex-1">
            <AdvancedAIGenerateDialog 
              open={showAIDialog}
              onOpenChange={setShowAIDialog}
              onGenerate={handleAIGenerate}
              canvasWidth={project?.canvas_width || 1920}
              canvasHeight={project?.canvas_height || 1080}
              brandPolicy={compileBrandPolicy(project?.design_data)}
            />
            <DesignCritiquePanel
              canvasWidth={project?.canvas_width || 1920}
              canvasHeight={project?.canvas_height || 1080}
              readOnly={compatibilityReadOnly || autosaveStatus === 'blocked'}
            />
            <SemanticEditPanel readOnly={compatibilityReadOnly || autosaveStatus === 'blocked'} />
            <StyleTransferPanel readOnly={compatibilityReadOnly} />
          </div>
          
          {/* Keyboard Shortcuts Hint */}
          <div className="mt-4 pt-4 border-t">
            <div className="flex items-center gap-1 text-xs text-muted-foreground mb-2">
              <Keyboard className="h-3 w-3" /> Shortcuts
            </div>
            <div className="grid grid-cols-2 gap-1 text-xs text-muted-foreground">
              <span>T</span><span>Text</span>
              <span>R</span><span>Rectangle</span>
              <span>O</span><span>Circle</span>
              <span>Del</span><span>Delete</span>
              <span>Ctrl+Z</span><span>Undo</span>
              <span>Ctrl+S</span><span>Save</span>
              <span>Ctrl+D</span><span>Duplicate</span>
              <span>Ctrl+G</span><span>Group</span>
            </div>
          </div>
        </div>

        {/* Canvas Area */}
        <div className="flex-1 bg-gray-100 dark:bg-gray-800 overflow-auto flex flex-col">
          {/* Zoom & Status Bar */}
          <div className="flex items-center justify-between px-4 py-1 bg-white dark:bg-gray-900 border-b text-xs">
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="icon" className="h-6 w-6" aria-label="Zoom out" onClick={() => window.canvasEditor?.zoomOut?.()}>
                <ZoomOut className="h-3 w-3" />
              </Button>
              <Button variant="ghost" size="icon" className="h-6 w-6" aria-label="Fit canvas to view" onClick={() => window.canvasEditor?.zoomToFit?.()}>
                <Maximize className="h-3 w-3" />
              </Button>
              <Button variant="ghost" size="icon" className="h-6 w-6" aria-label="Zoom in" onClick={() => window.canvasEditor?.zoomIn?.()}>
                <ZoomIn className="h-3 w-3" />
              </Button>
              <CollaborationBar
                isConnected={isConnected}
                activeUsers={activeUsers}
                projectId={projectId}
              />
            </div>
          <div className="flex items-center gap-3 text-muted-foreground">
              {offlineRecovery && <span role="status" aria-live="polite" className="rounded-md border border-amber-500/40 px-2 py-1 text-amber-800 dark:text-amber-200">Opened this account’s local project copy. Changes stay on this device until online sync succeeds.</span>}
              {saving && <span className="flex items-center gap-1" role="status"><Loader2 className="h-3 w-3 animate-spin" /> Saving...</span>}
              {autosaveStatus !== 'idle' && autosaveStatus !== 'saved' && (
                <div role="status" aria-live="polite" className="flex items-center gap-2">
                  <span>{autosaveStatus === 'pending' ? 'Draft saved on this device; sync pending.'
                    : autosaveStatus === 'saving' ? 'Syncing changes…'
                      : autosaveStatus === 'offline' ? 'Offline. Changes are saved on this device.'
                        : autosaveStatus === 'conflict' ? 'Server changed. Local draft preserved for review.'
                        : autosaveStatus === 'blocked' ? 'Access was denied. Automatic sync is paused; your draft remains on this device. Restore access before retrying.'
                          : 'Sync or local backup failed. Keep the editor open and retry.'}</span>
                  {(autosaveStatus === 'offline' || autosaveStatus === 'error' || autosaveStatus === 'blocked') && (
                    <Button size="sm" variant="outline" disabled={typeof navigator === 'undefined' || !navigator.onLine} onClick={() => {
                      const controller = autosaveControllerRef.current;
                      if (autosaveStatus === 'blocked') void controller?.retry();
                      else void controller?.flush();
                    }}>
                      Retry sync
                    </Button>
                  )}
                  {autosaveTraceId && <code className="text-[10px]">Trace {autosaveTraceId}</code>}
                </div>
              )}
              {missingFonts.length > 0 && (
                <div role="alert" aria-live="polite" className="flex items-center gap-2 text-amber-700 dark:text-amber-300">
                  <span>Font unavailable: {missingFonts.join(', ')}. Browser fallback is shown; the requested font and editable text are preserved. Choose another font in Text properties if needed.</span>
                  <Button size="sm" variant="outline" onClick={() => window.dispatchEvent(new CustomEvent('canvas-font-recheck'))}>
                    Recheck fonts
                  </Button>
                </div>
              )}
              {pendingDraft && (
                <span role="status" className="flex items-center gap-2">
                  Recovered unsaved changes from {new Date(pendingDraft.updatedAt).toLocaleString()}.
                  <Button size="sm" variant="outline" disabled={autosaveStatus === 'saving'} onClick={() => { void discardRecoveredDraft(); }}>
                    Discard draft
                  </Button>
                </span>
              )}
              {lastSaved && !saving && <span>Last saved: {lastSaved.toLocaleTimeString()}</span>}
              <span>{project?.canvas_width || 1920} × {project?.canvas_height || 1080}</span>
              {projectId && (
                <>
                  <Button variant="outline" size="sm" className="h-7 gap-1" onClick={() => setShowVersionHistory(true)}>
                    <History className="h-3 w-3" />
                    History
                  </Button>
                  <ShareProjectDialog
                    projectId={projectId}
                    projectName={project?.name}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 gap-1"
                    onClick={() => setShowExportModal(true)}
                  >
                    <Download className="h-3 w-3" />
                    Export
                  </Button>
                  <Button variant="outline" size="sm" className="h-7 gap-1" onClick={() => setShowCodeExport(true)}>
                    Code
                  </Button>
                  <Button variant="outline" size="sm" className="h-7 gap-1" onClick={() => setShowResizeDialog(true)}>
                    <Maximize className="h-3 w-3" />
                    Responsive variants
                  </Button>
                </>
              )}
            </div>
          </div>
          
          {/* Canvas */}
          <div className="flex-1 p-8 overflow-auto flex items-center justify-center" ref={canvasAreaRef}>
            {isProjectLoading ? (
              <div className="flex flex-col items-center gap-4">
                <Skeleton className="w-240 h-135 rounded-lg" />
                <div className="flex items-center gap-2 text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Loading project...</span>
                </div>
              </div>
            ) : (
              <div className="bg-white shadow-2xl relative">
                <CollaborationCursorsOverlay activeUsers={activeUsers} />
                <CanvasEditor
                  key={projectId ?? 'new-project'}
                  width={project?.canvas_width || 1920}
                  height={project?.canvas_height || 1080}
                  backgroundColor={project?.canvas_background || '#FFFFFF'}
                  initialData={editorInitialData}
                  onSave={handleSave}
                  onCanvasReady={handleCanvasReady}
                  onSelectionChange={(objects) => {
                    setSelectedElements(objects);
                    setHasSelection(objects.length > 0);
                  }}
                />
              </div>
            )}
          </div>
        </div>

        {/* Right Sidebar - Properties / Layers / Comments */}
        <div className="w-80 border-l bg-gray-50 dark:bg-gray-900 overflow-hidden flex flex-col">
          <Tabs
            value={rightPanel}
            onValueChange={(v) => setRightPanel(v as 'properties' | 'layers' | 'comments')}
            className="flex flex-col h-full"
          >
            <div className="px-3 pt-3">
              <TabsList className="w-full grid grid-cols-3">
                <TabsTrigger value="properties">Props</TabsTrigger>
                <TabsTrigger value="layers">Layers</TabsTrigger>
                <TabsTrigger value="comments" disabled={!projectId}>
                  Chat
                </TabsTrigger>
              </TabsList>
            </div>

            <TabsContent value="properties" className="flex-1 overflow-y-auto mt-0 data-[state=inactive]:hidden">
              {hasSelection ? (
                <PropertiesPanel
                  selectedElements={selectedElements}
                  onPropertyChange={handlePropertyChange}
                />
              ) : (
                <div className="text-center py-8 px-4">
                  <p className="text-sm text-muted-foreground">Select an object to edit its properties</p>
                  <p className="text-xs text-muted-foreground mt-2">Use the tools above to add elements to the canvas</p>
                </div>
              )}
            </TabsContent>

            <TabsContent value="layers" className="flex-1 overflow-hidden mt-0 data-[state=inactive]:hidden">
              <LayersPanel canvas={fabricCanvas} />
            </TabsContent>

            <TabsContent value="comments" className="flex-1 overflow-hidden mt-0">
              {projectId ? (
                <CommentsPanel projectId={projectId} />
              ) : (
                <p className="p-4 text-sm text-muted-foreground">
                  Open a project to use comments.
                </p>
              )}
            </TabsContent>
          </Tabs>
        </div>
      </div>

      {projectId && (
        <ExportModal
          open={showExportModal}
          onOpenChange={setShowExportModal}
          projectId={projectId}
        />
      )}
      {projectId && <Dialog open={showVersionHistory} onOpenChange={setShowVersionHistory}>
        <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Version history</DialogTitle>
            <DialogDescription>Compare saved editable revisions, create branches, or restore a revision. Restores keep the current design in history for redo.</DialogDescription>
          </DialogHeader>
          <VersionHistory
            projectId={String(projectId)}
            beforeRestore={prepareVersionRestore}
            onRestored={applyRestoredVersion}
          />
        </DialogContent>
      </Dialog>}
      {projectId && project && <Dialog open={showResizeDialog} onOpenChange={setShowResizeDialog}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-hidden p-0">
          <DialogHeader className="sr-only">
            <DialogTitle>Create responsive variants</DialogTitle>
            <DialogDescription>Preview editable variants in different canvas sizes and warnings before making project copies.</DialogDescription>
          </DialogHeader>
          <MagicResize
            projectId={projectId}
            projectName={project.name}
            sourceWidth={project.canvas_width}
            sourceHeight={project.canvas_height}
            sourceDesignData={project.design_data || {}}
            onBeforeSharedCopyUpdate={prepareSharedCampaignCopyUpdate}
            onSharedCopyUpdated={handleSharedCampaignCopyUpdated}
            onResizeComplete={() => setShowResizeDialog(false)}
          />
        </DialogContent>
      </Dialog>}
      {projectId && <Dialog open={showCodeExport} onOpenChange={setShowCodeExport}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Design to code</DialogTitle>
            <DialogDescription>Generate editable code from supported layers and review any content that needs manual handoff.</DialogDescription>
          </DialogHeader>
          <CodeExport projectId={projectId} />
        </DialogContent>
      </Dialog>}
    </div>
  );
}

// Server-side wrapper that provides a Suspense boundary around the
// client-only editor. This satisfies Next.js's requirement that any
// component using `useSearchParams` (or other routing hooks) must be
// rendered inside a <Suspense> during server prerendering.
export default function Page() {
  return (
    <Suspense fallback={<Skeleton className="h-full w-full" />}>
      <EditorPageClient />
    </Suspense>
  );
}
