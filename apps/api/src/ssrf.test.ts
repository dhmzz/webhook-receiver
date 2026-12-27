import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import {
  REDACTED_HEADERS,
  REDACTED_VALUE,
  redactHeaders,
  verifyHmacSignature,
} from './crypto.js';
import {
  SsrfBlockedError,
  isBlockedHostname,
  isPrivateOrReservedIp,
  validateReplayTarget,
  type DnsLookupFn,
} from './ssrf.js';

describe('crypto — header redaction', () => {
  it('defines the required redacted header names', () => {
    expect(REDACTED_VALUE).toBe('[REDACTED]');
    for (const h of [
      'authorization',
      'cookie',
      'set-cookie',
      'x-api-key',
      'proxy-authorization',
    ]) {
      expect(REDACTED_HEADERS.has(h)).toBe(true);
    }
  });

  it('redacts sensitive headers case-insensitively, preserves key casing, and drops undefined', () => {
    const input: Record<string, string | string[] | undefined> = {
      Authorization: 'Bearer top-secret',
      'X-API-Key': 'sk_live_123',
      Cookie: 'sid=abc',
      'Set-Cookie': ['a=1; HttpOnly', 'b=2; Secure'],
      'Proxy-Authorization': 'Basic Zm9vOmJhcg==',
      'Content-Type': 'application/json',
      'X-Custom': 'visible',
      'X-Empty': undefined,
    };

    const result = redactHeaders(input);

    expect(result).toEqual({
      Authorization: '[REDACTED]',
      'X-API-Key': '[REDACTED]',
      Cookie: '[REDACTED]',
      'Set-Cookie': ['[REDACTED]', '[REDACTED]'],
      'Proxy-Authorization': '[REDACTED]',
      'Content-Type': 'application/json',
      'X-Custom': 'visible',
    });
    expect('X-Empty' in result).toBe(false);
  });
});

