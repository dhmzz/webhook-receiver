'use client';

import { ChevronDown, ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import { formatBytes, type EventDetail } from '@/lib/api';

interface BodyViewerProps {
  event: EventDetail;
}

type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

function JsonTreeNode({
  name,
  value,
  depth = 0,
  isLast = true,
}: {
  name?: string;
  value: JsonValue;
  depth?: number;
  isLast?: boolean;
}) {
  const [expanded, setExpanded] = useState(depth < 3);
  const comma = isLast ? '' : ',';

  if (value === null) {
    return (
      <div className="leading-5" style={{ paddingLeft: depth > 0 ? 16 : 0 }}>
        {name !== undefined && <span className="text-sky-300">&quot;{name}&quot;</span>}
        {name !== undefined && <span className="text-zinc-500">: </span>}
        <span className="text-zinc-500">null</span>
        <span className="text-zinc-600">{comma}</span>
      </div>
    );
  }

  if (typeof value === 'boolean') {
    return (
      <div className="leading-5" style={{ paddingLeft: depth > 0 ? 16 : 0 }}>
        {name !== undefined && <span className="text-sky-300">&quot;{name}&quot;</span>}
        {name !== undefined && <span className="text-zinc-500">: </span>}
        <span className="text-amber-300">{value ? 'true' : 'false'}</span>
        <span className="text-zinc-600">{comma}</span>
      </div>
    );
  }

  if (typeof value === 'number') {
    return (
      <div className="leading-5" style={{ paddingLeft: depth > 0 ? 16 : 0 }}>
        {name !== undefined && <span className="text-sky-300">&quot;{name}&quot;</span>}
        {name !== undefined && <span className="text-zinc-500">: </span>}
        <span className="text-violet-300">{String(value)}</span>
        <span className="text-zinc-600">{comma}</span>
      </div>
    );
  }

  if (typeof value === 'string') {
    return (
      <div className="leading-5 break-all" style={{ paddingLeft: depth > 0 ? 16 : 0 }}>
        {name !== undefined && <span className="text-sky-300">&quot;{name}&quot;</span>}
        {name !== undefined && <span className="text-zinc-500">: </span>}
        <span className="text-emerald-300">&quot;{value}&quot;</span>
        <span className="text-zinc-600">{comma}</span>
      </div>
    );
  }

  const isArray = Array.isArray(value);
  const entries: Array<[string | undefined, JsonValue]> = isArray
    ? value.map((v, idx) => [undefined, v])
    : Object.entries(value);
  const openBracket = isArray ? '[' : '{';
  const closeBracket = isArray ? ']' : '}';

  if (entries.length === 0) {
    return (
      <div className="leading-5" style={{ paddingLeft: depth > 0 ? 16 : 0 }}>
        {name !== undefined && <span className="text-sky-300">&quot;{name}&quot;</span>}
        {name !== undefined && <span className="text-zinc-500">: </span>}
        <span className="text-zinc-400">
          {openBracket}
          {closeBracket}
        </span>
        <span className="text-zinc-600">{comma}</span>
      </div>
    );
  }

  return (
    <div style={{ paddingLeft: depth > 0 ? 16 : 0 }}>
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex items-center gap-0.5 leading-5 text-left hover:bg-zinc-900/70 rounded px-0.5 -ml-4"
      >
        {expanded ? (
          <ChevronDown className="h-3 w-3 text-zinc-500 shrink-0" />
        ) : (
          <ChevronRight className="h-3 w-3 text-zinc-500 shrink-0" />
        )}
        {name !== undefined && <span className="text-sky-300">&quot;{name}&quot;</span>}
        {name !== undefined && <span className="text-zinc-500">: </span>}
        <span className="text-zinc-400">
          {openBracket}
          {!expanded && (
            <span className="text-zinc-600">
              {' '}
              {entries.length} {entries.length === 1 ? 'item' : 'items'}{' '}
              {closeBracket}
              {comma}
            </span>
          )}
        </span>
      </button>
      {expanded && (
        <>
          <div className="border-l border-zinc-800/70 ml-0.5 pl-1">
            {entries.map(([key, child], idx) => (
              <JsonTreeNode
                key={key ?? String(idx)}
                name={key}
                value={child}
                depth={depth + 1}
                isLast={idx === entries.length - 1}
              />
            ))}
          </div>
          <div className="leading-5 text-zinc-400">
            {closeBracket}
            <span className="text-zinc-600">{comma}</span>
          </div>
        </>
      )}
    </div>
  );
}

export function BodyViewer({ event }: BodyViewerProps) {
  const [jsonMode, setJsonMode] = useState<'pretty' | 'tree'>('pretty');
  const [formMode, setFormMode] = useState<'table' | 'raw'>('table');

  const contentType = (event.contentType ?? '').toLowerCase();

  const parsed = useMemo(() => {
    if (event.bodyEncoding === 'base64') {
      return { kind: 'binary' as const };
    }

    if (event.body.length === 0) {
      return { kind: 'empty' as const };
    }

    if (contentType.includes('application/x-www-form-urlencoded')) {
      const pairs = Array.from(new URLSearchParams(event.body).entries());
      return { kind: 'form' as const, pairs };
    }

    const trimmed = event.body.trim();
    const declaresJson = contentType.includes('json');
    const looksJson =
      declaresJson || trimmed.startsWith('{') || trimmed.startsWith('[');

    if (looksJson) {
      try {
        const value = JSON.parse(event.body) as JsonValue;
        const pretty = JSON.stringify(value, null, 2);
        return { kind: 'json' as const, value, pretty };
      } catch {
        return {
          kind: 'text' as const,
          invalidJsonFallback: declaresJson,
        };
      }
    }

    return { kind: 'text' as const, invalidJsonFallback: false };
  }, [contentType, event.body, event.bodyEncoding]);

  if (parsed.kind === 'binary') {
    return (
      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between font-mono text-xs text-zinc-400 border-b border-zinc-800 pb-2">
          <span>Binary payload ({contentType || 'application/octet-stream'})</span>
          <span className="tabular-nums">{formatBytes(event.sizeBytes)} · base64</span>
        </div>
        <pre className="p-3 bg-zinc-900/60 border border-zinc-800 rounded font-mono text-xs text-zinc-300 whitespace-pre-wrap break-all leading-5">
          {event.body}
        </pre>
      </div>
    );
  }

  if (parsed.kind === 'empty') {
    return (
      <div className="p-6 font-mono text-xs text-zinc-500">
        (empty body · 0 B)
      </div>
    );
  }

  if (parsed.kind === 'form') {
    return (
      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between border-b border-zinc-800 pb-2">
          <span className="font-mono text-xs text-zinc-400">
            application/x-www-form-urlencoded · {parsed.pairs.length}{' '}
            {parsed.pairs.length === 1 ? 'field' : 'fields'}
          </span>
          <div className="flex items-center gap-1 font-mono text-[11px]">
            <button
              type="button"
              onClick={() => setFormMode('table')}
              className={`px-2 py-0.5 rounded border transition-colors ${
                formMode === 'table'
                  ? 'bg-zinc-800 border-zinc-700 text-zinc-100'
                  : 'border-transparent text-zinc-500 hover:text-zinc-300'
              }`}
            >
              Table
            </button>
            <button
              type="button"
              onClick={() => setFormMode('raw')}
              className={`px-2 py-0.5 rounded border transition-colors ${
                formMode === 'raw'
                  ? 'bg-zinc-800 border-zinc-700 text-zinc-100'
                  : 'border-transparent text-zinc-500 hover:text-zinc-300'
              }`}
            >
              Raw
            </button>
          </div>
        </div>

        {formMode === 'table' ? (
          <div className="border border-zinc-800 rounded overflow-hidden">
            <table className="w-full border-collapse font-mono text-xs">
              <thead>
                <tr className="bg-zinc-900/70 border-b border-zinc-800 text-left text-zinc-500">
                  <th className="px-3 py-1.5 font-medium w-1/3">Key</th>
                  <th className="px-3 py-1.5 font-medium">Value</th>
                </tr>
              </thead>
              <tbody>
                {parsed.pairs.map(([k, v], idx) => (
                  <tr
                    key={`${k}-${idx}`}
                    className="border-b last:border-b-0 border-zinc-800/70"
                  >
                    <td className="px-3 py-1.5 text-sky-300 align-top break-all">
                      {k}
                    </td>
                    <td className="px-3 py-1.5 text-zinc-200 align-top break-all">
                      {v}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <pre className="p-3 bg-zinc-900/60 border border-zinc-800 rounded font-mono text-xs text-zinc-200 whitespace-pre-wrap break-all leading-5">
            {event.body}
          </pre>
        )}
      </div>
    );
  }

  if (parsed.kind === 'json') {
    return (
      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between border-b border-zinc-800 pb-2">
          <span className="font-mono text-xs text-zinc-400">
            {event.contentType || 'application/json'}
          </span>
          <div className="flex items-center gap-1 font-mono text-[11px]">
            <button
              type="button"
              onClick={() => setJsonMode('pretty')}
              className={`px-2 py-0.5 rounded border transition-colors ${
                jsonMode === 'pretty'
                  ? 'bg-zinc-800 border-zinc-700 text-zinc-100'
                  : 'border-transparent text-zinc-500 hover:text-zinc-300'
              }`}
            >
              Pretty
            </button>
            <button
              type="button"
              onClick={() => setJsonMode('tree')}
              className={`px-2 py-0.5 rounded border transition-colors ${
                jsonMode === 'tree'
                  ? 'bg-zinc-800 border-zinc-700 text-zinc-100'
                  : 'border-transparent text-zinc-500 hover:text-zinc-300'
              }`}
            >
              Tree
            </button>
          </div>
        </div>

        {jsonMode === 'pretty' ? (
          <pre className="p-3 bg-zinc-900/60 border border-zinc-800 rounded font-mono text-xs text-zinc-200 whitespace-pre overflow-x-auto leading-5">
            {parsed.pretty}
          </pre>
        ) : (
          <div className="p-3 pl-6 bg-zinc-900/60 border border-zinc-800 rounded font-mono text-xs text-zinc-200 overflow-x-auto">
            <JsonTreeNode value={parsed.value} />
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="p-4 space-y-2">
      {parsed.invalidJsonFallback && (
        <div className="font-mono text-[11px] text-amber-400/90 border-b border-zinc-800 pb-2">
          Invalid JSON payload — showing raw UTF-8 text.
        </div>
      )}
      <pre className="p-3 bg-zinc-900/60 border border-zinc-800 rounded font-mono text-xs text-zinc-200 whitespace-pre-wrap break-words leading-5 overflow-x-auto">
        {event.body}
      </pre>
    </div>
  );
}
