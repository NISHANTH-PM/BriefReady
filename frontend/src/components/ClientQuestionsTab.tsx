import React, { useMemo } from 'react';
import { Check, Copy, Mail, MessageSquare, Reply, Smartphone } from 'lucide-react';
import { deriveFallbackQuestions, mapBackendQuestions, questionContextLines } from '../api/backendView';
import type { QuestionItem, QuestionStatus } from '../types/api';
import type { BlockerLevel, BriefItem, MessageTone } from '../types/brief';
import { StatusBadge } from './StatusBadge';

interface ClientQuestionsTabProps {
  items: BriefItem[];
  /** Backend-generated questions; when present they are the source of truth. */
  questions?: QuestionItem[] | null;
  /** Per-question selection for the client message (`false` deselects; anything else selects). */
  selections: Record<string, boolean>;
  onToggleQuestion: (id: string) => void;
  onSelectAllQuestions: () => void;
  onClearAllQuestions: () => void;
  /** The questions message composed from the currently selected questions, shown as a preview. */
  previewText: string;
  previewTone: MessageTone;
  onCopyText: (text: string, key: string) => void;
  /** Share the questions message through a deep link (each receives the exact message text). */
  onShareWhatsApp: (message: string) => void;
  onShareSms: (message: string) => void;
  onShareEmail: (message: string) => void;
  onOpenReplyMerger?: () => void;
  copiedKey: string | null;
  /**
   * True when accepted reply changes exist. The questions come from the original analysis and
   * cannot be regenerated locally, so they are labelled rather than presented as fresh.
   */
  analysisStale?: boolean;
  /** Questions linked to a requirement changed by an accepted reply. */
  affectedIds?: string[];
}

interface QuestionRow {
  id: string;
  text: string;
  blocker: BlockerLevel;
  badge: React.ReactNode;
  /** Independent backend context lines (rationale and/or supporting quote). */
  contextLines: string[];
}

const QUESTION_STATUS_CONFIG: Record<
  QuestionStatus,
  { label: string; fg: string; bg: string; border: string }
> = {
  open: {
    label: 'Open',
    fg: 'var(--status-unclear-fg)',
    bg: 'var(--status-unclear-bg)',
    border: 'var(--status-unclear-border)',
  },
  answered: {
    label: 'Answered',
    fg: 'var(--status-confirmed-fg)',
    bg: 'var(--status-confirmed-bg)',
    border: 'var(--status-confirmed-border)',
  },
  dismissed: {
    label: 'Dismissed',
    fg: 'var(--ink-muted)',
    bg: 'var(--bg-subtle)',
    border: 'var(--border-subtle)',
  },
};

const TONE_LABELS: Record<MessageTone, string> = {
  whatsapp: 'WhatsApp',
  email: 'Email',
  sms: 'SMS',
};

