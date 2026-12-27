'use client';

import { RefreshCw, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import {
  updateSession,
  type SessionConfig,
  type SignatureAlgo,
} from '@/lib/api';

interface SettingsDrawerProps {
  session: SessionConfig;
  onClose: () => void;
  onSessionUpdated: (updated: SessionConfig) => void;
  onCreateNewSession: () => Promise<void>;
}

export function SettingsDrawer({
  session,
  onClose,
  onSessionUpdated,
  onCreateNewSession,
}: SettingsDrawerProps) {
  const [secretKey, setSecretKey] = useState('');
  const [signatureHeader, setSignatureHeader] = useState(
    session.signatureHeader ?? '',
  );
  const [signatureAlgo, setSignatureAlgo] = useState<SignatureAlgo>(
    session.signatureAlgo ?? 'sha256',
  );
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [feedback, setFeedback] = useState<{
    kind: 'ok' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    setSignatureHeader(session.signatureHeader ?? '');
    setSignatureAlgo(session.signatureAlgo ?? 'sha256');
    setSecretKey('');
  }, [session.id, session.signatureHeader, session.signatureAlgo]);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);

    try {
      const payload: {
        secretKey?: string | null;
        signatureHeader?: string | null;
        signatureAlgo?: SignatureAlgo;
      } = {
        signatureHeader: signatureHeader.trim() || null,
        signatureAlgo,
      };
      if (secretKey.trim().length > 0) {
        payload.secretKey = secretKey.trim();
      }
      const updated = await updateSession(session.id, payload);
      setSecretKey('');
      onSessionUpdated(updated);
      setFeedback({ kind: 'ok', text: 'HMAC settings saved.' });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to save settings.',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleClearSecret() {
    setSaving(true);
    setFeedback(null);
    try {
      const updated = await updateSession(session.id, { secretKey: null });
      setSecretKey('');
      onSessionUpdated(updated);
      setFeedback({ kind: 'ok', text: 'Secret key cleared.' });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to clear secret.',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleNewSession() {
    setCreating(true);
    setFeedback(null);
    try {
      await onCreateNewSession();
      onClose();
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to create session.',
      });
    } finally {
      setCreating(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex justify-end"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-drawer-title"
    >
      <div
        className="w-full max-w-md h-full bg-[#0e0e12] border-l border-zinc-800 flex flex-col shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="h-12 px-4 border-b border-zinc-800 flex items-center justify-between shrink-0">
          <h2 id="settings-drawer-title" className="text-sm font-medium text-zinc-100">
            Session Settings
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings drawer"
            className="text-zinc-500 hover:text-zinc-200 transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-6">
          <section className="space-y-2">
            <h3 className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
              Active Session
            </h3>
            <div className="p-2.5 bg-zinc-950 border border-zinc-800 rounded font-mono text-xs text-zinc-300 break-all">
              {session.id}
            </div>
            <div className="flex items-center justify-between font-mono text-[11px] text-zinc-500">
              <span>HMAC Secret Status</span>
              <span className={session.hasSecretKey ? 'text-emerald-400' : 'text-zinc-400'}>
                {session.hasSecretKey ? 'configured' : 'not configured'}
              </span>
            </div>
          </section>

          <form onSubmit={handleSave} className="space-y-4 border-t border-zinc-800 pt-5">
            <div>
              <h3 className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                HMAC Signature Verification
              </h3>
              <p className="mt-1 text-xs text-zinc-500">
                Verified at ingest time against raw request bytes using timing-safe comparison.
                Existing events are not recomputed. The plaintext secret is never returned by the API.
              </p>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="settings-secret-key"
                className="block font-mono text-[11px] text-zinc-400"
              >
                Secret Key
              </label>
              <input
                id="settings-secret-key"
                type="password"
                autoComplete="off"
                value={secretKey}
                onChange={(e) => setSecretKey(e.target.value)}
                placeholder={
                  session.hasSecretKey
                    ? 'Leave blank to keep existing secret'
                    : 'Enter shared HMAC secret'
                }
                className="w-full h-9 px-3 bg-zinc-950 border border-zinc-800 focus:border-zinc-600 rounded font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="settings-sig-header"
                className="block font-mono text-[11px] text-zinc-400"
              >
                Signature Header
              </label>
              <input
                id="settings-sig-header"
                type="text"
                value={signatureHeader}
                onChange={(e) => setSignatureHeader(e.target.value)}
                placeholder="x-hub-signature-256"
                className="w-full h-9 px-3 bg-zinc-950 border border-zinc-800 focus:border-zinc-600 rounded font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="settings-sig-algo"
                className="block font-mono text-[11px] text-zinc-400"
              >
                Algorithm
              </label>
              <select
                id="settings-sig-algo"
                value={signatureAlgo}
                onChange={(e) => setSignatureAlgo(e.target.value as SignatureAlgo)}
                className="w-full h-9 px-3 bg-zinc-950 border border-zinc-800 focus:border-zinc-600 rounded font-mono text-xs text-zinc-100 focus:outline-none"
              >
                <option value="sha256">sha256</option>
                <option value="sha1">sha1</option>
              </select>
            </div>

            {feedback && (
              <p
                className={`font-mono text-xs ${
                  feedback.kind === 'ok' ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {feedback.text}
              </p>
            )}

            <div className="flex items-center gap-2 pt-1">
              <button
                type="submit"
                disabled={saving}
                className="h-8 px-3 bg-zinc-100 hover:bg-white text-zinc-950 rounded text-xs font-medium transition-colors disabled:opacity-50"
              >
                {saving ? 'Saving...' : 'Save settings'}
              </button>
              {session.hasSecretKey && (
                <button
                  type="button"
                  onClick={handleClearSecret}
                  disabled={saving}
                  className="h-8 px-3 bg-transparent hover:bg-zinc-900 border border-zinc-800 hover:border-rose-500/40 text-zinc-300 hover:text-rose-300 rounded text-xs transition-colors disabled:opacity-50"
                >
                  Clear secret
                </button>
              )}
            </div>
          </form>

          <section className="space-y-2.5 border-t border-zinc-800 pt-5">
            <h3 className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
              Session Management
            </h3>
            <p className="text-xs text-zinc-500">
              Generate a brand-new session URL and switch this browser tab to it.
            </p>
            <button
              type="button"
              onClick={handleNewSession}
              disabled={creating}
              className="h-8 px-3 flex items-center gap-1.5 bg-zinc-900 hover:bg-zinc-800 border border-zinc-700/80 rounded text-xs font-medium text-zinc-200 transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${creating ? 'animate-spin' : ''}`} />
              <span>{creating ? 'Creating...' : 'Create new session'}</span>
            </button>
          </section>
        </div>
      </div>
    </div>
  );
}
