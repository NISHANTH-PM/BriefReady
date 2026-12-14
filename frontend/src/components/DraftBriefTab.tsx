import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Edit2, Lock, Quote } from 'lucide-react';
import { mapBackendBriefFields } from '../api/backendView';
import { normalizeText } from '../engine/verifier';
import type { AnalyzeResponse, BriefField, QuestionItem } from '../types/api';
import type { BriefCategory, BriefItem, BriefStatus, ChangeHistoryEntry } from '../types/brief';
import type { AcceptedChangesOverlay, BriefFieldOverlay } from '../utils/acceptedChanges';
import { ChangeHistory } from './ChangeHistory';
import { ContradictionReview } from './ContradictionReview';
import { StatusBadge } from './StatusBadge';

interface DraftBriefTabProps {
  items: BriefItem[];
  /** Backend-computed brief fields; when present they are the source of truth. */
  briefFields?: Record<string, BriefField> | null;
  /**
   * Read-only overlay describing accepted reply decisions. The backend field values are never
   * mutated; this only changes presentation and provenance for unambiguous local updates.
   */
  analysisOverlay?: AcceptedChangesOverlay | null;
  /** Backend contradictions; null when no backend response exists (offline/demo). */
  backendContradictions?: AnalyzeResponse['contradictions'] | null;
  /** Backend verified items, used to resolve each contradiction's conflicting sides. */
  backendItems?: AnalyzeResponse['items'] | null;
  /** Backend questions, used to resolve linked clarification questions. */
  backendQuestions?: QuestionItem[] | null;
  /** Local per-contradiction reviewed acknowledgements (never mutates backend data). */
  contradictionReviews?: Record<string, boolean>;
  onToggleContradictionReview?: (id: string) => void;
  onOpenContradictionQuestion?: (questionId: string) => void;
  /** Client-reply proposal decision history for the current analysis. */
  changeHistory?: ChangeHistoryEntry[];
  /** Reopen the reply merger for proposals still awaiting a decision. */
  onOpenReplyMerger?: () => void;
  statusFilter: 'all' | BriefStatus;
  activeItemId: string | null;
  hoveredItemId: string | null;
  replayKey: number;
  onSelectItem: (itemId: string) => void;
  onHoverItem: (itemId: string | null) => void;
  onUpdateItemValue: (itemId: string, newValue: string) => void;
  onToggleStatus: (itemId: string) => void;
}

const CATEGORY_ORDER: BriefCategory[] = [
  'Deliverables',
  'Features',
  'Constraints',
  'Dates',
  'Responsibilities',
  'Vague Terms',
  'Missing Decisions',
];

/**
 * Renders `value` with a subtle dotted underline + tooltip ("Not in client's words")
 * on any word not present in `sourceQuote`, surfacing paraphrase creep.
 */
const ParaphraseDiffText: React.FC<{ value: string; sourceQuote: string }> = ({
  value,
  sourceQuote,
}) => {
  if (!sourceQuote) {
    return <span>{value}</span>;
  }

  const normalizedQuoteWords = new Set(normalizeText(sourceQuote).split(' ').filter(Boolean));
  const tokens = value.split(/(\s+)/);

  return (
    <span>
      {tokens.map((token, idx) => {
        if (/^\s+$/.test(token)) return <React.Fragment key={idx}>{token}</React.Fragment>;
        const cleanWord = normalizeText(token);
        const inQuote = !cleanWord || normalizedQuoteWords.has(cleanWord);
        if (inQuote) {
          return <React.Fragment key={idx}>{token}</React.Fragment>;
        }
        return (
          <span
            key={idx}
            title="Not in client's words"
            className="underline decoration-dotted underline-offset-4"
            style={{ textDecorationColor: 'var(--status-unclear-fg)' }}
          >
            {token}
          </span>
        );
      })}
    </span>
  );
};