describe('crypto — HMAC verification', () => {
  const rawBody = Buffer.from('{"event":"invoice.paid","amount":1999}', 'utf8');
  const secret = 'whsec_test_secret_123';

  it('returns null when session has no secret_key or no signature_header', () => {
    expect(
      verifyHmacSignature(
        { secret_key: null, signature_header: 'x-sig', signature_algo: 'sha256' },
        { 'x-sig': 'abc' },
        rawBody,
      ),
    ).toBeNull();
    expect(
      verifyHmacSignature(
        { secret_key: secret, signature_header: null, signature_algo: 'sha256' },
        { 'x-sig': 'abc' },
        rawBody,
      ),
    ).toBeNull();
    expect(
      verifyHmacSignature(
        { secret_key: '', signature_header: 'x-sig', signature_algo: 'sha256' },
        { 'x-sig': 'abc' },
        rawBody,
      ),
    ).toBeNull();
  });

  it('returns 0 when signature header is missing or empty', () => {
    const session = {
      secret_key: secret,
      signature_header: 'X-Hub-Signature-256',
      signature_algo: 'sha256' as const,
    };
    expect(verifyHmacSignature(session, {}, rawBody)).toBe(0);
    expect(verifyHmacSignature(session, { 'x-hub-signature-256': '' }, rawBody)).toBe(0);
    expect(verifyHmacSignature(session, { 'x-hub-signature-256': 'sha256=' }, rawBody)).toBe(0);
  });

  it('verifies valid sha256 hex digest with and without prefix, case-insensitively on header name and hex', () => {
    const hex = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    const session = {
      secret_key: secret,
      signature_header: 'X-Signature-256',
      signature_algo: 'sha256' as const,
    };

    expect(verifyHmacSignature(session, { 'x-signature-256': hex }, rawBody)).toBe(1);
    expect(verifyHmacSignature(session, { 'X-SIGNATURE-256': hex.toUpperCase() }, rawBody)).toBe(1);
    expect(verifyHmacSignature(session, { 'x-signature-256': `sha256=${hex}` }, rawBody)).toBe(1);
    expect(verifyHmacSignature(session, { 'x-signature-256': `SHA256=${hex}` }, rawBody)).toBe(1);
  });

  it('verifies valid sha256 base64 digest with and without prefix', () => {
    const b64 = crypto.createHmac('sha256', secret).update(rawBody).digest('base64');
    const session = {
      secret_key: secret,
      signature_header: 'x-sig',
      signature_algo: 'sha256' as const,
    };

    expect(verifyHmacSignature(session, { 'x-sig': b64 }, rawBody)).toBe(1);
    expect(verifyHmacSignature(session, { 'x-sig': `sha256=${b64}` }, rawBody)).toBe(1);
  });

  it('verifies valid sha1 hex and base64 digests with and without prefix', () => {
    const hex = crypto.createHmac('sha1', secret).update(rawBody).digest('hex');
    const b64 = crypto.createHmac('sha1', secret).update(rawBody).digest('base64');
    const session = {
      secret_key: secret,
      signature_header: 'x-hub-signature',
      signature_algo: 'sha1' as const,
    };

    expect(verifyHmacSignature(session, { 'x-hub-signature': hex }, rawBody)).toBe(1);
    expect(verifyHmacSignature(session, { 'x-hub-signature': `sha1=${hex}` }, rawBody)).toBe(1);
    expect(verifyHmacSignature(session, { 'x-hub-signature': b64 }, rawBody)).toBe(1);
    expect(verifyHmacSignature(session, { 'x-hub-signature': `sha1=${b64}` }, rawBody)).toBe(1);
  });

  it('rejects wrong algorithm prefix, tampered body, and mismatched lengths', () => {
    const sha256Hex = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    const sha1Hex = crypto.createHmac('sha1', secret).update(rawBody).digest('hex');
    const session256 = {
      secret_key: secret,
      signature_header: 'x-sig',
      signature_algo: 'sha256' as const,
    };

    expect(verifyHmacSignature(session256, { 'x-sig': `sha1=${sha1Hex}` }, rawBody)).toBe(0);
    expect(verifyHmacSignature(session256, { 'x-sig': `sha256=${sha256Hex}` }, Buffer.from('tampered'))).toBe(0);
    expect(verifyHmacSignature(session256, { 'x-sig': 'short' }, rawBody)).toBe(0);
    expect(verifyHmacSignature(session256, { 'x-sig': `${sha256Hex}ff` }, rawBody)).toBe(0);
  });

  it('verifies over exact raw bytes including whitespace', () => {
    const spaced = Buffer.from('{ "a": 1 }\n', 'utf8');
    const compact = Buffer.from('{"a":1}', 'utf8');
    const sig = crypto.createHmac('sha256', secret).update(spaced).digest('hex');
    const session = {
      secret_key: secret,
      signature_header: 'x-sig',
      signature_algo: 'sha256' as const,
    };

    expect(verifyHmacSignature(session, { 'x-sig': sig }, spaced)).toBe(1);
    expect(verifyHmacSignature(session, { 'x-sig': sig }, compact)).toBe(0);
  });
});

describe('ssrf — hostname matching', () => {
  it('blocks localhost, *.localhost, *.local, and metadata.google.internal', () => {
    const blocked = [
      'localhost',
      'LOCALHOST',
      'localhost.',
      'sub.localhost',
      'deep.sub.localhost.',
      'printer.local',
      'my-host.LOCAL',
      'metadata.google.internal',
      'METADATA.GOOGLE.INTERNAL.',
    ];
    for (const h of blocked) {
      expect(isBlockedHostname(h), `expected ${h} to be blocked`).toBe(true);
    }
  });

  it('allows normal public hostnames', () => {
    const allowed = [
      'example.com',
      'localhost.example.com',
      'local.example.com',
      'api.webhook.site',
      'metadata.example.com',
    ];
    for (const h of allowed) {
      expect(isBlockedHostname(h), `expected ${h} to be allowed`).toBe(false);
    }
  });
});

