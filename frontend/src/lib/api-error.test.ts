import { describe, expect, it } from 'vitest';
import { getErrorTraceId } from './api-error';

describe('API error correlation IDs', () => {
  it('extracts server trace IDs without exposing unrelated error details', () => {
    expect(getErrorTraceId({ response: { data: { trace_id: 'trace-from-body' }, headers: { 'x-trace-id': 'trace-from-header' } } }))
      .toBe('trace-from-body');
    expect(getErrorTraceId({ response: { headers: { 'x-trace-id': 'trace-from-header' } } })).toBe('trace-from-header');
    expect(getErrorTraceId({ message: 'network unavailable' })).toBeUndefined();
    expect(getErrorTraceId(null)).toBeUndefined();
  });
});
