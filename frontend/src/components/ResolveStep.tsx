import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronLeft,
  Copy,
  Edit2,
  HelpCircle,
  Quote,
  SkipForward,
} from 'lucide-react';
import type { BriefItem } from '../types/brief';
import { StatusBadge } from './StatusBadge';

interface ResolveStepProps {
  unresolvedItems: BriefItem[];
  currentIndex: number;
  copiedKey: string | null;
  onChangeIndex: (idx: number) => void;
  onFocusItem: (itemId: string) => void;
  onAcceptItem: (itemId: string) => void;
  onUpdateItemValue: (itemId: string, newValue: string) => void;
  onAskClient: (question: string, key: string) => void;
  onGoToSend: () => void;
}

export const ResolveStep: React.FC<ResolveStepProps> = ({
  unresolvedItems,
  currentIndex,
  copiedKey,
  onChangeIndex,
  onFocusItem,
  onAcceptItem,
  onUpdateItemValue,
  onAskClient,
  onGoToSend,
}) => {
  const safeIndex =
    unresolvedItems.length > 0 ? Math.min(currentIndex, unresolvedItems.length - 1) : 0;
  const item = unresolvedItems[safeIndex] ?? null;

  const [isEditing, setIsEditing] = useState(false);
  const [draftValue, setDraftValue] = useState('');

  useEffect(() => {
    setIsEditing(false);
    setDraftValue('');
    if (item) {
      onFocusItem(item.id);
    }
  }, [item?.id]);

  if (!item) {
    return (
      <div
        className="rounded-xl border p-6 text-center space-y-4"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--status-confirmed-border)',
        }}
      >
        <div
          className="w-12 h-12 rounded-full mx-auto flex items-center justify-center"
          style={{
            backgroundColor: 'var(--status-confirmed-bg)',
            color: 'var(--status-confirmed-fg)',
          }}
        >
          <CheckCircle2 className="w-6 h-6" aria-hidden />
        </div>
        <div className="space-y-1">
          <h3 className="font-display text-lg font-semibold" style={{ color: 'var(--ink-primary)' }}>
            All issues resolved!
          </h3>
          <p className="text-sm" style={{ color: 'var(--ink-secondary)' }}>
            Every item is confirmed. You are ready to copy and send your client brief.
          </p>
        </div>
        <button
          type="button"
          onClick={onGoToSend}
          className="inline-flex items-center gap-2 text-sm font-semibold px-4 py-2.5 rounded-xl text-white cursor-pointer"
          style={{ backgroundColor: 'var(--accent-primary)' }}
        >
          <span>Continue to Send</span>
          <ArrowRight className="w-4 h-4" aria-hidden />
        </button>
      </div>
    );
  }

  const questionText =
    item.question ||
    (item.status === 'missing'
      ? `Could you confirm the details for "${item.label}"?`
      : `Could you clarify what "${item.source_quote || item.value}" means for this project?`);

  const handleNext = () => {
    if (safeIndex < unresolvedItems.length - 1) {
      onChangeIndex(safeIndex + 1);
    } else {
      onGoToSend();
    }
  };

  const handlePrev = () => {
    if (safeIndex > 0) {
      onChangeIndex(safeIndex - 1);
    }
  };

  const startEdit = () => {
    setDraftValue(item.value === 'To be confirmed' ? '' : item.value);
    setIsEditing(true);
  };

  const saveEdit = () => {
    const trimmed = draftValue.trim();
    if (trimmed) {
      onUpdateItemValue(item.id, trimmed);
      setIsEditing(false);
    }
  };

  return (
    <div
      className="rounded-xl border p-4 sm:p-5 space-y-4"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
        boxShadow: 'var(--shadow-card)',
      }}
    >
      {/* Header: Progress + Category */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center gap-2">
          <StatusBadge status={item.status} size="sm" />
          <span
            className="text-xs font-bold uppercase tracking-wider"
            style={{ color: 'var(--ink-muted)' }}
          >
            {item.category} · {item.label}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {typeof item.confidence === 'number' && (
            <span
              className="text-[11px] font-semibold px-2 py-0.5 rounded-full border tabular-nums"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--ink-secondary)',
              }}
            >
              {Math.round(item.confidence * 100)}% confidence
            </span>
          )}
          <span className="text-xs font-semibold tabular-nums" style={{ color: 'var(--ink-secondary)' }}>
            Issue {safeIndex + 1} of {unresolvedItems.length}
          </span>
        </div>
      </div>

      {/* Current Value / Plain-language Label */}
      <div className="space-y-2">
        <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--ink-muted)' }}>
          Current finding
        </div>
        {isEditing ? (
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={draftValue}
              onChange={(e) => setDraftValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') saveEdit();
                if (e.key === 'Escape') setIsEditing(false);
              }}
              placeholder="Enter confirmed detail..."
              autoFocus
              aria-label={`Edit ${item.label}`}
              className="flex-1 rounded-lg border px-3 py-2 text-sm font-medium"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--accent-primary)',
                color: 'var(--ink-primary)',
              }}
            />
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={saveEdit}
                className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg text-white cursor-pointer"
                style={{ backgroundColor: 'var(--accent-primary)' }}
              >
                <Check className="w-3.5 h-3.5" aria-hidden />
                Save &amp; Confirm
              </button>
              <button
                type="button"
                onClick={() => setIsEditing(false)}
                className="text-xs font-medium px-3 py-2 rounded-lg border cursor-pointer"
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
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-base font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {item.status === 'missing' && item.value === 'To be confirmed'
                ? 'To be confirmed'
                : item.value}
            </p>
            {item.status === 'missing' && (
              <span
                className="text-[11px] font-semibold px-2 py-0.5 rounded-md border"
                style={{
                  backgroundColor: 'var(--status-missing-bg)',
                  borderColor: 'var(--status-missing-border)',
                  color: 'var(--status-missing-fg)',
                }}
              >
                Ask the client
              </span>
            )}
          </div>
        )}
      </div>

      {/* Exact Quote if present */}
      {item.source_quote && (
        <div
          className="rounded-lg border p-3 flex items-start gap-2.5"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <Quote className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--accent-primary)' }} aria-hidden />
          <div className="space-y-0.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--ink-muted)' }}>
              Client&apos;s exact words
            </div>
            <p className="text-sm italic" style={{ color: 'var(--ink-primary)' }}>
              &ldquo;{item.source_quote}&rdquo;
            </p>
          </div>
        </div>
      )}

      {/* Suggested Question */}
      <div
        className="rounded-lg border p-3 flex items-start gap-2.5"
        style={{
          backgroundColor: 'var(--accent-primary-soft)',
          borderColor: 'var(--accent-primary-border)',
        }}
      >
        <HelpCircle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--accent-primary)' }} aria-hidden />
        <div className="space-y-0.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--accent-primary)' }}>
            Suggested question to ask the client
          </div>
          <p className="text-sm font-medium" style={{ color: 'var(--ink-primary)' }}>
            {questionText}
          </p>
        </div>
      </div>

      {/* Action Buttons: Accept / Edit / Ask client / Skip + Prev/Next */}
      <div className="pt-2 flex flex-wrap items-center justify-between gap-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="flex flex-wrap items-center gap-2">
          {item.status === 'unclear' && (
            <button
              type="button"
              onClick={() => onAcceptItem(item.id)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg text-white cursor-pointer"
              style={{ backgroundColor: 'var(--status-confirmed-fg)' }}
            >
              <Check className="w-3.5 h-3.5" aria-hidden />
              Accept as confirmed
            </button>
          )}

          <button
            type="button"
            onClick={startEdit}
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg border cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-strong)',
              color: 'var(--ink-primary)',
            }}
          >
            <Edit2 className="w-3.5 h-3.5" aria-hidden />
            Edit
          </button>

          <button
            type="button"
            onClick={() => {
              onAskClient(questionText, `resolve-q-${item.id}`);
              handleNext();
            }}
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg border cursor-pointer"
            style={{
              backgroundColor: 'var(--accent-primary-soft)',
              borderColor: 'var(--accent-primary-border)',
              color: 'var(--accent-primary)',
            }}
          >
            <Copy className="w-3.5 h-3.5" aria-hidden />
            {copiedKey === `resolve-q-${item.id}` ? 'Copied question!' : 'Ask client (copy Q)'}
          </button>

          <button
            type="button"
            onClick={handleNext}
            className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-2 rounded-lg border cursor-pointer"
            style={{
              backgroundColor: 'transparent',
              borderColor: 'var(--border-subtle)',
              color: 'var(--ink-secondary)',
            }}
          >
            <SkipForward className="w-3.5 h-3.5" aria-hidden />
            Skip
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={safeIndex === 0}
            onClick={handlePrev}
            aria-label="Previous issue"
            className={`inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-2 rounded-lg border ${
              safeIndex === 0 ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'
            }`}
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-strong)',
              color: 'var(--ink-primary)',
            }}
          >
            <ChevronLeft className="w-3.5 h-3.5" aria-hidden />
            Prev
          </button>
          <button
            type="button"
            onClick={handleNext}
            className="inline-flex items-center gap-1 text-xs font-semibold px-3 py-2 rounded-lg text-white cursor-pointer"
            style={{ backgroundColor: 'var(--accent-primary)' }}
          >
            <span>{safeIndex < unresolvedItems.length - 1 ? 'Next' : 'Finish to Send'}</span>
            <ArrowRight className="w-3.5 h-3.5" aria-hidden />
          </button>
        </div>
      </div>
    </div>
  );
};
