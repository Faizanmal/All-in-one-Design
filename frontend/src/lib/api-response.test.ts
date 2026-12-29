import { describe, expect, it } from 'vitest';
import { normalizeApiList } from './api-response';

describe('normalizeApiList', () => {
  it('accepts plain arrays', () => {
    expect(normalizeApiList([1, 2])).toEqual([1, 2]);
  });

  it('accepts paginated API results', () => {
    expect(normalizeApiList({ count: 1, results: ['item'] })).toEqual(['item']);
  });

  it('returns an empty list for malformed responses', () => {
    expect(normalizeApiList({ detail: 'not a list' })).toEqual([]);
    expect(normalizeApiList(null)).toEqual([]);
  });
});