describe('ssrf — IPv4, IPv6, and IPv4-mapped IPv6 matching', () => {
  it('blocks private, loopback, link-local, 0.0.0.0/8, and IPv6/mapped equivalents', () => {
    const blocked = [
      '0.0.0.0',
      '0.10.20.30',
      '10.0.0.1',
      '10.255.255.254',
      '127.0.0.1',
      '127.255.255.254',
      '169.254.169.254',
      '169.254.0.1',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.0.1',
      '192.168.255.255',
      '::',
      '0:0:0:0:0:0:0:0',
      '::1',
      '[::1]',
      '0:0:0:0:0:0:0:1',
      'fc00::1',
      'fd12:3456:789a::1',
      'fe80::1',
      'febf::abcd',
      '::ffff:127.0.0.1',
      '::FFFF:127.0.0.1',
      '::ffff:10.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:172.16.0.5',
      '::ffff:192.168.1.10',
      '::ffff:0.0.0.0',
      '::ffff:7f00:1',
      '::ffff:7f00:0001',
      '0:0:0:0:0:ffff:7f00:1',
      '::ffff:a9fe:a9fe',
      '::ffff:c0a8:0101',
    ];
    for (const ip of blocked) {
      expect(isPrivateOrReservedIp(ip), `expected ${ip} to be blocked`).toBe(true);
    }
  });

  it('allows public IPv4, IPv6, and public IPv4-mapped IPv6 addresses', () => {
    const allowed = [
      '1.1.1.1',
      '8.8.8.8',
      '93.184.216.34',
      '172.15.255.255',
      '172.32.0.1',
      '192.169.0.1',
      '169.253.255.255',
      '11.0.0.1',
      '2606:2800:220:1:248:1893:25c8:1946',
      '::ffff:8.8.8.8',
      '::ffff:0808:0808',
    ];
    for (const ip of allowed) {
      expect(isPrivateOrReservedIp(ip), `expected ${ip} to be allowed`).toBe(false);
    }
  });
});

describe('ssrf — validateReplayTarget', () => {
  it('rejects non-http/https schemes and invalid URLs', async () => {
    await expect(
      validateReplayTarget('file:///etc/passwd', { allowPrivateReplay: false }),
    ).rejects.toThrow();
    await expect(
      validateReplayTarget('ftp://example.com/file', { allowPrivateReplay: false }),
    ).rejects.toThrow();
    await expect(
      validateReplayTarget('not-a-url', { allowPrivateReplay: false }),
    ).rejects.toThrow();
  });

  it('blocks blocked hostnames and private literal IPs when allowPrivateReplay is false', async () => {
    for (const target of [
      'http://localhost:8080/hook',
      'http://sub.localhost/hook',
      'http://service.local/hook',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://127.0.0.1:3000/hook',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]:3000/hook',
      'http://[::ffff:127.0.0.1]:3000/hook',
      'http://[::ffff:7f00:1]:3000/hook',
    ]) {
      await expect(
        validateReplayTarget(target, { allowPrivateReplay: false }),
        `expected ${target} to throw SsrfBlockedError`,
      ).rejects.toBeInstanceOf(SsrfBlockedError);
    }
  });

  it('blocks domain names if ANY resolved DNS record is private or empty', async () => {
    const mixedDns: DnsLookupFn = async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ];
    await expect(
      validateReplayTarget('https://rebind.example.com/hook', {
        allowPrivateReplay: false,
        dnsLookup: mixedDns,
      }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);

    const emptyDns: DnsLookupFn = async () => [];
    await expect(
      validateReplayTarget('https://empty.example.com/hook', {
        allowPrivateReplay: false,
        dnsLookup: emptyDns,
      }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('returns pinned address and family for public DNS targets', async () => {
    const publicDns: DnsLookupFn = async () => [
      { address: '93.184.216.34', family: 4 },
    ];
    const res = await validateReplayTarget('https://example.com/hook?a=1', {
      allowPrivateReplay: false,
      dnsLookup: publicDns,
    });
    expect(res.url.href).toBe('https://example.com/hook?a=1');
    expect(res.pinnedAddress).toBe('93.184.216.34');
    expect(res.family).toBe(4);
  });

  it('allows private targets when allowPrivateReplay is true', async () => {
    const res = await validateReplayTarget('http://127.0.0.1:9999/hook', {
      allowPrivateReplay: true,
    });
    expect(res.pinnedAddress).toBe('127.0.0.1');
    expect(res.family).toBe(4);
  });
});
