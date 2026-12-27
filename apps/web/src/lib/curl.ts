import {
  formatQueryString,
  getApiBase,
  REDACTED_HEADERS,
  type EventDetail,
} from './api';

const HOP_BY_HOP_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'te',
  'trailer',
  'upgrade',
]);

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function buildCurlCommand(event: EventDetail, baseUrl?: string): string {
  const origin = (baseUrl ?? getApiBase()).replace(/\/+$/, '');
  const path = event.path.startsWith('/') ? event.path : `/${event.path}`;
  const queryString = formatQueryString(event.query ?? {});
  const url = `${origin}${path}${queryString}`;
  const method = event.method.toUpperCase();

  const lines: string[] = [`curl -X ${method} ${shellQuote(url)}`];

  for (const [rawKey, rawValue] of Object.entries(event.headers ?? {})) {
    if (rawValue === undefined) continue;
    const lowerKey = rawKey.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lowerKey)) continue;

    if (REDACTED_HEADERS.has(lowerKey)) {
      lines.push(`  -H ${shellQuote(`${rawKey}: [REDACTED]`)}`);
      continue;
    }

    const values = Array.isArray(rawValue) ? rawValue : [rawValue];
    for (const v of values) {
      lines.push(`  -H ${shellQuote(`${rawKey}: ${v}`)}`);
    }
  }

  const canHaveBody = method !== 'GET' && method !== 'HEAD';
  if (canHaveBody && event.bodyEncoding === 'base64' && event.sizeBytes > 0) {
    lines.push(
      `  # binary payload omitted (${event.sizeBytes} bytes, base64 encoded)`,
    );
  } else if (canHaveBody && event.body.length > 0) {
    lines.push(`  --data-raw ${shellQuote(event.body)}`);
  }

  if (lines.length === 1) {
    return lines[0];
  }

  return lines
    .map((line, index) => {
      if (index === lines.length - 1 || line.trimStart().startsWith('#')) {
        return line;
      }
      const nextIsComment = lines[index + 1]?.trimStart().startsWith('#');
      return nextIsComment ? line : `${line} \\`;
    })
    .join('\n');
}