export const ClientQuestionsTab: React.FC<ClientQuestionsTabProps> = ({
  items,
  questions,
  selections,
  onToggleQuestion,
  onSelectAllQuestions,
  onClearAllQuestions,
  previewText,
  previewTone,
  onCopyText,
  onShareWhatsApp,
  onShareSms,
  onShareEmail,
  onOpenReplyMerger,
  copiedKey,
  analysisStale = false,
  affectedIds = [],
}) => {
  const rows = useMemo<QuestionRow[]>(() => {
    // Backend questions are authoritative: render them directly, never regenerate them.
    if (Array.isArray(questions)) {
      return mapBackendQuestions(questions).map((q) => {
        const cfg = QUESTION_STATUS_CONFIG[q.status];
        return {
          id: q.id,
          text: q.text,
          blocker: q.blocker,
          badge: (
            <span
              className="inline-flex items-center font-semibold rounded-full border text-xs px-2.5 py-0.5 select-none"
              style={{ color: cfg.fg, backgroundColor: cfg.bg, borderColor: cfg.border }}
            >
              {cfg.label}
            </span>
          ),
          contextLines: questionContextLines(q),
        };
      });
    }

    // Offline fallback: derive questions from verified items (shared with the message composer so
    // selection stays consistent), then wrap each with its status badge.
    return deriveFallbackQuestions(items).map((q) => ({
      id: q.id,
      text: q.text,
      blocker: q.blocker,
      badge: <StatusBadge status={q.status} size="sm" />,
      contextLines: [],
    }));
  }, [questions, items]);

  const mustAsk = rows.filter((q) => q.blocker === 'must-ask');
  const niceToAsk = rows.filter((q) => q.blocker === 'nice-to-ask');
  const selectedCount = rows.filter((q) => selections[q.id] !== false).length;

  if (rows.length === 0) {
    return (
      <div
        className="rounded-xl border p-6 text-center text-sm"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--ink-secondary)',
        }}
      >
        Every item is Confirmed — no open client questions!
      </div>
    );
  }

  const renderRow = (q: QuestionRow) => {
    const isSelected = selections[q.id] !== false;
    const isAffected = affectedIds.includes(q.id);
    return (
      <li
        key={q.id}
        className="px-3.5 py-2.5 flex items-center justify-between gap-3"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <label className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer">
          <input
            type="checkbox"
            checked={isSelected}
            onChange={() => onToggleQuestion(q.id)}
            aria-label={`Include question in message: ${q.text}`}
            className="shrink-0 w-4 h-4 cursor-pointer accent-[var(--accent-primary)]"
          />
          <div className="shrink-0">{q.badge}</div>
          <div className="min-w-0">
            <p className="text-sm font-medium leading-snug" style={{ color: 'var(--ink-primary)' }}>
              {q.text}
            </p>
            {q.contextLines.map((line, i) => (
              <p
                key={`${q.id}-context-${i}`}
                className="text-[11px] mt-0.5"
                style={{ color: 'var(--ink-muted)' }}
              >
                {line}
              </p>
            ))}
            {isAffected && (
              <p
                className="text-[11px] mt-0.5 leading-relaxed"
                style={{ color: 'var(--status-unclear-fg)' }}
              >
                Linked requirement changed by an accepted reply. This question comes from the
                original analysis; re-analyse to regenerate it.
              </p>
            )}
          </div>
        </label>

        <button
          type="button"
          onClick={() => onCopyText(q.text, `q-${q.id}`)}
          aria-label={`Copy question: ${q.text}`}
          className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-lg border shrink-0 cursor-pointer"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-strong)',
            color:
              copiedKey === `q-${q.id}` ? 'var(--status-confirmed-fg)' : 'var(--ink-primary)',
          }}
        >
          {copiedKey === `q-${q.id}` ? (
            <>
              <Check className="w-3.5 h-3.5" aria-hidden />
              Copied
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" aria-hidden />
              Copy
            </>
          )}
        </button>
      </li>
    );
  };

  return (
    <div className="space-y-5">
      {onOpenReplyMerger && (
        <div
          className="rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2"
          style={{
            backgroundColor: 'var(--accent-primary-soft)',
            borderColor: 'var(--accent-primary-border)',
          }}
        >
          <p className="text-xs font-medium" style={{ color: 'var(--ink-primary)' }}>
            Got an answer back from the client? Verify reply sentences before updating the brief.
          </p>
          <button
            type="button"
            onClick={onOpenReplyMerger}
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg text-white cursor-pointer transition-colors shrink-0"
            style={{ backgroundColor: 'var(--accent-primary)' }}
          >
            <Reply className="w-3.5 h-3.5" aria-hidden />
            Merge client reply
          </button>
        </div>
      )}

      {analysisStale && (
        <div
          role="status"
          className="rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed"
          style={{
            backgroundColor: 'var(--status-unclear-bg)',
            borderColor: 'var(--status-unclear-border)',
            color: 'var(--status-unclear-fg)',
          }}
        >
          <strong>Questions are from the original analysis.</strong> They cannot be regenerated
          locally after an accepted reply change, so review them before sending, or re-analyse the
          brief to refresh them.
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium" style={{ color: 'var(--ink-secondary)' }}>
          {selectedCount} of {rows.length} question{rows.length === 1 ? '' : 's'} selected for the
          client message
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onSelectAllQuestions}
            disabled={selectedCount === rows.length}
            className="text-xs font-semibold px-2.5 py-1 rounded-lg border cursor-pointer disabled:opacity-50 disabled:cursor-default"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-strong)',
              color: 'var(--ink-primary)',
            }}
          >
            Select all
          </button>
          <button
            type="button"
            onClick={onClearAllQuestions}
            disabled={selectedCount === 0}
            className="text-xs font-semibold px-2.5 py-1 rounded-lg border cursor-pointer disabled:opacity-50 disabled:cursor-default"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-strong)',
              color: 'var(--ink-primary)',
            }}
          >
            Clear all
          </button>
        </div>
      </div>

      {mustAsk.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h3
              className="text-xs font-bold uppercase tracking-[0.12em]"
              style={{ color: 'var(--status-missing-fg)' }}
            >
              Must ask ({mustAsk.length})
            </h3>
            <span className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              Scope &amp; timeline blockers
            </span>
          </div>
          <ul
            className="divide-y rounded-xl border overflow-hidden"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            {mustAsk.map(renderRow)}
          </ul>
        </div>
      )}

      {niceToAsk.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h3
              className="text-xs font-bold uppercase tracking-[0.12em]"
              style={{ color: 'var(--status-unclear-fg)' }}
            >
              Nice to ask ({niceToAsk.length})
            </h3>
            <span className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              Alignment &amp; polish
            </span>
          </div>
          <ul
            className="divide-y rounded-xl border overflow-hidden"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            {niceToAsk.map(renderRow)}
          </ul>
        </div>
      )}

      <div className="space-y-2">
        <div>
          <h3
            className="text-xs font-bold uppercase tracking-[0.12em]"
            style={{ color: 'var(--ink-secondary)' }}
          >
            Questions message
          </h3>
          <p className="text-[11px] mt-0.5" style={{ color: 'var(--ink-muted)' }}>
            Built only from the questions you selected · {TONE_LABELS[previewTone]} tone
          </p>
        </div>
        <div
          className="rounded-xl border p-3.5"
          style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
        >
          {previewText.trim().length > 0 ? (
            <pre
              className="whitespace-pre-wrap break-words text-sm font-sans m-0"
              style={{ color: 'var(--ink-primary)' }}
            >
              {previewText}
            </pre>
          ) : (
            <p className="text-sm m-0" style={{ color: 'var(--ink-muted)' }}>
              Select at least one question to compose the questions message.
            </p>
          )}
          <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
            <div
              role="group"
              aria-label="Share questions message"
              className="inline-flex rounded-lg p-0.5 border"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
              }}
            >
              <button
                type="button"
                onClick={() => onShareWhatsApp(previewText)}
                disabled={previewText.trim().length === 0}
                aria-label="Share questions message on WhatsApp"
                className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-md cursor-pointer transition-colors hover:opacity-80 disabled:opacity-50 disabled:cursor-default"
                style={{ color: 'var(--ink-secondary)' }}
              >
                <MessageSquare className="w-3.5 h-3.5" aria-hidden />
                WhatsApp
              </button>
              <button
                type="button"
                onClick={() => onShareSms(previewText)}
                disabled={previewText.trim().length === 0}
                aria-label="Share questions message by SMS"
                className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-md cursor-pointer transition-colors hover:opacity-80 disabled:opacity-50 disabled:cursor-default"
                style={{ color: 'var(--ink-secondary)' }}
              >
                <Smartphone className="w-3.5 h-3.5" aria-hidden />
                SMS
              </button>
              <button
                type="button"
                onClick={() => onShareEmail(previewText)}
                disabled={previewText.trim().length === 0}
                aria-label="Share questions message by email"
                className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-md cursor-pointer transition-colors hover:opacity-80 disabled:opacity-50 disabled:cursor-default"
                style={{ color: 'var(--ink-secondary)' }}
              >
                <Mail className="w-3.5 h-3.5" aria-hidden />
                Email
              </button>
            </div>

            <button
              type="button"
              onClick={() => onCopyText(previewText, 'compose-msg')}
              disabled={previewText.trim().length === 0}
              aria-label="Copy questions message"
              className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-lg border cursor-pointer disabled:opacity-50 disabled:cursor-default"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
                color:
                  copiedKey === 'compose-msg' ? 'var(--status-confirmed-fg)' : 'var(--ink-primary)',
              }}
            >
              {copiedKey === 'compose-msg' ? (
                <>
                  <Check className="w-3.5 h-3.5" aria-hidden />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden />
                  Copy message
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
