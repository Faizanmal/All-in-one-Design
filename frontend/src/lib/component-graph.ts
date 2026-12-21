/** Serializable, editable component graph primitives (schema v1). */
export const COMPONENT_GRAPH_VERSION = 1 as const;

export interface ComponentDefinition {
  id: string;
  version: number;
  properties: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

export interface ComponentInstance {
  id: string;
  definitionId: string;
  parentId?: string | null;
  properties: Record<string, unknown>;
  overrides: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

export interface ComponentGraph {
  schemaVersion: typeof COMPONENT_GRAPH_VERSION;
  definitions: ComponentDefinition[];
  instances: ComponentInstance[];
  metadata?: Record<string, unknown>;
}

export function validateComponentGraph(graph: ComponentGraph): void {
  if (!graph || graph.schemaVersion !== COMPONENT_GRAPH_VERSION || !Array.isArray(graph.definitions) || !Array.isArray(graph.instances)) {
    throw new Error('Invalid component graph schema');
  }
  const definitions = new Map<string, ComponentDefinition>();
  for (const definition of graph.definitions) {
    if (!definition.id || definitions.has(definition.id) || !Number.isInteger(definition.version) || definition.version < 1 || !isRecord(definition.properties)) {
      throw new Error('Invalid or duplicate component definition');
    }
    definitions.set(definition.id, definition);
  }
  const instances = new Map<string, ComponentInstance>();
  for (const instance of graph.instances) {
    if (!instance.id || instances.has(instance.id) || !isRecord(instance.properties) || !isRecord(instance.overrides)) {
      throw new Error('Invalid or duplicate component instance');
    }
    if (!definitions.has(instance.definitionId)) throw new Error(`Missing component definition: ${instance.definitionId}`);
    instances.set(instance.id, instance);
  }
  for (const instance of graph.instances) {
    const visited = new Set([instance.id]);
    let parentId = instance.parentId;
    while (parentId) {
      if (visited.has(parentId)) throw new Error('Component graph contains a parent cycle');
      visited.add(parentId);
      const parent = instances.get(parentId);
      if (!parent) throw new Error(`Missing component parent: ${parentId}`);
      parentId = parent.parentId;
    }
  }
}

/** Propagates definition properties to instances while retaining local overrides and unknown metadata. */
export function propagateDefinition(
  graph: ComponentGraph,
  definitionId: string,
  nextProperties: Record<string, unknown>,
): ComponentGraph {
  validateComponentGraph(graph);
  if (!isRecord(nextProperties)) throw new Error('Definition properties must be an object');
  if (!graph.definitions.some((definition) => definition.id === definitionId)) throw new Error(`Unknown component definition: ${definitionId}`);

  const definitions = graph.definitions.map((definition) => definition.id !== definitionId ? definition : {
    ...definition,
    version: definition.version + 1,
    properties: { ...definition.properties, ...nextProperties },
  });
  const instances = graph.instances.map((instance) => {
    if (instance.definitionId !== definitionId) return instance;
    const properties = { ...instance.properties };
    for (const [key, value] of Object.entries(nextProperties)) {
      if (!Object.prototype.hasOwnProperty.call(instance.overrides, key)) properties[key] = value;
    }
    return { ...instance, properties };
  });
  return { ...graph, schemaVersion: COMPONENT_GRAPH_VERSION, definitions, instances };
}

export function createComponentInstance(definition: ComponentDefinition, id: string, metadata?: Record<string, unknown>): ComponentInstance {
  if (!id || !definition || !isRecord(definition.properties)) throw new Error('Cannot instantiate invalid component definition');
  return { id, definitionId: definition.id, properties: { ...definition.properties }, overrides: {}, ...(metadata ? { metadata: { ...metadata } } : {}) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
