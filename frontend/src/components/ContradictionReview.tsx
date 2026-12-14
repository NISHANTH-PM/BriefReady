import React, { useMemo } from 'react';
import { AlertTriangle, ArrowRight, Check, Quote, RotateCcw, ShieldCheck } from 'lucide-react';
import { mapBackendContradictions } from '../api/backendView';
import type { BriefItem, ContradictionFlag, QuestionItem } from '../types/api';
import type { BriefStatus } from '../types/brief';
import { StatusBadge } from './StatusBadge';

interface ContradictionReviewProps {
  /**
   * Backend contradiction flags, or null when no backend response exists.
   * Null means "not verified by the backend" (offline/demo), so the section renders nothing
   * rather than implying an all-clear the local verifier never produced.
   */
  contradictions: ContradictionFlag[] | null;
  /** Backend verified items, used to resolve each contradiction's conflicting sides. */
  items: BriefItem[] | null;
  /** Backend questions, used to resolve the linked clarification question. */
  questions: QuestionItem[] | null;
  /** Local reviewed acknowledgements keyed by contradiction id (never mutates backend data). */
  reviews: Record<string, boolean>;
  onToggleReview: (id: string) => void;
  /** Jump to the linked clarification question, when the backend supplied one. */
  onOpenQuestion?: (questionId: string) => void;
  /**
   * Contradictions that involve a requirement changed by an accepted reply. They stay shown:
   * acceptance never resolves a contradiction automatically, it only flags possible staleness.
   */
  affectedIds?: string[];
}

/** Backend `Label` ('Confirmed' | 'Unclear' | 'Missing') → UI status for StatusBadge. */
function toBriefStatus(label: BriefItem['label']): BriefStatus {
  return label.toLowerCase() as BriefStatus;
}

/**
 * Contradiction review section.
 *
 * Renders the contradictions the backend already detected. The frontend never detects,
 * re-derives, or resolves contradictions — it only presents the backend's `description`,
 * resolves its `item_ids` against the verified items to show the conflicting sides, keeps its
 * `quotes` as verbatim evidence, and links the clarification question the backend generated
 * (id convention `q-<contradiction.id>`).
 */
