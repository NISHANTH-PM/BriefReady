import React, { useMemo } from 'react';
import { AlertTriangle, Check, Copy, Reply } from 'lucide-react';
import type { BackendQuestionSnapshot, BriefItem, BriefStatus, ContradictionItem } from '../types/brief';
import { StatusBadge } from './StatusBadge';

interface ClientQuestionsTabProps {
  items: BriefItem[];
  questionsSnapshot?: BackendQuestionSnapshot[];
  contradictions?: ContradictionItem[];
  onCopyText: (text: string, key: string) => void;
  onOpenReplyMerger?: () => void;
  copiedKey: string | null;
}

export interface ClientQuestionEntry {
  id: string;
  category: string;
  status: BriefStatus;
  blocker: 'must-ask' | 'nice-to-ask';
  text: string;
  isContradiction?: boolean;
  why?: string | null;
  sourceQuote?: string | null;
}

export function buildClientQuestions(
  items: BriefItem[],
  questionsSnapshot: BackendQuestionSnapshot[] = [],
  contradictions: ContradictionItem[] = []
): ClientQuestionEntry[] {
  const result: ClientQuestionEntry[] = [];
  const seenIds = new Set<string>();
  const seenTexts = new Set<string>();

  const addEntry = (entry: ClientQuestionEntry) => {
    const normText = entry.text.trim().toLowerCase();
    if (!normText || seenTexts.has(normText)) return;
    seenTexts.add(normText);
    seenIds.add(entry.id);
    result.push(entry);
  };

  // 1. Targeted contradiction clarification questions from backend snapshot
  const snapshotContradictionQuestions = questionsSnapshot.filter(
    (q) =>
      q.status === 'open' &&
      (q.why === 'Contradiction detected' ||
        /contradiction/i.test(q.why ?? '') ||
        q.id.startsWith('q-contradiction'))
  );

  for (const q of snapshotContradictionQuestions) {
    addEntry({
      id: q.id,
      category: 'Contradiction',
      status: 'unclear',
      blocker: 'must-ask',
      text: q.text,
      isContradiction: true,
      why: q.why ?? 'Contradiction detected',
      sourceQuote: q.source_quote,
    });
  }

  // 2. Fallback: generate targeted Must-ask questions from contradictions if backend snapshot didn't include them
  if (contradictions.length > 0 && snapshotContradictionQuestions.length < contradictions.length) {
    for (const c of contradictions) {
      const alreadyCovered = snapshotContradictionQuestions.some(
        (q) =>
          (c.item_ids && q.linked_item_id && c.item_ids.includes(q.linked_item_id)) ||
          (c.quotes && c.quotes.some((quote) => q.text.toLowerCase().includes(quote.toLowerCase())))
      );
      if (alreadyCovered) continue;

      const quotePair =
        c.quotes && c.quotes.length >= 2
          ? ` ("${c.quotes[0]}" vs. "${c.quotes[1]}")`
          : c.quotes && c.quotes.length === 1
          ? ` ("${c.quotes[0]}")`
          : '';

      addEntry({
        id: `contradiction-${c.id}`,
        category: 'Contradiction',
        status: 'unclear',
        blocker: 'must-ask',
        text: `We noticed conflicting requirements${quotePair}: ${c.description} Which option should take priority for this release?`,
        isContradiction: true,
        why: 'Contradiction detected',
        sourceQuote: c.quotes?.join(' vs. ') || null,
      });
    }
  }

  // 3. Unresolved brief items (Missing / Unclear)
  const unresolved = items.filter((i) => i.status === 'missing' || i.status === 'unclear');
  for (const item of unresolved) {
    const linkedSnapshot = item.question_id
      ? questionsSnapshot.find((q) => q.id === item.question_id)
      : undefined;
    if (linkedSnapshot && linkedSnapshot.status !== 'open') continue;

    const text =
      linkedSnapshot?.text ||
      item.question ||
      (item.status === 'missing'
        ? `Could you confirm the details for "${item.category}"?`
        : `Could you clarify what "${item.source_quote || item.value}" means for this project?`);

    addEntry({
      id: item.id,
      category: item.category,
      status: item.status,
      blocker: item.blocker_level ?? (item.status === 'missing' ? 'must-ask' : 'nice-to-ask'),
      text,
      isContradiction: item.question_why === 'Contradiction detected',
      why: item.question_why ?? null,
      sourceQuote: item.source_quote || null,
    });
  }

  return result.sort((a, b) => {
    const aContradiction = a.isContradiction ? 0 : 1;
    const bContradiction = b.isContradiction ? 0 : 1;
    if (aContradiction !== bContradiction) return aContradiction - bContradiction;
    return (a.blocker === 'must-ask' ? -1 : 1) - (b.blocker === 'must-ask' ? -1 : 1);
  });
}

export const ClientQuestionsTab: React.FC<ClientQuestionsTabProps> = ({
  items,
  questionsSnapshot = [],
  contradictions = [],
  onCopyText,
  onOpenReplyMerger,
  copiedKey,
}) => {
  const questions = useMemo(
    () => buildClientQuestions(items, questionsSnapshot, contradictions),
    [items, questionsSnapshot, contradictions]
  );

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
                  backgroundColor: q.isContradiction
                    ? 'color-mix(in srgb, var(--status-unclear-bg) 45%, var(--bg-surface))'
                    : 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                  <div className="shrink-0 pt-0.5">
                    {q.isContradiction ? (
                      <span
                        className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full border"
                        style={{
                          backgroundColor: 'var(--status-unclear-bg)',
                          borderColor: 'var(--status-unclear-border)',
                          color: 'var(--status-unclear-fg)',
                        }}
                      >
                        <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden />
                        Conflict
                      </span>
                    ) : (
                      <StatusBadge status={q.status} size="sm" />
                    )}
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <p className="text-sm font-medium leading-snug" style={{ color: 'var(--ink-primary)' }}>
                      {q.text}
                    </p>
                    {q.isContradiction && (
                      <p className="text-[11px] font-medium" style={{ color: 'var(--status-unclear-fg)' }}>
                        {q.why || 'Contradiction detected'}
                        {q.sourceQuote ? ` · “${q.sourceQuote}”` : ''}
                      </p>
                    )}
                  </div>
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
