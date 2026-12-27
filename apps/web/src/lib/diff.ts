export interface DiffLine {
  type: 'same' | 'add' | 'remove';
  text: string;
  oldLine: number | null;
  newLine: number | null;
}

const MAX_LCS_CELLS = 4_000_000;

export function formatForDiff(
  body: string,
  bodyEncoding: 'utf8' | 'base64',
  contentType: string | null,
): string | null {
  if (bodyEncoding === 'base64') {
    return null;
  }

  const trimmed = body.trim();
  if (trimmed.length === 0) {
    return '';
  }

  const looksJson =
    (contentType?.toLowerCase().includes('json') ?? false) ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[');

  if (looksJson) {
    try {
      const parsed = JSON.parse(body);
      return JSON.stringify(parsed, null, 2);
    } catch {
      return body;
    }
  }

  return body;
}

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  return text.replace(/\r\n/g, '\n').split('\n');
}

export function computeUnifiedDiff(
  prevText: string,
  currText: string,
): DiffLine[] {
  const prev = splitLines(prevText);
  const curr = splitLines(currText);
  const m = prev.length;
  const n = curr.length;

  if (m === 0 && n === 0) return [];
  if (m === 0) {
    return curr.map((text, idx) => ({
      type: 'add',
      text,
      oldLine: null,
      newLine: idx + 1,
    }));
  }
  if (n === 0) {
    return prev.map((text, idx) => ({
      type: 'remove',
      text,
      oldLine: idx + 1,
      newLine: null,
    }));
  }

  // Trim shared prefix and suffix to keep DP matrix minimal.
  let prefix = 0;
  while (prefix < m && prefix < n && prev[prefix] === curr[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < m - prefix &&
    suffix < n - prefix &&
    prev[m - 1 - suffix] === curr[n - 1 - suffix]
  ) {
    suffix++;
  }

  const result: DiffLine[] = [];
  for (let i = 0; i < prefix; i++) {
    result.push({
      type: 'same',
      text: prev[i],
      oldLine: i + 1,
      newLine: i + 1,
    });
  }

  const midM = m - prefix - suffix;
  const midN = n - prefix - suffix;

  if (midM > 0 || midN > 0) {
    if (midM * midN > MAX_LCS_CELLS) {
      for (let i = 0; i < midM; i++) {
        result.push({
          type: 'remove',
          text: prev[prefix + i],
          oldLine: prefix + i + 1,
          newLine: null,
        });
      }
      for (let j = 0; j < midN; j++) {
        result.push({
          type: 'add',
          text: curr[prefix + j],
          oldLine: null,
          newLine: prefix + j + 1,
        });
      }
    } else {
      const cols = midN + 1;
      const dp = new Int32Array((midM + 1) * cols);

      for (let i = midM - 1; i >= 0; i--) {
        for (let j = midN - 1; j >= 0; j--) {
          if (prev[prefix + i] === curr[prefix + j]) {
            dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)] + 1;
          } else {
            const down = dp[(i + 1) * cols + j];
            const right = dp[i * cols + (j + 1)];
            dp[i * cols + j] = down >= right ? down : right;
          }
        }
      }

      let i = 0;
      let j = 0;
      while (i < midM && j < midN) {
        if (prev[prefix + i] === curr[prefix + j]) {
          result.push({
            type: 'same',
            text: prev[prefix + i],
            oldLine: prefix + i + 1,
            newLine: prefix + j + 1,
          });
          i++;
          j++;
        } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
          result.push({
            type: 'remove',
            text: prev[prefix + i],
            oldLine: prefix + i + 1,
            newLine: null,
          });
          i++;
        } else {
          result.push({
            type: 'add',
            text: curr[prefix + j],
            oldLine: null,
            newLine: prefix + j + 1,
          });
          j++;
        }
      }

      while (i < midM) {
        result.push({
          type: 'remove',
          text: prev[prefix + i],
          oldLine: prefix + i + 1,
          newLine: null,
        });
        i++;
      }

      while (j < midN) {
        result.push({
          type: 'add',
          text: curr[prefix + j],
          oldLine: null,
          newLine: prefix + j + 1,
        });
        j++;
      }
    }
  }

  for (let k = 0; k < suffix; k++) {
    result.push({
      type: 'same',
      text: prev[m - suffix + k],
      oldLine: m - suffix + k + 1,
      newLine: n - suffix + k + 1,
    });
  }

  return result;
}
