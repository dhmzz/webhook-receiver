import { describe, expect, it } from 'vitest';
import type { EventDetail } from './api';
import { buildCurlCommand } from './curl';

function makeEvent(overrides: Partial<EventDetail> = {}): EventDetail {
  return {
    id: 'evt_1',
    sessionId: 'sess_abc',
    method: 'POST',
    path: '/in/sess_abc',
    query: {},
    headers: {
      'content-type': 'application/json',
      'x-custom': 'hello',
    },
    contentType: 'application/json',
    bodyEncoding: 'utf8',
    body: '{"ok":true}',
    sizeBytes: 11,
    signatureValid: null,
    sourceIp: '127.0.0.1',
    createdAt: '2026-01-01 00:00:00',
    ...overrides,
  };
}

describe('buildCurlCommand', () => {
  it('builds a POSIX-escaped POST command with query params and body', () => {
    const cmd = buildCurlCommand(
      makeEvent({
        path: '/in/sess_abc/hook',
        query: { env: 'prod', tag: ['a', 'b'] },
        headers: {
          'content-type': 'application/json',
          'x-note': "it's working",
        },
        body: '{"msg":"it\'s fine"}',
      }),
      'https://hooks.example.com/',
    );

    expect(cmd).toContain("curl -X POST 'https://hooks.example.com/in/sess_abc/hook?env=prod&tag=a&tag=b'");
    expect(cmd).toContain("-H 'content-type: application/json'");
    expect(cmd).toContain("-H 'x-note: it'\\''s working'");
    expect(cmd).toContain("--data-raw '{\"msg\":\"it'\\''s fine\"}'");
  });

  it('always redacts sensitive headers case-insensitively', () => {
    const cmd = buildCurlCommand(
      makeEvent({
        headers: {
          Authorization: 'Bearer super-secret',
          Cookie: 'sid=123',
          'Set-Cookie': 'sid=456',
          'X-API-Key': 'key_live_999',
          'Proxy-Authorization': 'Basic abc',
          'X-Safe': 'visible',
        },
      }),
      'http://localhost:4000',
    );

    expect(cmd).not.toContain('super-secret');
    expect(cmd).not.toContain('sid=123');
    expect(cmd).not.toContain('sid=456');
    expect(cmd).not.toContain('key_live_999');
    expect(cmd).not.toContain('Basic abc');
    expect(cmd).toContain("-H 'Authorization: [REDACTED]'");
    expect(cmd).toContain("-H 'Cookie: [REDACTED]'");
    expect(cmd).toContain("-H 'Set-Cookie: [REDACTED]'");
    expect(cmd).toContain("-H 'X-API-Key: [REDACTED]'");
    expect(cmd).toContain("-H 'Proxy-Authorization: [REDACTED]'");
    expect(cmd).toContain("-H 'X-Safe: visible'");
  });

  it('omits body flag for GET, HEAD, and empty body', () => {
    const getCmd = buildCurlCommand(makeEvent({ method: 'GET', body: 'ignored' }), 'http://localhost:4000');
    const headCmd = buildCurlCommand(makeEvent({ method: 'HEAD', body: 'ignored' }), 'http://localhost:4000');
    const emptyPostCmd = buildCurlCommand(makeEvent({ method: 'POST', body: '' }), 'http://localhost:4000');

    expect(getCmd).not.toContain('--data-raw');
    expect(headCmd).not.toContain('--data-raw');
    expect(emptyPostCmd).not.toContain('--data-raw');
  });

  it('handles binary base64 payloads safely without raw body flag', () => {
    const cmd = buildCurlCommand(
      makeEvent({
        contentType: 'application/octet-stream',
        bodyEncoding: 'base64',
        body: 'AAECAw==',
        sizeBytes: 4,
      }),
      'http://localhost:4000',
    );

    expect(cmd).not.toContain('--data-raw');
    expect(cmd.toLowerCase()).toContain('binary');
    expect(cmd).toContain('4 bytes');
  });

  it('skips host and content-length hop-by-hop headers and expands array headers', () => {
    const cmd = buildCurlCommand(
      makeEvent({
        headers: {
          host: 'example.com',
          'content-length': '11',
          'x-multi': ['one', 'two'],
        },
      }),
      'http://localhost:4000',
    );

    expect(cmd).not.toContain("-H 'host:");
    expect(cmd).not.toContain("-H 'content-length:");
    expect(cmd).toContain("-H 'x-multi: one'");
    expect(cmd).toContain("-H 'x-multi: two'");
  });
});
