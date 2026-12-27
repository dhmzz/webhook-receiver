'use client';

import { AlertTriangle, Send, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { replayEvent, type EventDetail, type ReplayResponse } from '@/lib/api';

interface ReplayModalProps {
  event: EventDetail;
  onClose: () => void;
}

function statusColorClass(status: number): string {
  if (status >= 200 && status < 300) return 'text-emerald-400';
  if (status >= 300 && status < 400) return 'text-sky-400';
  if (status >= 400 && status < 500) return 'text-amber-400';
  return 'text-rose-400';
}

export function ReplayModal({ event, onClose }: ReplayModalProps) {
  const [targetUrl, setTargetUrl] = useState('');
  const [forwardHeaders, setForwardHeaders] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ReplayResponse | null>(null);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = targetUrl.trim();
    if (!trimmed) {
      setError('Enter a target http:// or https:// URL.');
      return;
    }

    setSubmitting(true);
    setError(null);
    setResult(null);
    try {
      const response = await replayEvent(event.id, {
        targetUrl: trimmed,
        forwardHeaders,
      });
      setResult(response);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Replay request failed.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="replay-modal-title"
    >
      <div
        className="w-full max-w-2xl max-h-[85vh] flex flex-col bg-[#0e0e12] border border-zinc-800 rounded-md shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="h-11 px-4 border-b border-zinc-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <h2 id="replay-modal-title" className="text-sm font-medium text-zinc-100">
              Replay Event
            </h2>
            <span className="font-mono text-xs text-zinc-500 truncate">
              {event.method.toUpperCase()} {event.id}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close replay modal"
            className="text-zinc-500 hover:text-zinc-200 transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-3 border-b border-zinc-800 shrink-0">
          <div>
            <label
              htmlFor="replay-target-url"
              className="block font-mono text-[11px] text-zinc-400 mb-1"
            >
              Target URL (http / https)
            </label>
            <input
              id="replay-target-url"
              type="url"
              required
              autoFocus
              value={targetUrl}
              onChange={(e) => setTargetUrl(e.target.value)}
              placeholder="https://example.com/webhooks"
              className="w-full h-9 px-3 bg-zinc-950 border border-zinc-800 focus:border-zinc-600 rounded font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none"
            />
            <p className="mt-1 text-[11px] text-zinc-500">
              Sent strictly to this URL with original method and raw body (omitted for GET/HEAD).
              Private/loopback hosts are blocked unless ALLOW_PRIVATE_REPLAY=true.
            </p>
          </div>

          <div className="flex items-center justify-between gap-4 pt-1">
            <label className="flex items-center gap-2 cursor-pointer select-none text-xs text-zinc-300">
              <input
                type="checkbox"
                checked={forwardHeaders}
                onChange={(e) => setForwardHeaders(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-900 accent-emerald-500"
              />
              <span>Forward original headers (including stored sensitive headers)</span>
            </label>

            <button
              type="submit"
              disabled={submitting}
              className="h-8 px-3 shrink-0 flex items-center gap-1.5 bg-zinc-100 hover:bg-white text-zinc-950 rounded text-xs font-medium transition-colors disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              <span>{submitting ? 'Sending...' : 'Send Replay'}</span>
            </button>
          </div>

          {error && (
            <div className="flex items-start gap-2 px-3 py-2 bg-rose-500/10 border border-rose-500/30 rounded text-xs font-mono text-rose-300">
              <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
              <span className="break-words">{error}</span>
            </div>
          )}
        </form>

        <div className="flex-1 min-h-0 overflow-y-auto p-4">
          {!result && !error && !submitting && (
            <p className="font-mono text-xs text-zinc-600">
              Response status, latency, headers, and snippet (up to 64 KB) will appear here.
            </p>
          )}

          {submitting && (
            <p className="font-mono text-xs text-zinc-400">
              Dispatching replay request...
            </p>
          )}

          {result && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3 font-mono text-xs border-b border-zinc-800 pb-2">
                <div className="flex items-center gap-2">
                  <span className={`font-semibold tabular-nums ${statusColorClass(result.status)}`}>
                    {result.status}
                  </span>
                  <span className="text-zinc-300">{result.statusText || 'Response'}</span>
                </div>
                <span className="text-zinc-500 tabular-nums">{result.latencyMs} ms</span>
              </div>

              {result.truncated && (
                <div className="px-2.5 py-1.5 bg-amber-500/10 border border-amber-500/30 rounded font-mono text-[11px] text-amber-300">
                  Response body truncated at 64 KB.
                </div>
              )}

              <div>
                <h3 className="font-mono text-[11px] text-zinc-500 mb-1.5">
                  Response Headers
                </h3>
                <div className="border border-zinc-800 rounded overflow-hidden">
                  <table className="w-full border-collapse font-mono text-xs">
                    <tbody>
                      {Object.entries(result.headers ?? {}).map(([key, value]) => (
                        <tr key={key} className="border-b last:border-b-0 border-zinc-800/70">
                          <td className="px-2.5 py-1 text-zinc-400 w-1/3 align-top break-all">
                            {key}
                          </td>
                          <td className="px-2.5 py-1 text-zinc-200 align-top break-all">
                            {Array.isArray(value) ? value.join(', ') : String(value ?? '')}
                          </td>
                        </tr>
                      ))}
                      {Object.keys(result.headers ?? {}).length === 0 && (
                        <tr>
                          <td className="px-2.5 py-1.5 text-zinc-600">No headers returned.</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div>
                <h3 className="font-mono text-[11px] text-zinc-500 mb-1.5">
                  Body Snippet
                </h3>
                <pre className="p-3 bg-zinc-950 border border-zinc-800 rounded font-mono text-xs text-zinc-200 whitespace-pre-wrap break-all leading-5 max-h-64 overflow-y-auto">
                  {result.bodySnippet || '(empty response body)'}
                </pre>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
