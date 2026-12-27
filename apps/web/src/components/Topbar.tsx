'use client';

import { Check, Copy, Play, Settings2, Trash2 } from 'lucide-react';
import { useState } from 'react';

export type SseStatus = 'connected' | 'reconnecting' | 'offline';

interface TopbarProps {
  webhookUrl: string | null;
  sseStatus: SseStatus;
  eventCount: number;
  simulating: boolean;
  clearing: boolean;
  hasSecretKey: boolean;
  onSimulate: () => void;
  onClear: () => void;
  onOpenSettings: () => void;
}

const STATUS_DOT: Record<SseStatus, string> = {
  connected: 'bg-emerald-400',
  reconnecting: 'bg-amber-400 animate-pulse',
  offline: 'bg-zinc-500',
};

const STATUS_TITLE: Record<SseStatus, string> = {
  connected: 'Live stream connected',
  reconnecting: 'Reconnecting to live stream',
  offline: 'Live stream offline',
};

export function Topbar({
  webhookUrl,
  sseStatus,
  eventCount,
  simulating,
  clearing,
  hasSecretKey,
  onSimulate,
  onClear,
  onOpenSettings,
}: TopbarProps) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    if (!webhookUrl) return;
    try {
      await navigator.clipboard.writeText(webhookUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard API may be blocked in insecure contexts.
    }
  }

  return (
    <header className="h-12 w-full bg-[#0c0c0f] border-b border-zinc-800 px-3 flex items-center gap-3 select-none">
      <div className="flex items-center gap-2 shrink-0 pr-1">
        <span
          className={`h-2 w-2 rounded-full ${STATUS_DOT[sseStatus]}`}
          title={STATUS_TITLE[sseStatus]}
          aria-label={STATUS_TITLE[sseStatus]}
        />
        <span className="font-mono text-sm font-semibold tracking-tight text-zinc-100">
          wh.catch
        </span>
      </div>

      <div className="h-5 w-px bg-zinc-800 shrink-0" />

      <button
        type="button"
        onClick={handleCopy}
        disabled={!webhookUrl}
        title={webhookUrl ? 'Click to copy webhook URL' : 'Initializing session...'}
        className="group flex-1 min-w-0 max-w-2xl h-8 px-2.5 flex items-center justify-between gap-2 bg-zinc-900/90 hover:bg-zinc-900 border border-zinc-800 hover:border-zinc-700 rounded text-left transition-colors disabled:opacity-50"
      >
        <span className="font-mono text-xs text-zinc-300 truncate">
          {webhookUrl ?? 'initializing session...'}
        </span>
        <span className="shrink-0 flex items-center gap-1 font-mono text-[11px] text-zinc-500 group-hover:text-zinc-300 transition-colors">
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-emerald-400" />
              <span className="text-emerald-400">copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">copy</span>
            </>
          )}
        </span>
      </button>

      <div className="ml-auto flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onSimulate}
          disabled={!webhookUrl || simulating}
          className="h-8 px-2.5 flex items-center gap-1.5 bg-zinc-900 hover:bg-zinc-800 border border-zinc-700/80 hover:border-zinc-600 rounded text-xs font-medium text-zinc-100 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          title="Send a sample JSON webhook to the active session"
        >
          <Play className="h-3.5 w-3.5 text-emerald-400" />
          <span>{simulating ? 'Sending...' : 'Simulate'}</span>
        </button>

        <button
          type="button"
          onClick={onClear}
          disabled={!webhookUrl || eventCount === 0 || clearing}
          className="h-8 px-2.5 flex items-center gap-1.5 bg-transparent hover:bg-zinc-900 border border-zinc-800 hover:border-zinc-700 rounded text-xs font-medium text-zinc-300 hover:text-zinc-100 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          title="Clear all events in this session"
        >
          <Trash2 className="h-3.5 w-3.5 text-zinc-400" />
          <span className="hidden sm:inline">{clearing ? 'Clearing...' : 'Clear'}</span>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          disabled={!webhookUrl}
          className="h-8 px-2.5 flex items-center gap-1.5 bg-transparent hover:bg-zinc-900 border border-zinc-800 hover:border-zinc-700 rounded text-xs font-medium text-zinc-300 hover:text-zinc-100 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          title={hasSecretKey ? 'Settings (HMAC enabled)' : 'Session & HMAC settings'}
        >
          <Settings2 className="h-3.5 w-3.5 text-zinc-400" />
          <span className="hidden sm:inline">Settings</span>
          {hasSecretKey && (
            <span
              className="h-1.5 w-1.5 rounded-full bg-emerald-400"
              aria-label="HMAC secret configured"
            />
          )}
        </button>
      </div>
    </header>
  );
}