export const ContradictionReview: React.FC<ContradictionReviewProps> = ({
  contradictions,
  items,
  questions,
  reviews,
  onToggleReview,
  onOpenQuestion,
  affectedIds = [],
}) => {
  const rows = useMemo(
    () => mapBackendContradictions(contradictions, items, questions),
    [contradictions, items, questions]
  );

  // Offline/demo: no backend response means no backend-verified contradictions to show.
  if (contradictions === null) return null;

  if (rows.length === 0) {
    return (
      <div
        className="rounded-xl border px-3.5 py-2.5 flex items-center gap-2"
        style={{
          backgroundColor: 'var(--status-confirmed-bg)',
          borderColor: 'var(--status-confirmed-border)',
          color: 'var(--status-confirmed-fg)',
        }}
      >
        <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden />
        <p className="text-xs leading-relaxed">
          <strong>No contradictions detected.</strong> The backend found no conflicting
          requirements across the verified items.
        </p>
      </div>
    );
  }

  const reviewedCount = rows.filter((row) => reviews[row.id]).length;

  return (
    <section
      aria-label="Contradiction review"
      className="rounded-xl border overflow-hidden"
      style={{ borderColor: 'var(--status-unclear-border)' }}
    >
      <div
        className="px-3.5 py-2 border-b flex flex-wrap items-center justify-between gap-2"
        style={{
          backgroundColor: 'var(--status-unclear-bg)',
          borderColor: 'var(--status-unclear-border)',
        }}
      >
        <div className="flex items-center gap-2">
          <AlertTriangle
            className="w-4 h-4 shrink-0"
            style={{ color: 'var(--status-unclear-fg)' }}
            aria-hidden
          />
          <h3
            className="text-xs font-bold uppercase tracking-[0.12em]"
            style={{ color: 'var(--status-unclear-fg)' }}
          >
            {rows.length} {rows.length === 1 ? 'Contradiction' : 'Contradictions'} detected
          </h3>
        </div>
        <span className="text-[11px] font-medium" style={{ color: 'var(--status-unclear-fg)' }}>
          {reviewedCount}/{rows.length} reviewed
        </span>
      </div>

      <ul className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
        {rows.map((row) => {
          const isReviewed = Boolean(reviews[row.id]);

          return (
            <li
              key={row.id}
              className="px-3.5 py-3 space-y-2.5"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            >
              {/* Type label + local acknowledgement toggle */}
              <div className="flex flex-wrap items-start justify-between gap-2">
                <span
                  className="inline-flex items-center text-[11px] font-bold uppercase tracking-[0.1em] px-2 py-0.5 rounded-full border"
                  style={{
                    color: 'var(--status-unclear-fg)',
                    backgroundColor: 'var(--status-unclear-bg)',
                    borderColor: 'var(--status-unclear-border)',
                  }}
                >
                  {row.typeLabel}
                </span>

                <button
                  type="button"
                  onClick={() => onToggleReview(row.id)}
                  aria-pressed={isReviewed}
                  aria-label={
                    isReviewed
                      ? `Undo reviewed acknowledgement for ${row.typeLabel}`
                      : `Mark ${row.typeLabel} as reviewed`
                  }
                  className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-lg border cursor-pointer transition-colors shrink-0"
                  style={{
                    backgroundColor: isReviewed ? 'var(--status-confirmed-bg)' : 'var(--bg-canvas)',
                    borderColor: isReviewed
                      ? 'var(--status-confirmed-border)'
                      : 'var(--border-strong)',
                    color: isReviewed ? 'var(--status-confirmed-fg)' : 'var(--ink-primary)',
                  }}
                >
                  {isReviewed ? (
                    <>
                      <RotateCcw className="w-3.5 h-3.5" aria-hidden />
                      Reviewed (undo)
                    </>
                  ) : (
                    <>
                      <Check className="w-3.5 h-3.5" aria-hidden />
                      Mark reviewed
                    </>
                  )}
                </button>
              </div>

              {/* What conflicts (backend description, verbatim) */}
              <p
                className="text-sm font-medium leading-snug"
                style={{ color: 'var(--ink-primary)' }}
              >
                {row.description}
              </p>

              {affectedIds.includes(row.id) && (
                <div
                  className="rounded-lg border px-2.5 py-2 text-[11px] leading-relaxed"
                  style={{
                    backgroundColor: 'var(--status-unclear-bg)',
                    borderColor: 'var(--status-unclear-border)',
                    color: 'var(--status-unclear-fg)',
                  }}
                >
                  <strong>Possibly affected by an accepted reply.</strong> This conflict is still
                  shown exactly as originally detected — accepting a proposal does not resolve it.
                  Re-analyse to confirm whether it still applies.
                </div>
              )}

              {/* The conflicting sides, resolved to traceable verified items. When the backend
                  returned no linkable requirements (`item_ids` empty, or ids that do not resolve),
                  state that neutrally instead of silently omitting the section — the frontend
                  never invents requirement ids or infers links from the quotes. */}
              {row.sides.length > 0 ? (
                <div className="space-y-1.5">
                  <span
                    className="text-[10px] font-bold uppercase tracking-[0.1em]"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    Conflicting items ({row.sides.length})
                  </span>
                  <div className="grid gap-1.5">
                    {row.sides.map((side) => (
                      <div
                        key={side.itemId}
                        className="rounded-lg border px-2.5 py-2 space-y-1"
                        style={{
                          backgroundColor: 'var(--bg-subtle)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className="text-[10px] font-bold uppercase tracking-[0.1em]"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            {side.category}
                          </span>
                          <StatusBadge status={toBriefStatus(side.label)} size="sm" />
                        </div>
                        <p
                          className="text-xs font-semibold leading-snug"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {side.text}
                        </p>
                        {side.quote && (
                          <p
                            className="text-[11px] leading-relaxed flex items-start gap-1.5"
                            style={{ color: 'var(--ink-secondary)' }}
                          >
                            <Quote className="w-3 h-3 mt-0.5 shrink-0" aria-hidden />
                            <span>“{side.quote}”</span>
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <span
                    className="text-[10px] font-bold uppercase tracking-[0.1em]"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    Conflicting items (0)
                  </span>
                  <div
                    className="rounded-lg border px-2.5 py-2"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                      No linked requirement was returned by the analysis.
                    </p>
                  </div>
                </div>
              )}

              {/* Supporting evidence quotes (verbatim, never re-paired to a side) */}
              {row.quotes.length > 0 && (
                <div className="space-y-1">
                  <span
                    className="text-[10px] font-bold uppercase tracking-[0.1em]"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    Source evidence
                  </span>
                  {row.quotes.map((quote, i) => (
                    <p
                      key={`${row.id}-quote-${i}`}
                      className="text-[11px] leading-relaxed flex items-start gap-1.5"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      <Quote className="w-3 h-3 mt-0.5 shrink-0" aria-hidden />
                      <span>“{quote}”</span>
                    </p>
                  ))}
                </div>
              )}

              {/* Related clarification question generated by the backend, when present */}
              {row.relatedQuestionText && (
                <div
                  className="rounded-lg border px-2.5 py-2 flex flex-wrap items-center justify-between gap-2"
                  style={{
                    backgroundColor: 'var(--accent-primary-soft)',
                    borderColor: 'var(--accent-primary-border)',
                  }}
                >
                  <p className="text-[11px] leading-relaxed min-w-0" style={{ color: 'var(--ink-primary)' }}>
                    <strong>Clarification question:</strong> {row.relatedQuestionText}
                  </p>
                  {onOpenQuestion && row.relatedQuestionId && (
                    <button
                      type="button"
                      onClick={() => onOpenQuestion(row.relatedQuestionId as string)}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-lg border cursor-pointer shrink-0"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--accent-primary-border)',
                        color: 'var(--accent-primary)',
                      }}
                    >
                      Open question
                      <ArrowRight className="w-3.5 h-3.5" aria-hidden />
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      <p
        className="px-3.5 py-2 text-[11px] border-t"
        style={{
          backgroundColor: 'var(--bg-subtle)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--ink-muted)',
        }}
      >
        Detection and evidence come from the BriefReady backend. “Reviewed” is a local
        acknowledgement only — it does not resolve the conflict.
      </p>
    </section>
  );
};
