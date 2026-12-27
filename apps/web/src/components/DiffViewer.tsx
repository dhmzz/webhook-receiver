'use client';

import { useMemo } from 'react';
import { formatRelativeTime, type EventDetail } from '@/lib/api';
import { computeUnifiedDiff, formatForDiff } from '@/lib/diff';

interface DiffViewerProps {
  currentEvent: EventDetail;
  previousEvent: EventDetail | null;
  hasPreviousEvent: boolean;
  diffDisabledByFilter?: boolean;
  loadingPrevious: boolean;
  error: string | null;
}

export function DiffViewer({
  currentEvent,
  previousEvent,
  hasPreviousEvent,
  diffDisabledByFilter = false,
  loadingPrevious,
  error,
}: DiffViewerProps) {
  const diffResult = useMemo(() => {
    if (!previousEvent) return null;

    const prevFormatted = formatForDiff(
      previousEvent.body,
      previousEvent.bodyEncoding,
      previousEvent.contentType,
    );
    const currFormatted = formatForDiff(
      currentEvent.body,
      currentEvent.bodyEncoding,
      currentEvent.contentType,
    );

    if (prevFormatted === null || currFormatted === null) {
      return { kind: 'binary' as const };
    }

    const lines = computeUnifiedDiff(prevFormatted, currFormatted);
    let additions = 0;
    let removals = 0;
    for (const line of lines) {
      if (line.type === 'add') additions++;
      if (line.type === 'remove') removals++;
    }

    return {
      kind: 'diff' as const,
      lines,
      additions,
      removals,
    };
  }, [currentEvent, previousEvent]);

  if (diffDisabledByFilter) {
    return (
      <div className="p-6 font-mono text-xs text-zinc-500">
        Clear the search filter to compare against the immediately older event in this session.
      </div>
    );
  }

  if (!hasPreviousEvent) {
    return (
      <div className="p-6 font-mono text-xs text-zinc-500">
        Oldest captured event in this session — no earlier event to diff against.
      </div>
    );
  }

  if (loadingPrevious) {
    return (
      <div className="p-6 font-mono text-xs text-zinc-500">
        Loading previous event for comparison...
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-6 font-mono text-xs text-rose-400">
        Failed to load previous event: {error}
      </div>
    );
  }

  if (!diffResult || !previousEvent) {
    return null;
  }

  if (diffResult.kind === 'binary') {
    return (
      <div className="p-6 font-mono text-xs text-zinc-500">
        Diff unavailable because one or both payloads are binary (base64).
      </div>
    );
  }

  return (
    <div className="p-4 space-y-3">
      <div className="flex items-center justify-between gap-2 font-mono text-xs text-zinc-400 border-b border-zinc-800 pb-2">
        <span className="truncate">
          Comparing vs {previousEvent.method.toUpperCase()} {previousEvent.id}{' '}
          <span className="text-zinc-600">
            ({formatRelativeTime(previousEvent.createdAt)} ago)
          </span>
        </span>
        <span className="shrink-0 tabular-nums flex items-center gap-2">
          <span className="text-emerald-400">+{diffResult.additions}</span>
          <span className="text-rose-400">-{diffResult.removals}</span>
        </span>
      </div>

      {diffResult.additions === 0 && diffResult.removals === 0 ? (
        <div className="font-mono text-xs text-zinc-500 pb-1">
          Bodies are identical.
        </div>
      ) : null}

      <div className="border border-zinc-800 rounded bg-zinc-900/40 overflow-x-auto">
        <table className="w-full border-collapse font-mono text-xs leading-5">
          <tbody>
            {diffResult.lines.map((line, idx) => {
              const rowClass =
                line.type === 'add'
                  ? 'bg-emerald-500/10 text-emerald-200'
                  : line.type === 'remove'
                    ? 'bg-rose-500/10 text-rose-200'
                    : 'text-zinc-300';
              const marker =
                line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' ';
              const markerClass =
                line.type === 'add'
                  ? 'text-emerald-400'
                  : line.type === 'remove'
                    ? 'text-rose-400'
                    : 'text-zinc-600';

              return (
                <tr key={idx} className={rowClass}>
                  <td className="w-10 select-none text-right pr-2 pl-2 text-zinc-600 tabular-nums border-r border-zinc-800/70">
                    {line.oldLine ?? ''}
                  </td>
                  <td className="w-10 select-none text-right pr-2 pl-2 text-zinc-600 tabular-nums border-r border-zinc-800/70">
                    {line.newLine ?? ''}
                  </td>
                  <td
                    className={`w-5 select-none text-center ${markerClass}`}
                  >
                    {marker}
                  </td>
                  <td className="pr-3 whitespace-pre">{line.text || ' '}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
