import React from 'react';
import { ArrowRight, CheckCircle2, Clock, Quote, Reply, XCircle } from 'lucide-react';
import type { ChangeDecision, ChangeHistoryEntry } from '../types/brief';

interface ChangeHistoryProps {
  entries: ChangeHistoryEntry[];
  /** Reopen the reply merger so a still-pending proposal can be decided. */
  onOpenReplyMerger?: () => void;
  /** Jump to the related brief item. */
  onFocusItem?: (itemId: string) => void;
}

interface DecisionStyle {
  label: string;
  fg: string;
  bg: string;
  border: string;
  Icon: React.ElementType;
}

const DECISION_STYLES: Record<ChangeDecision, DecisionStyle> = {
  accepted: {
    label: 'Accepted',
    fg: 'var(--status-confirmed-fg)',
    bg: 'var(--status-confirmed-bg)',
    border: 'var(--status-confirmed-border)',
    Icon: CheckCircle2,
  },
  rejected: {
    label: 'Rejected',
    fg: 'var(--status-missing-fg)',
    bg: 'var(--status-missing-bg)',
    border: 'var(--status-missing-border)',
    Icon: XCircle,
  },
  pending: {
    label: 'Pending',
    fg: 'var(--status-unclear-fg)',
    bg: 'var(--status-unclear-bg)',
    border: 'var(--status-unclear-border)',
    Icon: Clock,
  },
};

/** Human-readable local timestamp for a recorded decision. */
function formatTimestamp(ms: number): string {
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
}

/**
 * Change history for client-reply proposals.
 *
 * Shows accepted changes (with the real previous → new value), rejected proposals, and
 * proposals still awaiting a decision. Original source evidence and the client reply quote are
 * rendered as separate lines — they are never collapsed, and a pending proposal is never
 * presented as an accepted change.
 */
export const ChangeHistory: React.FC<ChangeHistoryProps> = ({
  entries,
  onOpenReplyMerger,
  onFocusItem,
}) => {
  if (entries.length === 0) return null;

  const acceptedCount = entries.filter((e) => e.decision === 'accepted').length;
  const rejectedCount = entries.filter((e) => e.decision === 'rejected').length;
  const pendingCount = entries.filter((e) => e.decision === 'pending').length;

  return (
    <section
      aria-label="Client reply change history"
      className="rounded-xl border overflow-hidden"
      style={{ borderColor: 'var(--border-subtle)' }}
    >
      <div
        className="px-3.5 py-2 border-b flex flex-wrap items-center justify-between gap-2"
        style={{
          backgroundColor: 'var(--bg-subtle)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <h3
          className="text-[11px] font-bold uppercase tracking-[0.12em]"
          style={{ color: 'var(--ink-muted)' }}
        >
          Change history ({entries.length})
        </h3>
        <div className="flex flex-wrap items-center gap-1.5">
          {acceptedCount > 0 && (
            <span
              className="text-[11px] font-semibold px-2 py-0.5 rounded-full border"
              style={{
                color: DECISION_STYLES.accepted.fg,
                backgroundColor: DECISION_STYLES.accepted.bg,
                borderColor: DECISION_STYLES.accepted.border,
              }}
            >
              {acceptedCount} accepted
            </span>
          )}
          {rejectedCount > 0 && (
            <span
              className="text-[11px] font-semibold px-2 py-0.5 rounded-full border"
              style={{
                color: DECISION_STYLES.rejected.fg,
                backgroundColor: DECISION_STYLES.rejected.bg,
                borderColor: DECISION_STYLES.rejected.border,
              }}
            >
              {rejectedCount} rejected
            </span>
          )}
          {pendingCount > 0 && (
            <span
              className="text-[11px] font-semibold px-2 py-0.5 rounded-full border"
              style={{
                color: DECISION_STYLES.pending.fg,
                backgroundColor: DECISION_STYLES.pending.bg,
                borderColor: DECISION_STYLES.pending.border,
              }}
            >
              {pendingCount} pending
            </span>
          )}
        </div>
      </div>

      <ul className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
        {entries.map((entry) => {
          const style = DECISION_STYLES[entry.decision];
          const { Icon } = style;
          const isAccepted = entry.decision === 'accepted';

          return (
            <li
              key={entry.id}
              className="px-3.5 py-3 space-y-2"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span
                  className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-[0.1em] px-2 py-0.5 rounded-full border"
                  style={{
                    color: style.fg,
                    backgroundColor: style.bg,
                    borderColor: style.border,
                  }}
                >
                  <Icon className="w-3 h-3" aria-hidden />
                  {style.label}
                </span>
                <span className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
                  {entry.decided_at !== null ? formatTimestamp(entry.decided_at) : 'Awaiting decision'}
                </span>
              </div>

              <button
                type="button"
                onClick={() => onFocusItem?.(entry.item_id)}
                className="text-left w-full cursor-pointer group"
              >
                <div
                  className="text-[10px] font-bold uppercase tracking-[0.1em]"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  {entry.category} · {entry.label}
                </div>

                {isAccepted ? (
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-sm">
                    <span
                      className="line-through"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {entry.previous_value ?? '—'}
                    </span>
                    <ArrowRight className="w-3.5 h-3.5 shrink-0" aria-hidden style={{ color: 'var(--ink-muted)' }} />
                    <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {entry.proposed_value ?? '—'}
                    </span>
                  </div>
                ) : (
                  <p className="mt-1 text-sm font-medium" style={{ color: 'var(--ink-primary)' }}>
                    {entry.proposed_value ?? '—'}
                  </p>
                )}
              </button>

              {entry.reply_quote && (
                <p
                  className="text-[11px] leading-relaxed flex items-start gap-1.5"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  <Quote className="w-3 h-3 mt-0.5 shrink-0" aria-hidden />
                  <span>Reply evidence: “{entry.reply_quote}”</span>
                </p>
              )}

              {entry.source_quote && (
                <p
                  className="text-[11px] leading-relaxed flex items-start gap-1.5"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <Quote className="w-3 h-3 mt-0.5 shrink-0" aria-hidden />
                  <span>Source evidence: “{entry.source_quote}”</span>
                </p>
              )}

              {entry.reason && (
                <p className="text-[11px] leading-relaxed" style={{ color: 'var(--status-missing-fg)' }}>
                  <strong>Reason:</strong> {entry.reason}
                </p>
              )}

              {entry.decision === 'pending' && onOpenReplyMerger && (
                <button
                  type="button"
                  onClick={onOpenReplyMerger}
                  className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-lg border cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  <Reply className="w-3.5 h-3.5" aria-hidden />
                  Decide in reply merger
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
};
