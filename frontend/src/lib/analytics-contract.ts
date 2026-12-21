/** Public payload contract for consent-aware product analytics events. */
type EventBase = { duration_ms?: number; idempotency_key?: string };
type WorkspaceScope = { workspace_id?: string };

export type ProductAnalyticsEvent = EventBase & (
  | { activity_type: 'login' | 'logout'; metadata?: Record<string, never> }
  | { activity_type: 'project_create'; metadata: WorkspaceScope & { project_id?: number; project_type?: 'graphic' | 'ui_ux' | 'logo' } }
  | { activity_type: 'project_update' | 'project_delete'; metadata: WorkspaceScope & { project_id: number } }
  | { activity_type: 'project_export'; metadata: WorkspaceScope & { project_id?: number; format: 'png' | 'jpg' | 'jpeg' | 'svg' | 'pdf' | 'json' | 'figma_json' | 'svg_optimized' | 'social_pack' | 'print_ready_pdf' | 'batch_zip' | 'template' } }
  | { activity_type: 'activation'; metadata: WorkspaceScope & { milestone: 'first_project' | 'first_edit' | 'first_export' } }
  | { activity_type: 'design_edit'; metadata: WorkspaceScope & { project_id: number; operation_count: number } }
  | { activity_type: 'editor_error'; metadata: WorkspaceScope & { project_id: number; category: 'save' | 'export' | 'network' | 'validation' | 'unknown'; code: string } }
  | { activity_type: 'brand_component_reuse'; metadata: WorkspaceScope & { project_id: number; component_id: string } }
  | { activity_type: 'retention_return'; metadata: { workspace_id: string; day_bucket: '1d' | '7d' | '30d' } }
  | { activity_type: 'search_activity'; metadata: WorkspaceScope & { search_type: 'projects' | 'assets' | 'templates' | 'teams' | 'global'; result_count: number } }
  | { activity_type: 'ai_generation'; metadata: { service_type: 'layout_generation' | 'logo_generation' | 'image_generation' | 'color_palette' | 'font_suggestion' | 'design_refinement'; success: boolean } }
  | { activity_type: 'asset_upload'; metadata: { asset_type: 'image' | 'vector' | 'font' | 'document' | 'video' } }
  | { activity_type: 'template_use'; metadata: { template_id: number } }
  | { activity_type: 'collaboration_invite'; metadata: WorkspaceScope & { project_id: number; role: 'owner' | 'admin' | 'editor' | 'commenter' | 'viewer' } }
);
