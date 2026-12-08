import React, { useMemo } from 'react';
import { Check, Copy, Reply } from 'lucide-react';
import type { BriefItem } from '../types/brief';
import { StatusBadge } from './StatusBadge';

interface ClientQuestionsTabProps {
  items: BriefItem[];
  onCopyText: (text: string, key: string) => void;
  onOpenReplyMerger?: () => void;
  copiedKey: string | null;
}

export const ClientQuestionsTab: React.FC<ClientQuestionsTabProps> = ({
  items,
  onCopyText,
  onOpenReplyMerger,
  copiedKey,
}) => {
  const questions = useMemo(() => {
    const unresolved = items.filter((i) => i.status === 'missing' || i.status === 'unclear');
    return unresolved
      .map((item) => ({
        id: item.id,
        category: item.category,
        status: item.status,
        blocker: item.blocker_level ?? (item.status === 'missing' ? 'must-ask' : 'nice-to-ask'),
        text:
          item.question ||
          (item.status === 'missing'
            ? `Could you confirm the details for "${item.category}"?`
            : `Could you clarify what "${item.source_quote || item.value}" means for this project?`),
      }))
      .sort((a, b) => (a.blocker === 'must-ask' ? -1 : 1) - (b.blocker === 'must-ask' ? -1 : 1));
  }, [items]);

  const mustAsk = questions.filter((q) => q.blocker === 'must-ask');
  const niceToAsk = questions.filter((q) => q.blocker === 'nice-to-ask');

  if (questions.length === 0) {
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
          <ul className="divide-y rounded-xl border overflow-hidden" style={{ borderColor: 'var(--border-subtle)' }}>
            {mustAsk.map((q) => (
              <li
                key={q.id}
                className="px-3.5 py-2.5 flex items-center justify-between gap-3"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <div className="shrink-0">
                    <StatusBadge status={q.status} size="sm" />
                  </div>
                  <p className="text-sm font-medium leading-snug" style={{ color: 'var(--ink-primary)' }}>
                    {q.text}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => onCopyText(q.text, `q-${q.id}`)}
                  aria-label={`Copy question: ${q.text}`}
                  className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-lg border shrink-0 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-strong)',
                    color:
                      copiedKey === `q-${q.id}`
                        ? 'var(--status-confirmed-fg)'
                        : 'var(--ink-primary)',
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
            ))}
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
          <ul className="divide-y rounded-xl border overflow-hidden" style={{ borderColor: 'var(--border-subtle)' }}>
            {niceToAsk.map((q) => (
              <li
                key={q.id}
                className="px-3.5 py-2.5 flex items-center justify-between gap-3"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <div className="shrink-0">
                    <StatusBadge status={q.status} size="sm" />
                  </div>
                  <p className="text-sm font-medium leading-snug" style={{ color: 'var(--ink-primary)' }}>
                    {q.text}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => onCopyText(q.text, `q-${q.id}`)}
                  aria-label={`Copy question: ${q.text}`}
                  className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-lg border shrink-0 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-strong)',
                    color:
                      copiedKey === `q-${q.id}`
                        ? 'var(--status-confirmed-fg)'
                        : 'var(--ink-primary)',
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
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};
