import crypto from 'node:crypto';
import type { SessionRow } from './db.js';

export const REDACTED_HEADERS = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'proxy-authorization',
]);

export const REDACTED_VALUE = '[REDACTED]';

export function redactHeaders(
  headers: Record<string, string | string[] | undefined>,
): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    if (REDACTED_HEADERS.has(key.toLowerCase())) {
      result[key] = Array.isArray(value)
        ? value.map(() => REDACTED_VALUE)
        : REDACTED_VALUE;
    } else {
      result[key] = value;
    }
  }
  return result;
}

function getHeaderCaseInsensitive(
  headers: Record<string, string | string[] | undefined>,
  targetName: string,
): string | undefined {
  const lower = targetName.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) {
      if (Array.isArray(value)) return value[0];
      return value;
    }
  }
  return undefined;
}

export function verifyHmacSignature(
  session: Pick<SessionRow, 'secret_key' | 'signature_header' | 'signature_algo'>,
  headers: Record<string, string | string[] | undefined>,
  rawBody: Buffer,
): number | null {
  if (!session.secret_key || !session.signature_header) {
    return null;
  }

  const rawHeader = getHeaderCaseInsensitive(headers, session.signature_header)?.trim();
  if (!rawHeader) {
    return 0;
  }

  const algo = session.signature_algo === 'sha1' ? 'sha1' : 'sha256';
  const prefix = `${algo}=`;
  const candidate = rawHeader.toLowerCase().startsWith(prefix)
    ? rawHeader.slice(prefix.length).trim()
    : rawHeader;

  if (!candidate) {
    return 0;
  }

  const expectedDigest = crypto.createHmac(algo, session.secret_key).update(rawBody).digest();

  const expectedHex = Buffer.from(expectedDigest.toString('hex'), 'utf8');
  const candidateHex = Buffer.from(candidate.toLowerCase(), 'utf8');
  if (
    candidateHex.byteLength === expectedHex.byteLength &&
    crypto.timingSafeEqual(candidateHex, expectedHex)
  ) {
    return 1;
  }

  const expectedBase64 = Buffer.from(expectedDigest.toString('base64'), 'utf8');
  const candidateBase64 = Buffer.from(candidate, 'utf8');
  if (
    candidateBase64.byteLength === expectedBase64.byteLength &&
    crypto.timingSafeEqual(candidateBase64, expectedBase64)
  ) {
    return 1;
  }

  return 0;
}
