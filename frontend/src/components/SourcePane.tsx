import React, { useEffect, useMemo, useRef } from 'react';
import { AlertTriangle, CheckCircle2, Edit3, FileText, Lock, Sparkles } from 'lucide-react';
import { SAMPLE_INPUTS } from '../data/samples';
import { findQuoteRange } from '../engine/verifier';
import type { BriefItem, BriefStatus } from '../types/brief';

interface SourcePaneProps {
  mode: 'input' | 'analyzed';
  sourceText: string;
  items: BriefItem[];
  activeItemId: string | null;
  hoveredItemId: string | null;
  errorMsg: string | null;
  isLoading?: boolean;
  onChangeText: (text: string) => void;
  onBuildBrief: (text?: string) => void;
  onClear?: () => void;
  onSwitchToEdit: () => void;
  onSelectItem: (itemId: string) => void;
  onHoverItem: (itemId: string | null) => void;
}

interface TextSegment {
  text: string;
  itemId?: string;
  status?: BriefStatus;
}

export const SourcePane: React.FC<SourcePaneProps> = ({
  mode,
  sourceText,
  items,
  activeItemId,
  hoveredItemId,
  errorMsg,
  isLoading = false,
  onChangeText,
  onBuildBrief,
  onClear,
  onSwitchToEdit,
  onSelectItem,
  onHoverItem,
}) => {
  const markRefs = useRef<Record<string, HTMLElement | null>>({});

  // Smooth-scroll left pane to the exact quote when a row on the right is clicked
  useEffect(() => {
    if (mode !== 'analyzed' || !activeItemId) return;
    const el = markRefs.current[activeItemId];
    if (el) {
      const prefersReduced =
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({
        behavior: prefersReduced ? 'auto' : 'smooth',
        block: 'center',
      });
    }
  }, [activeItemId, mode]);

  const segments = useMemo<TextSegment[]>(() => {
    if (mode !== 'analyzed' || !sourceText.trim()) return [];
    const matches: Array<{
      start: number;
      end: number;
      itemId: string;
      status: BriefStatus;
    }> = [];

    for (const item of items) {
      if (item.status === 'missing' || !item.source_quote) continue;
      let range = null;
      if (
        item.start_offset != null &&
        item.end_offset != null &&
        item.start_offset >= 0 &&
        item.end_offset <= sourceText.length &&
        sourceText.slice(item.start_offset, item.end_offset) === item.source_quote
      ) {
        range = { start: item.start_offset, end: item.end_offset };
      } else {
        range = findQuoteRange(sourceText, item.source_quote);
      }
      if (range) {
        matches.push({
          ...range,
          itemId: item.id,
          status: item.status,
        });
      }
    }

    matches.sort((a, b) => a.start - b.start || a.end - b.end);

    const nonOverlapping: typeof matches = [];
    let cursor = 0;
    for (const m of matches) {
      if (m.start >= cursor) {
        nonOverlapping.push(m);
        cursor = m.end;
      }
    }

    const result: TextSegment[] = [];
    let pos = 0;
    for (const m of nonOverlapping) {
      if (m.start > pos) {
        result.push({ text: sourceText.slice(pos, m.start) });
      }
      result.push({
        text: sourceText.slice(m.start, m.end),
        itemId: m.itemId,
        status: m.status,
      });
      pos = m.end;
    }
    if (pos < sourceText.length) {
      result.push({ text: sourceText.slice(pos) });
    }

    return result;
  }, [mode, sourceText, items]);

  const hasEvidenceConnection = Boolean(hoveredItemId || activeItemId);

  return (
    <section
      aria-label="Client message"
      className="flex flex-col h-full rounded-xl border overflow-hidden transition-shadow"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: hasEvidenceConnection ? 'var(--accent-indigo)' : 'var(--border-subtle)',
        boxShadow: hasEvidenceConnection
          ? '0 0 0 2px var(--accent-indigo-soft), var(--shadow-card)'
          : 'var(--shadow-card)',
      }}
    >
      {/* Pane Header */}
      <div
        className="px-4 py-3 border-b flex items-center justify-between gap-2 shrink-0"
        style={{
          backgroundColor: 'var(--bg-subtle)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-2">
          <FileText className="w-4 h-4" style={{ color: 'var(--accent-indigo)' }} aria-hidden />
          <h2 className="text-sm font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {mode === 'input' ? 'Paste Client Message' : 'Source Client Message'}
          </h2>
        </div>

        {mode === 'analyzed' && (
          <button
            type="button"
            onClick={onSwitchToEdit}
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-lg border cursor-pointer transition-colors"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-strong)',
              color: 'var(--ink-primary)',
            }}
          >
            <Edit3 className="w-3.5 h-3.5" aria-hidden />
            Edit message / Re-analyze
          </button>
        )}
      </div>

      {/* Unified Body: Input State OR Analyzed Read-Only Annotated Document */}
      {mode === 'input' ? (
        <div className="flex-1 flex flex-col p-4 gap-3 min-h-0 overflow-y-auto">
          <p className="text-xs shrink-0" style={{ color: 'var(--ink-secondary)' }}>
            Paste any client chat, email, or DM — we verify every claim against exact quotes.
          </p>

          {/* Sample Chips */}
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <span className="text-xs font-semibold mr-1" style={{ color: 'var(--ink-muted)' }}>
              Samples:
            </span>
            {SAMPLE_INPUTS.map((sample) => {
              const selected = sourceText.trim() === sample.text.trim();
              return (
                <button
                  key={sample.id}
                  type="button"
                  onClick={() => onChangeText(sample.text)}
                  className="text-xs font-semibold px-2.5 py-1 rounded-lg border cursor-pointer transition-colors"
                  style={{
                    backgroundColor: selected ? 'var(--accent-indigo-soft)' : 'var(--bg-subtle)',
                    borderColor: selected ? 'var(--accent-indigo)' : 'var(--border-strong)',
                    color: selected ? 'var(--accent-indigo)' : 'var(--ink-primary)',
                  }}
                >
                  {sample.title}
                </button>
              );
            })}
            {sourceText.trim().length > 0 && (
              <button
                type="button"
                disabled={isLoading}
                onClick={() => (onClear ? onClear() : onChangeText(''))}
                className="ml-auto text-xs font-semibold px-2.5 py-1 rounded-lg border cursor-pointer transition-colors disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--ink-secondary)',
                }}
              >
                Clear
              </button>
            )}
          </div>

          {/* Large Full-Height Paste Area (Humanist Sans, NOT Monospace) */}
          <label htmlFor="client-request-textarea" className="sr-only">
            Paste client chat, email, or DM
          </label>
          <textarea
            id="client-request-textarea"
            value={sourceText}
            onChange={(e) => onChangeText(e.target.value)}
            placeholder='Paste a messy client chat, email, or DM here — e.g. "Build a modern website quickly. Needs to look clean and work on phones."'
            className="flex-1 min-h-[220px] w-full rounded-xl border p-4 text-[15px] leading-relaxed resize-none"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: errorMsg ? 'var(--status-missing-border)' : 'var(--border-strong)',
              color: 'var(--ink-primary)',
            }}
          />

          {errorMsg && (
            <div
              role="alert"
              className="text-xs font-semibold px-3 py-2 rounded-lg border shrink-0 flex flex-wrap items-center justify-between gap-2"
              style={{
                color: 'var(--status-missing-fg)',
                backgroundColor: 'var(--status-missing-bg)',
                borderColor: 'var(--status-missing-border)',
              }}
            >
              <span>{errorMsg}</span>
              <button
                type="button"
                onClick={() => onChangeText(SAMPLE_INPUTS[0].text)}
                className="underline font-bold cursor-pointer"
              >
                Load sample
              </button>
            </div>
          )}

          {/* Primary CTA */}
          <button
            type="button"
            disabled={isLoading}
            onClick={() => onBuildBrief()}
            className={`w-full inline-flex items-center justify-center gap-2 text-sm font-semibold px-5 py-3 rounded-xl text-white transition-colors shrink-0 ${
              isLoading ? 'opacity-65 cursor-not-allowed' : 'cursor-pointer'
            }`}
            style={{ backgroundColor: 'var(--accent-indigo)' }}
          >
            <Sparkles className="w-4 h-4" aria-hidden />
            {isLoading ? 'Analyzing...' : 'Build my brief'}
          </button>
        </div>
      ) : (
        /* ANALYZED STATE: Read-only annotated document with highlights */
        <div className="flex-1 flex flex-col min-h-0">
          <div
            className="px-4 py-2 border-b flex flex-wrap items-center gap-4 text-xs shrink-0"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--ink-secondary)',
            }}
          >
            <span className="inline-flex items-center gap-1.5 font-medium">
              <CheckCircle2
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: 'var(--status-confirmed-fg)' }}
                aria-hidden
              />
              Confirmed quote
            </span>
            <span className="inline-flex items-center gap-1.5 font-medium">
              <AlertTriangle
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: 'var(--status-unclear-fg)' }}
                aria-hidden
              />
              Unclear term
            </span>
            <span className="inline-flex items-center gap-1.5 font-medium">
              <Lock
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: 'var(--status-missing-fg)' }}
                aria-hidden
              />
              Missing (no quote)
            </span>
            <span className="ml-auto text-[11px] hidden sm:inline" style={{ color: 'var(--ink-muted)' }}>
              Click any highlight to jump to its row
            </span>
          </div>

          <div className="flex-1 p-5 overflow-y-auto">
            <div
              className="text-[15.5px] leading-[1.9] whitespace-pre-wrap break-words"
              style={{ color: 'var(--ink-primary)' }}
            >
              {segments.map((seg, index) => {
                if (!seg.itemId || !seg.status) {
                  return <span key={index}>{seg.text}</span>;
                }

                const isHighlighted =
                  activeItemId === seg.itemId || hoveredItemId === seg.itemId;
                const isConfirmed = seg.status === 'confirmed';

                return (
                  <mark
                    key={`${seg.itemId}-${index}`}
                    ref={(el) => {
                      if (seg.itemId) markRefs.current[seg.itemId] = el;
                    }}
                    role="button"
                    tabIndex={0}
                    onClick={() => seg.itemId && onSelectItem(seg.itemId)}
                    onMouseEnter={() => seg.itemId && onHoverItem(seg.itemId)}
                    onMouseLeave={() => onHoverItem(null)}
                    onFocus={() => seg.itemId && onHoverItem(seg.itemId)}
                    onBlur={() => onHoverItem(null)}
                    onKeyDown={(e) => {
                      if ((e.key === 'Enter' || e.key === ' ') && seg.itemId) {
                        e.preventDefault();
                        onSelectItem(seg.itemId);
                      }
                    }}
                    aria-label={`${isConfirmed ? 'Confirmed' : 'Unclear'} quote: ${seg.text}`}
                    className={`rounded px-1 py-0.5 cursor-pointer transition-all inline ${
                      isHighlighted ? 'animate-quote-pulse ring-2 ring-offset-1' : ''
                    }`}
                    style={{
                      backgroundColor: isConfirmed
                        ? 'var(--status-confirmed-bg)'
                        : 'var(--status-unclear-bg)',
                      color: isConfirmed
                        ? 'var(--status-confirmed-fg)'
                        : 'var(--status-unclear-fg)',
                      borderBottom: `2px solid ${
                        isConfirmed
                          ? 'var(--status-confirmed-border)'
                          : 'var(--status-unclear-border)'
                      }`,
                      outlineColor: 'var(--accent-indigo)',
                    }}
                  >
                    {seg.text}
                  </mark>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
