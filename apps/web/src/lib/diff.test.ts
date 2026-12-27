import { describe, expect, it } from 'vitest';
import { computeUnifiedDiff, formatForDiff } from './diff';

describe('formatForDiff', () => {
  it('returns null for binary base64 payloads', () => {
    expect(formatForDiff('AAECAw==', 'base64', 'application/octet-stream')).toBeNull();
  });

  it('pretty-prints valid JSON payloads', () => {
    const formatted = formatForDiff('{"b":2,"a":1}', 'utf8', 'application/json');
    expect(formatted).toBe('{\n  "b": 2,\n  "a": 1\n}');
  });

  it('returns raw text for invalid JSON or plain text', () => {
    expect(formatForDiff('{broken', 'utf8', 'application/json')).toBe('{broken');
    expect(formatForDiff('hello\nworld', 'utf8', 'text/plain')).toBe('hello\nworld');
  });
});

describe('computeUnifiedDiff', () => {
  it('returns all same lines when texts match', () => {
    const lines = computeUnifiedDiff('a\nb', 'a\nb');
    expect(lines).toEqual([
      { type: 'same', text: 'a', oldLine: 1, newLine: 1 },
      { type: 'same', text: 'b', oldLine: 2, newLine: 2 },
    ]);
  });

  it('computes line removals, additions, and line numbers', () => {
    const lines = computeUnifiedDiff('line1\nold\nline3', 'line1\nnew\nline3\nline4');
    expect(lines).toEqual([
      { type: 'same', text: 'line1', oldLine: 1, newLine: 1 },
      { type: 'remove', text: 'old', oldLine: 2, newLine: null },
      { type: 'add', text: 'new', oldLine: null, newLine: 2 },
      { type: 'same', text: 'line3', oldLine: 3, newLine: 3 },
      { type: 'add', text: 'line4', oldLine: null, newLine: 4 },
    ]);
  });

  it('handles empty previous or current input', () => {
    expect(computeUnifiedDiff('', 'added')).toEqual([
      { type: 'add', text: 'added', oldLine: null, newLine: 1 },
    ]);
    expect(computeUnifiedDiff('gone', '')).toEqual([
      { type: 'remove', text: 'gone', oldLine: 1, newLine: null },
    ]);
    expect(computeUnifiedDiff('', '')).toEqual([]);
  });
});
