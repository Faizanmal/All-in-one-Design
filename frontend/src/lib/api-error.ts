/** Extract a server-provided correlation ID without exposing the rest of an API error. */
export function getErrorTraceId(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const source = error as {
    trace_id?: unknown;
    response?: {
      data?: { trace_id?: unknown };
      headers?: { ['x-trace-id']?: unknown; ['x-request-id']?: unknown };
    };
  };
  const candidates = [
    source.response?.data?.trace_id,
    source.response?.headers?.['x-trace-id'],
    source.response?.headers?.['x-request-id'],
    source.trace_id,
  ];
  const traceId = candidates.find((candidate) => typeof candidate === 'string' && candidate.trim());
  return typeof traceId === 'string' ? traceId : undefined;
}