export const DraftBriefTab: React.FC<DraftBriefTabProps> = ({
  items,
  briefFields,
  analysisOverlay = null,
  backendContradictions = null,
  backendItems = null,
  backendQuestions = null,
  contradictionReviews = {},
  onToggleContradictionReview,
  onOpenContradictionQuestion,
  changeHistory = [],
  onOpenReplyMerger,
  statusFilter,
  activeItemId,
  hoveredItemId,
  replayKey,
  onSelectItem,
  onHoverItem,
  onUpdateItemValue,
  onToggleStatus,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftValue, setDraftValue] = useState('');
  const [expandedQuoteId, setExpandedQuoteId] = useState<string | null>(null);
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});

  // Backend brief fields are authoritative when the API supplied them. The overlay only
  // substitutes a value for an unambiguous accepted reply change and otherwise flags staleness.
  const briefFieldRows: BriefFieldOverlay[] =
    analysisOverlay && analysisOverlay.briefFields.length > 0
      ? analysisOverlay.briefFields
      : mapBackendBriefFields(briefFields).map((field) => ({
          ...field,
          originalValue: field.value,
          originalConfirmed: field.confirmed,
          provenance: 'backend' as const,
          replyQuote: null,
          acceptedEntryId: null,
        }));

  // Backend-verified contradictions. Rendered only when the backend supplied them; the local
  // verifier never detects contradictions, so offline/demo mode must not imply a backend check.
  const contradictionSection = (
    <ContradictionReview
      contradictions={backendContradictions}
      items={backendItems}
      questions={backendQuestions}
      reviews={contradictionReviews}
      onToggleReview={onToggleContradictionReview ?? (() => {})}
      onOpenQuestion={onOpenContradictionQuestion}
      affectedIds={analysisOverlay?.affectedContradictionIds ?? []}
    />
  );

  const historySection = (
    <ChangeHistory
      entries={changeHistory}
      onOpenReplyMerger={onOpenReplyMerger}
      onFocusItem={onSelectItem}
    />
  );

  useEffect(() => {
    if (!activeItemId) return;
    const el = rowRefs.current[activeItemId];
    if (el) {
      const prefersReduced =
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({
        behavior: prefersReduced ? 'auto' : 'smooth',
        block: 'nearest',
      });
    }
  }, [activeItemId]);

  const filteredItems =
    statusFilter === 'all' ? items : items.filter((item) => item.status === statusFilter);

  const startEditing = (item: BriefItem) => {
    setEditingId(item.id);
    // A missing item has no editable requirement value yet: its display shows the backend's
    // gap statement (or the "To be confirmed" sentinel after being cleared), which is
    // provenance rather than a value to edit. Editing therefore starts from a blank input.
    setDraftValue(item.status === 'missing' ? '' : item.value);
  };

  const commitEdit = (item: BriefItem) => {
    const trimmed = draftValue.trim();
    onUpdateItemValue(item.id, trimmed || 'To be confirmed');
    setEditingId(null);
  };

  if (filteredItems.length === 0) {
    return (
      <div className="space-y-4">
        {contradictionSection}
        {historySection}
        <div
          className="rounded-xl border p-6 text-center text-sm"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--ink-secondary)',
          }}
        >
          No items match this status filter.
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {contradictionSection}
      {historySection}

      {briefFieldRows.length > 0 && (
        <div
          className="rounded-xl border overflow-hidden"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div
            className="px-3.5 py-2 border-b flex items-center justify-between gap-2"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <h3
              className="text-[11px] font-bold uppercase tracking-[0.12em]"
              style={{ color: 'var(--ink-muted)' }}
            >
              Brief fields (from API)
            </h3>
            <span className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              {briefFieldRows.filter((f) => f.confirmed).length}/{briefFieldRows.length} confirmed
            </span>
          </div>

          {analysisOverlay?.hasAcceptedChanges && (
            <div
              className="px-3.5 py-2 border-b text-[11px] leading-relaxed"
              style={{
                backgroundColor: 'var(--status-unclear-bg)',
                borderColor: 'var(--status-unclear-border)',
                color: 'var(--status-unclear-fg)',
              }}
            >
              <strong>Original analysis plus local reply decisions.</strong> Fields marked
              “Accepted reply” use a proposal the user accepted; they are not a fresh backend
              verification. Re-analyse to refresh brief fields, contradictions and metrics.
              {analysisOverlay.hasUnmappedAcceptedChange && (
                <>
                  {' '}
                  At least one accepted change has no unambiguous brief-field link, so the
                  original value below is deliberately left unchanged.
                </>
              )}
            </div>
          )}
          <ul className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
            {briefFieldRows.map((field) => (
              <li
                key={field.key}
                className="px-3.5 py-2.5 flex flex-wrap items-start justify-between gap-x-3 gap-y-1"
                style={{ backgroundColor: 'var(--bg-surface)' }}
              >
                <div className="min-w-0 flex-1">
                  <div
                    className="text-[11px] font-bold uppercase tracking-[0.1em]"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    {field.label}
                  </div>
                  <div
                    className="text-sm font-medium leading-snug"
                    style={{
                      color:
                        field.provenance === 'stale-ambiguous'
                          ? 'var(--status-unclear-fg)'
                          : field.confirmed
                          ? 'var(--ink-primary)'
                          : 'var(--status-missing-fg)',
                    }}
                  >
                    {field.value}
                  </div>

                  {field.provenance === 'accepted-reply' && field.originalValue !== field.value && (
                    <div className="text-[11px] mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                      Original analysis: “{field.originalValue}”
                    </div>
                  )}

                  {field.provenance === 'stale-ambiguous' && (
                    <div className="text-[11px] mt-0.5" style={{ color: 'var(--status-unclear-fg)' }}>
                      Not updated by the accepted reply — this field maps to multiple items or
                      changes. Re-analyse to refresh it.
                    </div>
                  )}

                  {field.provenance === 'accepted-reply' && field.replyQuote && (
                    <div
                      className="text-[11px] mt-1 flex items-start gap-1.5"
                      style={{ color: 'var(--accent-indigo)' }}
                    >
                      <Quote className="w-3 h-3 mt-0.5 shrink-0" aria-hidden />
                      <span>Client reply: “{field.replyQuote}”</span>
                    </div>
                  )}
                  {field.quotes.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {field.quotes.map((q, i) => (
                        <span
                          key={`${field.key}-q${i}`}
                          className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-md border max-w-full"
                          style={{
                            backgroundColor: 'var(--bg-subtle)',
                            borderColor: 'var(--border-strong)',
                            color: 'var(--ink-secondary)',
                          }}
                        >
                          <Quote className="w-3 h-3 shrink-0" aria-hidden />
                          <span className="truncate">“{q}”</span>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                {field.provenance === 'accepted-reply' ? (
                  <span
                    title="Locally accepted from a verified client reply. Not re-verified by a fresh analysis."
                    className="inline-flex items-center font-semibold rounded-full border text-xs px-2.5 py-0.5 select-none shrink-0"
                    style={{
                      color: 'var(--accent-indigo)',
                      backgroundColor: 'var(--accent-indigo-soft)',
                      borderColor: 'var(--accent-indigo)',
                    }}
                  >
                    Accepted reply
                  </span>
                ) : field.provenance === 'stale-ambiguous' ? (
                  <span
                    title="The accepted reply could not be applied unambiguously. The original analysis value is shown."
                    className="inline-flex items-center font-semibold rounded-full border text-xs px-2.5 py-0.5 select-none shrink-0"
                    style={{
                      color: 'var(--status-unclear-fg)',
                      backgroundColor: 'var(--status-unclear-bg)',
                      borderColor: 'var(--status-unclear-border)',
                    }}
                  >
                    Re-analysis needed
                  </span>
                ) : (
                  <span
                    className="inline-flex items-center font-semibold rounded-full border text-xs px-2.5 py-0.5 select-none shrink-0"
                    style={{
                      color: field.confirmed
                        ? 'var(--status-confirmed-fg)'
                        : 'var(--status-missing-fg)',
                      backgroundColor: field.confirmed
                        ? 'var(--status-confirmed-bg)'
                        : 'var(--status-missing-bg)',
                      borderColor: field.confirmed
                        ? 'var(--status-confirmed-border)'
                        : 'var(--status-missing-border)',
                    }}
                  >
                    {field.confirmed ? 'Confirmed' : 'To be confirmed'}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {CATEGORY_ORDER.map((category) => {
        const categoryItems = filteredItems.filter((item) => item.category === category);
        if (categoryItems.length === 0) return null;

        return (
          <div key={category} className="space-y-1.5">
            {/* Sticky Category Section Header (No invented card titles) */}
            <div
              className="sticky top-0 z-10 py-1.5 px-1 flex items-center justify-between border-b backdrop-blur-sm"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--bg-surface) 92%, transparent)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <h3
                className="text-[11px] font-bold uppercase tracking-[0.12em]"
                style={{ color: 'var(--ink-muted)' }}
              >
                {category}
              </h3>
              <span className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
                {categoryItems.length}
              </span>
            </div>

            <div className="divide-y rounded-xl border overflow-hidden" style={{ borderColor: 'var(--border-subtle)' }}>
              {categoryItems.map((item) => {
                const isActive = activeItemId === item.id || hoveredItemId === item.id;
                const isEditing = editingId === item.id;
                const isExpanded = expandedQuoteId === item.id;
                const isLockedMissing =
                  item.status === 'missing' && !item.edited_by_user;

                return (
                  <div
                    key={`${item.id}-${item.hallucination_caught ? replayKey : 0}`}
                    ref={(el) => {
                      rowRefs.current[item.id] = el;
                    }}
                    onClick={() => onSelectItem(item.id)}
                    onMouseEnter={() => onHoverItem(item.id)}
                    onMouseLeave={() => onHoverItem(null)}
                    className={`group px-3.5 py-2.5 min-h-[52px] transition-colors cursor-pointer ${
                      item.hallucination_caught ? 'animate-hallucination-catch' : ''
                    }`}
                    style={{
                      backgroundColor: isActive
                        ? 'var(--accent-indigo-soft)'
                        : item.hallucination_caught
                        ? 'var(--status-missing-bg)'
                        : 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                      boxShadow: isActive ? 'inset 3px 0 0 var(--accent-indigo)' : 'none',
                    }}
                  >
                    {isEditing ? (
                      <div
                        className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="text"
                          value={draftValue}
                          onChange={(e) => setDraftValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commitEdit(item);
                            if (e.key === 'Escape') setEditingId(null);
                          }}
                          placeholder="Enter confirmed detail..."
                          autoFocus
                          aria-label={`Edit ${category} value`}
                          className="flex-1 rounded-lg border px-2.5 py-1 text-sm font-medium"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            borderColor: 'var(--accent-indigo)',
                            color: 'var(--ink-primary)',
                          }}
                        />
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => commitEdit(item)}
                            className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-lg text-white cursor-pointer"
                            style={{ backgroundColor: 'var(--accent-indigo)' }}
                          >
                            <Check className="w-3.5 h-3.5" aria-hidden />
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="text-xs font-medium px-2 py-1 rounded-lg border cursor-pointer"
                            style={{
                              borderColor: 'var(--border-strong)',
                              color: 'var(--ink-secondary)',
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                        {/* Left cluster: Status icon+label + Bold Value */}
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <div className="shrink-0">
                            <StatusBadge status={item.status} size="sm" />
                          </div>

                          <div className="min-w-0 flex items-center gap-1.5">
                            {isLockedMissing && (
                              <Lock
                                className="w-3.5 h-3.5 shrink-0"
                                style={{ color: 'var(--status-missing-fg)' }}
                                aria-hidden
                              />
                            )}
                            <span
                              className={`text-[14px] font-semibold leading-snug truncate ${
                                isLockedMissing ? 'italic' : ''
                              }`}
                              style={{
                                color: isLockedMissing
                                  ? 'var(--status-missing-fg)'
                                  : 'var(--ink-primary)',
                              }}
                              title={item.value}
                            >
                              {item.status === 'confirmed' && item.source_quote ? (
                                <ParaphraseDiffText
                                  value={item.value}
                                  sourceQuote={item.source_quote}
                                />
                              ) : (
                                item.value
                              )}
                            </span>
                          </div>
                        </div>

                        {/* Right cluster: Adjacent Quote Chip + Edited badge + Hover Pencil */}
                        <div
                          className="flex items-center gap-1.5 shrink-0"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {item.hallucination_caught && (
                            <span
                              className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-md border line-through"
                              style={{
                                color: 'var(--status-missing-fg)',
                                backgroundColor: 'var(--bg-surface)',
                                borderColor: 'var(--status-missing-border)',
                              }}
                              title={`Rejected AI quote: "${item.rejected_quote}"`}
                            >
                              quote not found in source
                            </span>
                          )}

                          {item.source_quote && (
                            <button
                              type="button"
                              onClick={() => {
                                setExpandedQuoteId(isExpanded ? null : item.id);
                                onSelectItem(item.id);
                              }}
                              title={`Source quote: "${item.source_quote}"`}
                              className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-md border max-w-[170px] cursor-pointer"
                              style={{
                                backgroundColor: 'var(--bg-subtle)',
                                borderColor: 'var(--border-strong)',
                                color: 'var(--ink-secondary)',
                              }}
                            >
                              <Quote className="w-3 h-3 shrink-0" aria-hidden />
                              <span className="truncate">“{item.source_quote}”</span>
                              {isExpanded ? (
                                <ChevronUp className="w-3 h-3 shrink-0" aria-hidden />
                              ) : (
                                <ChevronDown className="w-3 h-3 shrink-0" aria-hidden />
                              )}
                            </button>
                          )}

                          {item.edited_by_user && (
                            <span
                              className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded"
                              style={{
                                color: 'var(--accent-indigo)',
                                backgroundColor: 'var(--accent-indigo-soft)',
                              }}
                            >
                              Edited
                            </span>
                          )}

                          {item.status === 'unclear' && (
                            <button
                              type="button"
                              onClick={() => onToggleStatus(item.id)}
                              className="opacity-85 hover:opacity-100 focus:opacity-100 text-[11px] font-semibold px-2 py-0.5 rounded border cursor-pointer transition-opacity"
                              style={{
                                color: 'var(--status-confirmed-fg)',
                                backgroundColor: 'var(--status-confirmed-bg)',
                                borderColor: 'var(--status-confirmed-border)',
                              }}
                            >
                              Confirm
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => startEditing(item)}
                            aria-label={`Edit ${item.value}`}
                            title="Edit value"
                            className="opacity-85 hover:opacity-100 focus:opacity-100 p-1.5 rounded-md border cursor-pointer transition-opacity"
                            style={{
                              backgroundColor: 'var(--bg-canvas)',
                              borderColor: 'var(--border-strong)',
                              color: 'var(--ink-secondary)',
                            }}
                          >
                            <Edit2 className="w-3.5 h-3.5" aria-hidden />
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Expanded Full Quote View */}
                    {isExpanded && item.source_quote && !isEditing && (
                      <div
                        className="mt-2 pt-2 border-t text-xs flex items-start gap-1.5"
                        style={{
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--ink-secondary)',
                        }}
                      >
                        <Quote className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden />
                        <span>Full cited quote: “{item.source_quote}”</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
};
