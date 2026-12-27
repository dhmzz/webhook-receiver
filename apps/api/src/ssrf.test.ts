import { describe, it, expect } from 'vitest';
import {
  SsrfBlockedError,
  isBlockedHostname,
  isPrivateOrReservedIp,
  validateReplayTarget,
  type DnsLookupFn,
} from './ssrf.js';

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
