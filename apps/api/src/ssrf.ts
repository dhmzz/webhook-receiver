import dns from 'node:dns';
import net from 'node:net';

export class SsrfBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SsrfBlockedError';
  }
}

export type DnsLookupFn = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<Array<{ address: string; family: number }>>;

function normalizeHost(hostname: string): string {
  return hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
}

export function isBlockedHostname(hostname: string): boolean {
  const host = normalizeHost(hostname);
  if (!host) return true;
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === 'metadata.google.internal'
  );
}

function isPrivateOrReservedIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  if (
    a < 0 || a > 255 ||
    b < 0 || b > 255 ||
    c < 0 || c > 255 ||
    d < 0 || d > 255
  ) {
    return true;
  }
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a >= 224) return true; // multicast & reserved (224.0.0.0/4, 240.0.0.0/4)
  return false;
}

function expandIpv6Groups(ip: string): number[] | null {
  const [headPart, tailPart] = ip.split('::');
  if (ip.split('::').length > 2) return null;

  const parseSegmentList = (segment: string): number[] | null => {
    if (!segment) return [];
    const tokens = segment.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const octets = token.split('.').map(Number);
        if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
          return null;
        }
        out.push((octets[0] << 8) | octets[1]);
        out.push((octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(token)) return null;
        out.push(Number.parseInt(token, 16));
      }
    }
    return out;
  };

  if (tailPart === undefined) {
    const groups = parseSegmentList(headPart);
    return groups && groups.length === 8 ? groups : null;
  }

  const head = parseSegmentList(headPart);
  const tail = parseSegmentList(tailPart);
  if (!head || !tail) return null;
  const missing = 8 - (head.length + tail.length);
  if (missing < 1) return null;
  return [...head, ...Array<number>(missing).fill(0), ...tail];
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const cleaned = ip.trim().replace(/^\[|\]$/g, '').split('%')[0];
  const version = net.isIP(cleaned);

  if (version === 4) {
    const [a, b, c, d] = cleaned.split('.').map(Number);
    return isPrivateOrReservedIpv4Octets(a, b, c, d);
  }

  if (version === 6) {
    const groups = expandIpv6Groups(cleaned);
    if (!groups) return true;

    const allZero = groups.every((g) => g === 0);
    if (allZero) return true; // ::

    const isLoopback = groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1;
    if (isLoopback) return true; // ::1

    if ((groups[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((groups[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((groups[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast

    // IPv4-mapped IPv6 ::ffff:0:0/96 (both dotted and hex forms)
    const isIpv4Mapped =
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0xffff;
    if (isIpv4Mapped) {
      const a = (groups[6] >> 8) & 0xff;
      const b = groups[6] & 0xff;
      const c = (groups[7] >> 8) & 0xff;
      const d = groups[7] & 0xff;
      return isPrivateOrReservedIpv4Octets(a, b, c, d);
    }

    return false;
  }

  return true;
}

const defaultDnsLookup: DnsLookupFn = (hostname, options) =>
  dns.promises.lookup(hostname, options);

export async function validateReplayTarget(
  rawUrl: string,
  options: { allowPrivateReplay: boolean; dnsLookup?: DnsLookupFn },
): Promise<{ url: URL; pinnedAddress: string; family: 4 | 6 }> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('Invalid target URL');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Unsupported replay URL scheme: ${url.protocol}`);
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (!options.allowPrivateReplay && isBlockedHostname(hostname)) {
    throw new SsrfBlockedError(`Replay target hostname is blocked: ${hostname}`);
  }

  const ipVersion = net.isIP(hostname);
  if (ipVersion === 4 || ipVersion === 6) {
    if (!options.allowPrivateReplay && isPrivateOrReservedIp(hostname)) {
      throw new SsrfBlockedError(`Replay target IP address is blocked: ${hostname}`);
    }
    return { url, pinnedAddress: hostname, family: ipVersion };
  }

  const lookup = options.dnsLookup ?? defaultDnsLookup;
  const records = await lookup(hostname, { all: true, verbatim: true });
  if (!records || records.length === 0) {
    throw new SsrfBlockedError(`DNS lookup returned no addresses for ${hostname}`);
  }

  if (!options.allowPrivateReplay) {
    for (const record of records) {
      if (isPrivateOrReservedIp(record.address)) {
        throw new SsrfBlockedError(
          `Replay target resolved to a blocked IP address: ${record.address}`,
        );
      }
    }
  }

  const first = records[0];
  const family: 4 | 6 = first.family === 6 ? 6 : 4;
  return { url, pinnedAddress: first.address, family };
}
