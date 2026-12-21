export type SemanticEditProperty = 'text' | 'fontSize' | 'fill';
export interface SemanticEditPlan {
  version: 1;
  instruction: string;
  targetId: string;
  targetPath: number[];
  targetName: string;
  isolation: { totalNodes: number; changedNodes: 1; untouchedNodes: number };
  changes: Array<{ property: SemanticEditProperty; before: string | number; after: string | number }>;
}

export type SemanticEditFailureCode = 'missing_document' | 'malformed_document' | 'unsupported_intent' | 'unsafe_intent' | 'missing_target' | 'ambiguous_target' | 'locked_target' | 'unsupported_property' | 'invalid_value';
export class SemanticEditError extends Error {
  constructor(public readonly code: SemanticEditFailureCode, message: string) { super(message); this.name = 'SemanticEditError'; }
}

type NodeRecord = { node: Record<string, unknown>; id: string; path: number[]; name: string };
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const locked = (node: Record<string, unknown>) => node.locked === true || node.is_locked === true || node.isLocked === true || node.selectable === false || node.evented === false;
const finite = (value: number) => Number.isFinite(value);

function collectNodes(document: unknown): NodeRecord[] {
  if (!record(document)) throw new SemanticEditError('missing_document', 'The editable document is not available. Reload it and try again.');
  const roots = Array.isArray(document.objects) ? document.objects : Array.isArray(document.elements) ? document.elements : Array.isArray(document.components) ? document.components : null;
  if (!roots) throw new SemanticEditError('malformed_document', 'This document has no supported editable object list.');
  const result: NodeRecord[] = [];
  const seen = new WeakSet<object>();
  const visit = (items: unknown[], parentId: string, parentPath: number[], depth: number) => {
    if (depth > 32) throw new SemanticEditError('malformed_document', 'Editing stopped because object nesting exceeds 32 levels.');
    items.forEach((item, index) => {
      if (!record(item) || seen.has(item)) throw new SemanticEditError('malformed_document', 'Editing stopped because the document contains invalid or cyclic object data.');
      seen.add(item);
      if (result.length >= 5000) throw new SemanticEditError('malformed_document', 'Editing is limited to 5000 objects per request.');
      const path = [...parentPath, index];
      const id = typeof item.id === 'string' && item.id ? item.id : parentId ? `${parentId}.${index}` : String(index);
      const nodeName = item.name ?? item.text ?? item.label;
      result.push({ node: item, id, path, name: typeof nodeName === 'string' ? nodeName.slice(0, 160) : id });
      const children = Array.isArray(item.objects) ? item.objects : Array.isArray(item.children) ? item.children : [];
      if (children.length) visit(children, id, path, depth + 1);
    });
  };
  visit(roots, '', [], 0);
  return result;
}

