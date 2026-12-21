import type { WorkspaceAction, WorkspaceConfig, WorkspaceResource } from '@/components/workspace/FeatureWorkspace';

const resource = (label: string, endpoint: string, fields?: string[], actions?: WorkspaceAction[]): WorkspaceResource => ({ label, endpoint, fields, actions });
const action = (label: string, path: string, method: 'get' | 'post' = 'post'): WorkspaceAction => ({ label, path, detail: true, method });
const project = { key: 'project', label: 'Project', endpoint: '/v1/projects/my_projects/' };
export const featureWorkspaces: Record<string, WorkspaceConfig> = {
  'integrations-hub': { title: 'Integrations', description: 'Authorize configured services, inspect connections, and manage signed webhooks.', resources: [
    { ...resource('Available services', '/v1/advanced-integrations/providers/', undefined, [action('Connect', 'authorize/')]), readOnly: true },
    { ...resource('Connections', '/v1/advanced-integrations/connections/', undefined, [action('Refresh service data', 'sync/'), action('Disconnect', 'disconnect/')]), readOnly: true },
    resource('Webhooks', '/v1/advanced-integrations/webhooks/', ['name', 'url', 'events', 'is_active'], [action('Delivery history', 'logs/', 'get')]),
    { ...resource('Refresh history', '/v1/advanced-integrations/syncs/'), readOnly: true },
  ] },
  'time-tracking': { title: 'Time Tracking', description: 'Track work, save time entries, and manage project tasks and estimates.', resources: [
    resource('Timers', '/v1/time-tracking/trackers/', ['project', 'task', 'description'], [action('Stop and save time', 'stop/'), action('Discard timer', 'discard/')]),
    resource('Time entries', '/v1/time-tracking/entries/', ['project', 'task', 'description', 'started_at', 'ended_at', 'duration_minutes', 'is_billable', 'hourly_rate']),
    resource('Tasks', '/v1/time-tracking/tasks/', ['project', 'title', 'description', 'status', 'priority', 'due_date']),
    resource('Weekly goals', '/v1/time-tracking/goals/'), resource('Estimates', '/v1/time-tracking/estimates/'), resource('Invoices', '/v1/time-tracking/invoices/'),
  ] },
  'font-assets': { title: 'Fonts & Asset Libraries', description: 'Organize font families, collections, reusable assets, palettes, and icons.', resources: [
    resource('Fonts', '/v1/font-assets/fonts/', ['name', 'slug', 'category', 'source', 'source_url', 'google_font_id', 'license_type', 'commercial_use', 'preview_text']),
    resource('Collections', '/v1/font-assets/font-collections/'), resource('Libraries', '/v1/font-assets/libraries/'), resource('Library assets', '/v1/font-assets/assets/'),
    resource('Color palettes', '/v1/font-assets/palettes/'), resource('Gradients', '/v1/font-assets/gradients/'), resource('Icon sets', '/v1/font-assets/icon-sets/'),
  ] },
  'data-binding': { title: 'Data & Variable Binding', description: 'Connect data sources, preview their contents, and bind variables to project elements.', resources: [
    resource('Data sources', '/v1/data-binding/sources/', ['name', 'source_type', 'url', 'file', 'method', 'data_path', 'is_active'], [action('Fetch data', 'fetch/'), action('Preview data', 'preview/', 'get'), action('View schema', 'schema/', 'get')]),
    resource('Variables', '/v1/data-binding/variables/', ['project', 'data_source', 'name', 'variable_type', 'field_path', 'default_value', 'description'], [action('Refresh value', 'refresh/')]),
    resource('Bindings', '/v1/data-binding/bindings/'), resource('Collections', '/v1/data-binding/collections/'), resource('Repeating elements', '/v1/data-binding/repeating/'),
  ] },
  'component-variants': { title: 'Component Variants', description: 'Create component sets, define properties, and publish reusable variants.', resources: [
    resource('Component sets', '/v1/variants/sets/', ['project', 'name', 'description'], [action('Publish', 'publish/'), action('Unpublish', 'unpublish/')]),
    resource('Properties', '/v1/variants/properties/'), resource('Options', '/v1/variants/options/'), resource('Variants', '/v1/variants/variants/', undefined, [action('Duplicate', 'duplicate/'), action('Set default', 'set_default/')]),
    resource('Instances', '/v1/variants/instances/', undefined, [action('Reset overrides', 'reset_overrides/'), action('Detach', 'detach/')]),
  ] },
  'design-branches': { title: 'Design Branches', description: 'Manage saved branches, inspect commits, and review design changes.', resources: [
    resource('Branches', '/v1/branches/branches/', ['project', 'name', 'description', 'branch_type', 'parent_branch', 'is_protected', 'require_review'], [action('Save design snapshot', 'commit/'), action('Archive', 'archive/'), action('Restore', 'restore/'), action('View commits', 'commits/', 'get')]),
    { ...resource('Commits', '/v1/branches/commits/', undefined, [action('View changes', 'diff/', 'get')]), readOnly: true },
    resource('Reviews', '/v1/branches/reviews/', undefined, [action('Approve', 'approve/')]), resource('Release tags', '/v1/branches/tags/'),
    { ...resource('Merges', '/v1/branches/merges/'), readOnly: true },
  ] },
  'animation-timeline': { title: 'Animation Timeline', description: 'Save animation projects, compositions, layers, tracks, and keyframes; export compositions as Lottie.', resources: [
    resource('Animation projects', '/v1/timeline/projects/', ['project', 'name', 'description', 'frame_rate', 'default_duration'], [action('Duplicate', 'duplicate/')]),
    { ...resource('Compositions', '/v1/timeline/compositions/', ['animation_project', 'name', 'width', 'height', 'frame_rate', 'duration', 'background_color'], [action('View timeline', 'timeline/', 'get'), action('Export Lottie', 'export_lottie/')]), references: { animation_project: '/v1/timeline/projects/' } },
    resource('Layers', '/v1/timeline/layers/', ['composition', 'name', 'layer_type', 'in_point', 'out_point', 'opacity'], [action('Toggle visibility', 'toggle_visibility/')]),
    resource('Tracks', '/v1/timeline/tracks/'), resource('Keyframes', '/v1/timeline/keyframes/'),
    { ...resource('Exports', '/v1/timeline/exports/'), readOnly: true },
  ] },
  'commenting': { title: 'Comments & Reviews', description: 'Create project discussion threads, save comments, and manage design reviews.', resources: [
    resource('Threads', '/v1/comments/threads/', ['project', 'label', 'priority', 'status', 'element_id', 'x', 'y']),
    resource('Comments', '/v1/comments/comments/', ['thread', 'content', 'comment_type', 'is_internal']),
    resource('Review sessions', '/v1/comments/reviews/', ['project', 'title', 'description', 'due_date', 'require_all_approvals']),
    resource('Comment templates', '/v1/comments/templates/'),
  ] },
  'design-qa': { title: 'Design QA', description: 'Run project checks, inspect real issues, and maintain your design rules.', parent: project, resources: [
    { ...resource('Lint reports', '/v1/qa/lint-reports/', undefined, [{ label: 'Run design checks', path: 'run/', body: { project_id: ':parent' } }, action('Apply automatic fixes', 'auto_fix/')]), readOnly: true },
    { ...resource('Accessibility reports', '/v1/qa/accessibility-reports/', undefined, [{ label: 'Run accessibility checks', path: 'run/', body: { project_id: ':parent' } }]), readOnly: true },
    resource('Rule sets', '/v1/qa/rule-sets/'), resource('Rules', '/v1/qa/rules/', undefined, [action('Toggle rule', 'toggle/')]),
    { ...resource('Issues', '/v1/qa/lint-issues/', undefined, [action('Ignore', 'ignore/'), action('Resolve', 'resolve/'), action('Apply fix', 'fix/')]), readOnly: true },
  ] },
  'accessibility-testing': { title: 'Accessibility Testing', description: 'Run WCAG checks against project designs and inspect the resulting reports.', parent: project, resources: [
    { ...resource('Accessibility reports', '/v1/qa/accessibility-reports/', undefined, [{ label: 'Run WCAG checks', path: 'run/', body: { project_id: ':parent' } }]), readOnly: true },
    { ...resource('Issues', '/v1/qa/accessibility-issues/', undefined, [action('Resolve', 'resolve/')]), readOnly: true },
    { ...resource('Guidelines', '/v1/accessibility/guidelines/'), readOnly: true },
  ] },
  'smart-tools': { title: 'Smart Tools', description: 'Save selection, renaming, and resize presets and review recorded batch operations.', resources: [
    resource('Selection presets', '/v1/smart-tools/selection-presets/', undefined, [action('Use preset', 'use/'), action('Toggle favorite', 'toggle_favorite/')]),
    resource('Rename templates', '/v1/smart-tools/rename-templates/'), resource('Resize presets', '/v1/smart-tools/resize-presets/'),
    { ...resource('Operation history', '/v1/smart-tools/operations/', undefined, [action('Undo', 'undo/')]), readOnly: true },
  ] },
  'interactive-components': { title: 'Interactive Components', description: 'Create interactive components and reuse saved component templates in projects.', resources: [
    resource('Components', '/v1/interactive/components/', ['project', 'name', 'component_type', 'description', 'width', 'height', 'x', 'y'], [action('Duplicate', 'duplicate/'), action('Export component', 'export/', 'get')]),
    { ...resource('Templates', '/v1/interactive/templates/'), readOnly: true },
  ] },
  'optimization': { title: 'Design Optimization', description: 'Generate optimization reports for actual projects and manage A/B tests.', parent: project, resources: [
    { ...resource('Reports', '/v1/optimization/reports/', undefined, [{ label: 'Analyze selected project', path: 'generate/', body: { project_id: ':parent' } }]), readOnly: true },
    resource('A/B tests', '/v1/optimization/ab-tests/', undefined, [action('Start test', 'start/'), action('Stop test', 'stop/')]),
    { ...resource('Layout suggestions', '/v1/optimization/layout-suggestions/', undefined, [{ label: 'Generate suggestions', path: 'generate/', body: { project_id: ':parent' } }]), readOnly: true },
  ] },
  'offline-pwa': { title: 'Offline Projects', description: 'Manage offline project registrations, saved sync operations, and synchronization settings.', resources: [
    resource('Offline projects', '/v1/offline/projects/', undefined, [action('Synchronize', 'sync/'), action('Disable offline access', 'disable/')]),
    { ...resource('Sync queue', '/v1/offline/sync-queue/', undefined, [{ label: 'Process queue', path: 'process/' }, { label: 'Clear completed', path: 'clear_completed/' }]), readOnly: true },
    resource('Settings', '/v1/offline/settings/'), { ...resource('Sync history', '/v1/offline/logs/'), readOnly: true },
  ] },
  'granular-permissions': { title: 'Roles & Permissions', description: 'Manage project access, reusable roles, share links, and branch protection.', resources: [
    resource('Project access', '/v1/permissions/project-permissions/', ['project', 'email', 'permission_level', 'expires_at']),
    resource('Roles', '/v1/permissions/roles/', ['name', 'slug', 'description', 'role_type', 'team', 'color', 'is_default']),
    resource('Share links', '/v1/permissions/share-links/'), resource('Branch protection', '/v1/permissions/branch-protections/'),
    { ...resource('Access history', '/v1/permissions/logs/'), readOnly: true },
  ] },
  'plugin-marketplace': { title: 'Plugin Marketplace', description: 'Browse published plugins and manage your installed plugins.', resources: [
    { ...resource('Published plugins', '/v1/plugins/plugins/', undefined, [{ label: 'Install', path: '', detail: true, endpoint: '/v1/plugins/installations/install/', body: { plugin_id: ':id' } }]), readOnly: true },
    { ...resource('Installed plugins', '/v1/plugins/installations/', undefined, [action('Uninstall', 'uninstall/')]), readOnly: true },
  ] },
  'whitelabel': { title: 'White Label & Agency', description: 'Save agency branding, upload logos, verify custom domains, and manage client access.', parent: { key: 'agency', label: 'Agency', endpoint: '/v1/whitelabel/agencies/' }, resources: [
    resource('Agencies & branding', '/v1/whitelabel/agencies/', ['name', 'slug', 'description', 'email', 'website', 'logo', 'logo_dark', 'favicon', 'primary_color', 'secondary_color', 'accent_color', 'custom_domain', 'white_label_enabled', 'remove_branding', 'custom_email_templates'], [action('Verify domain', 'verify_domain/')]),
    resource('Clients', '/v1/whitelabel/agencies/:parent/clients/', ['agency', 'name', 'email', 'company', 'phone', 'notes', 'portal_enabled'], [action('Generate portal link', 'generate_portal_link/'), action('Revoke portal link', 'revoke_portal_link/')]),
    { ...resource('Client portal settings', '/v1/whitelabel/agencies/:parent/portals/', ['client_name', 'is_active', 'token_expires', 'welcome_message', 'visible_projects', 'allow_comments', 'allow_approvals']), singleton: true },
    resource('Brand libraries', '/v1/whitelabel/agencies/:parent/brand-libraries/'),
    { ...resource('Client feedback', '/v1/whitelabel/agencies/:parent/feedback/', undefined, [action('Resolve', 'resolve/')]), readOnly: true },
    { ...resource('Approval audit trail', '/v1/whitelabel/agencies/:parent/approvals/', ['client_name', 'project_name', 'revision_number', 'revision_hash', 'decision', 'message', 'reviewer_name', 'reviewer_email', 'trace_id', 'created_at']), readOnly: true },
  ] },
  'brand-kit': { title: 'Brand Kit', description: 'Save brand colors and typography as design tokens, upload logos, and maintain brand guidelines.', parent: { key: 'design_system', label: 'Design system', endpoint: '/v1/design-systems/systems/' }, resources: [
    resource('Design systems & logos', '/v1/design-systems/systems/', ['name', 'description', 'version', 'logo', 'favicon', 'is_public']),
    resource('Colors & typography', '/v1/design-systems/systems/:parent/tokens/', ['name', 'category', 'token_type', 'value', 'description', 'group']),
    { ...resource('Guidelines', '/v1/design-systems/systems/:parent/style-guide/'), singleton: true },
    resource('Enforcement rules', '/v1/brand-kit/enforcement/', ['design_system', 'lock_color_picker', 'force_ai_variants', 'lock_typography', 'require_approval', 'log_violations']),
  ] },
};
