/** Normalize plain and Django REST Framework paginated list responses. */
export function normalizeApiList<T>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (!value || typeof value !== 'object') return [];

  const record = value as { results?: unknown; data?: unknown };
  if (Array.isArray(record.results)) return record.results as T[];
  if (Array.isArray(record.data)) return record.data as T[];
  return [];
}