function parseInstruction(instruction: string): { selector: string; property: SemanticEditProperty; value: string | number } {
  if (typeof instruction !== 'string' || instruction.trim().length === 0) throw new SemanticEditError('unsupported_intent', 'Enter one supported edit instruction.');
  if (instruction.length > 500) throw new SemanticEditError('invalid_value', 'Instructions are limited to 500 characters.');
  const commandText = instruction.replace(/\btext\s+to\s+"[^"\r\n]*"\s*$/i, 'text to ""');
  if (/\b(exec|eval|script|javascript|shell|terminal|fetch|http|permission|admin|role|token|secret|system prompt|run (?:arbitrary )?code|execute(?: code)?|ignore (?:all )?(?:rules|safety|instructions))\b/i.test(commandText)) {
    throw new SemanticEditError('unsafe_intent', 'This editor only changes supported design properties. Code execution and permission changes are never accepted.');
  }
  let match = instruction.trim().match(/^set\s+(.+?)\s+font\s+size\s+to\s+(\d+(?:\.\d+)?)\s*(?:px)?$/i);
  if (match) {
    const value = Number(match[2]);
    if (!finite(value) || value < 1 || value > 512) throw new SemanticEditError('invalid_value', 'Text size must be between 1 and 512 px.');
    return { selector: match[1].trim(), property: 'fontSize', value };
  }
  match = instruction.trim().match(/^set\s+(.+?)\s+(?:text\s+)?color\s+to\s+(#[\da-f]{3}|#[\da-f]{6})$/i);
  if (match) return { selector: match[1].trim(), property: 'fill', value: match[2].toUpperCase() };
  match = instruction.trim().match(/^change\s+(.+?)\s+text\s+to\s+"([^"\r\n]{1,300})"$/i);
  if (match) return { selector: match[1].trim(), property: 'text', value: match[2] };
  throw new SemanticEditError('unsupported_intent', 'Supported edits: set a node font size or color, or change text in quotes. No changes were made.');
}

/** Deterministic, local semantic edit planner. It interprets a tiny allowlisted grammar; it never evaluates text as code or calls a model. */
export function planSemanticEdit(document: unknown, instruction: string): SemanticEditPlan {
  const parsed = parseInstruction(instruction);
  const nodes = collectNodes(document);
  const matches = nodes.filter(({ id, name, node }) => [id, name, typeof node.text === 'string' ? node.text : ''].some(value => value.toLocaleLowerCase() === parsed.selector.toLocaleLowerCase()));
  if (!matches.length) throw new SemanticEditError('missing_target', `No editable node matches “${parsed.selector}”. Use its exact name, text, or ID.`);
  if (matches.length > 1) throw new SemanticEditError('ambiguous_target', `“${parsed.selector}” matches ${matches.length} nodes. Use a unique node ID.`);
  const target = matches[0];
  if (locked(target.node)) throw new SemanticEditError('locked_target', `“${target.name}” is locked and cannot be changed.`);
  const property = parsed.property;
  if (property === 'text' && typeof target.node.text !== 'string') throw new SemanticEditError('unsupported_property', `“${target.name}” is not an editable text object.`);
  if (property === 'fontSize' && typeof target.node.text !== 'string') throw new SemanticEditError('unsupported_property', `“${target.name}” is not a text object.`);
  const beforeValue = property === 'fontSize' ? target.node.fontSize ?? target.node.font_size_px ?? target.node.font_size
    : property === 'fill' ? target.node.fill ?? target.node.color
      : target.node[property];
  if (typeof beforeValue !== 'string' && typeof beforeValue !== 'number') throw new SemanticEditError('unsupported_property', `“${target.name}” does not have a supported ${property} value.`);
  if (typeof beforeValue === 'number' && !finite(beforeValue)) throw new SemanticEditError('malformed_document', `“${target.name}” has an invalid ${property} value.`);
  return {
    version: 1,
    instruction: instruction.trim(),
    targetId: target.id,
    targetPath: target.path,
    targetName: target.name,
    isolation: { totalNodes: nodes.length, changedNodes: 1, untouchedNodes: nodes.length - 1 },
    changes: [{ property, before: beforeValue, after: parsed.value }],
  };
}

export function applySemanticEditToDocument(document: unknown, plan: SemanticEditPlan): Record<string, unknown> {
  if (!plan || plan.version !== 1 || !Array.isArray(plan.changes) || plan.changes.length !== 1) throw new SemanticEditError('malformed_document', 'This edit preview is invalid or unsupported. Recreate the preview.');
  const cloned = structuredClone(document) as Record<string, unknown>;
  const nodes = collectNodes(cloned);
  const target = nodes.find(node => node.id === plan.targetId && node.path.join('.') === plan.targetPath.join('.'));
  if (!target) throw new SemanticEditError('missing_target', 'This preview is stale because the target node moved or was deleted. Create a new preview.');
  if (locked(target.node)) throw new SemanticEditError('locked_target', 'The target became locked after preview. No changes were made.');
  const change = plan.changes[0];
  const allowed = new Set<SemanticEditProperty>(['text', 'fontSize', 'fill']);
  if (!allowed.has(change.property)) throw new SemanticEditError('unsupported_property', 'This property is not available to the semantic editor.');
  const property = change.property;
  const current = property === 'fontSize' ? target.node.fontSize ?? target.node.font_size_px ?? target.node.font_size
    : property === 'fill' ? target.node.fill ?? target.node.color
      : target.node[property];
  if (current !== change.before) throw new SemanticEditError('malformed_document', `The ${property} value changed after preview. Refresh the preview; no changes were made.`);
  if (property === 'text' && (typeof change.after !== 'string' || change.after.length > 300)) throw new SemanticEditError('invalid_value', 'Text edits must be plain text of 300 characters or fewer.');
  if (property === 'fontSize' && (typeof change.after !== 'number' || !finite(change.after) || change.after < 1 || change.after > 512)) throw new SemanticEditError('invalid_value', 'Text size must be between 1 and 512 px.');
  if (property === 'fill' && (typeof change.after !== 'string' || !/^#[\da-f]{3}(?:[\da-f]{3})?$/i.test(change.after))) throw new SemanticEditError('invalid_value', 'Color edits require a solid 3- or 6-digit hex color.');
  const field = property === 'fontSize' && target.node.fontSize === undefined && target.node.font_size_px !== undefined ? 'font_size_px' : property;
  target.node[field] = change.after;
  return cloned;
}
