import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, ChevronDown, ChevronUp, Edit2, Lock, Quote } from 'lucide-react';
import { normalizeText } from '../engine/verifier';
import type { BriefCategory, BriefItem, BriefStatus, ContradictionItem } from '../types/brief';
import { StatusBadge } from './StatusBadge';

interface DraftBriefTabProps {
  items: BriefItem[];
  contradictions?: ContradictionItem[];
  statusFilter: 'all' | BriefStatus;
  activeItemId: string | null;
  hoveredItemId: string | null;
  replayKey: number;
  onSelectItem: (itemId: string) => void;
  onHoverItem: (itemId: string | null) => void;
  onUpdateItemValue: (itemId: string, newValue: string) => void;
  onToggleStatus: (itemId: string) => void;
  onResetFilter?: () => void;
  onAskClient?: (itemId: string) => void;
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
  contradictions = [],
  statusFilter,
  activeItemId,
  hoveredItemId,
  replayKey,
  onSelectItem,
  onHoverItem,
  onUpdateItemValue,
  onToggleStatus,
  onResetFilter,
  onAskClient,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftValue, setDraftValue] = useState('');
  const [expandedQuoteId, setExpandedQuoteId] = useState<string | null>(null);
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});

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
    setDraftValue(item.value === 'To be confirmed' ? '' : item.value);
  };

  const commitEdit = (item: BriefItem) => {
    const trimmed = draftValue.trim();
    onUpdateItemValue(item.id, trimmed || 'To be confirmed');
    setEditingId(null);
  };

  if (filteredItems.length === 0) {
    return (
      <div
        className="rounded-xl border p-6 text-center text-sm space-y-3"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--ink-secondary)',
        }}
      >
        <p>No items match this status filter.</p>
        {onResetFilter && (
          <button
            type="button"
            onClick={onResetFilter}
            className="text-xs font-semibold px-3 py-1.5 rounded-lg border cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-strong)',
              color: 'var(--accent-primary)',
            }}
          >
            Show all items
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {contradictions.length > 0 && (
        <div
          role="alert"
          className="rounded-xl border p-3 space-y-1.5"
          style={{
            backgroundColor: 'var(--status-unclear-bg)',
            borderColor: 'var(--status-unclear-border)',
            color: 'var(--status-unclear-fg)',
          }}
        >
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden />
            <span>
              {contradictions.length}{' '}
              {contradictions.length === 1 ? 'Contradiction Detected' : 'Contradictions Detected'}
            </span>
          </div>
          {contradictions.map((c) => (
            <p key={c.id} className="text-xs leading-relaxed" style={{ color: 'var(--ink-primary)' }}>
              {c.description}
            </p>
          ))}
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
                  item.status === 'missing' &&
                  item.value === 'To be confirmed' &&
                  !item.edited_by_user;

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
                      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                        {/* Left cluster: Status icon+label + Bold Value */}
                        <div className="w-full sm:w-auto sm:flex-1 flex items-center gap-2.5 min-w-0">
                          <div className="shrink-0">
                            <StatusBadge status={item.status} size="sm" />
                          </div>

                          <div className="min-w-0 flex-1 flex flex-wrap items-center gap-1.5">
                            {isLockedMissing && (
                              <Lock
                                className="w-3.5 h-3.5 shrink-0"
                                style={{ color: 'var(--status-missing-fg)' }}
                                aria-hidden
                              />
                            )}
                            {isLockedMissing && item.label && (
                              <span
                                className="text-xs font-semibold shrink-0"
                                style={{ color: 'var(--ink-primary)' }}
                              >
                                {item.label}:
                              </span>
                            )}
                            <span
                              className={`text-[14px] font-semibold leading-snug break-words sm:truncate ${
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
                          className="flex flex-wrap items-center gap-1.5 shrink-0 max-w-full"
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

                          {typeof item.confidence === 'number' && (
                            <span
                              className="text-[10px] font-semibold px-1.5 py-0.5 rounded border tabular-nums"
                              style={{
                                backgroundColor: 'var(--bg-canvas)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--ink-muted)',
                              }}
                              title={`Confidence: ${Math.round(item.confidence * 100)}%`}
                            >
                              {Math.round(item.confidence * 100)}%
                            </span>
                          )}

                          {isLockedMissing && onAskClient && (
                            <button
                              type="button"
                              onClick={() => onAskClient(item.id)}
                              className="text-[11px] font-semibold px-2 py-0.5 rounded border cursor-pointer"
                              style={{
                                color: 'var(--status-missing-fg)',
                                backgroundColor: 'var(--status-missing-bg)',
                                borderColor: 'var(--status-missing-border)',
                              }}
                            >
                              Ask the client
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
