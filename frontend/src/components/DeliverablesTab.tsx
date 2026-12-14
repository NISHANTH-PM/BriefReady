import React from 'react';
import { Check, CheckSquare, Copy, Square } from 'lucide-react';
import type { BriefItem } from '../types/brief';
import { StatusBadge } from './StatusBadge';

interface DeliverablesTabProps {
  items: BriefItem[];
  onToggleCheck: (itemId: string) => void;
  onCopyChecklist: (markdown: string) => void;
  copiedKey: string | null;
}

export const DeliverablesTab: React.FC<DeliverablesTabProps> = ({
  items,
  onToggleCheck,
  onCopyChecklist,
  copiedKey,
}) => {
  const deliverableItems = items.filter(
    (item) => item.category === 'Deliverables' || item.category === 'Features'
  );

  const buildMarkdown = () => {
    if (deliverableItems.length === 0) return '- [ ] No deliverables confirmed yet';
    return deliverableItems
      .map((item) => {
        const mark = item.checked ? 'x' : ' ';
        const statusLabel = item.status.toUpperCase();
        return `- [${mark}] **${item.label}**: ${item.value} (${statusLabel})`;
      })
      .join('\n');
  };

  const completedCount = deliverableItems.filter((i) => i.checked).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold" style={{ color: 'var(--ink-primary)' }}>
            Deliverables &amp; Scope Checklist
          </h3>
          <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
            {completedCount} of {deliverableItems.length} checked · Unverified items stay locked until confirmed
          </p>
        </div>

        <button
          type="button"
          onClick={() => onCopyChecklist(buildMarkdown())}
          className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg border cursor-pointer transition-colors"
          style={{
            backgroundColor:
              copiedKey === 'checklist' ? 'var(--status-confirmed-bg)' : 'var(--bg-surface)',
            borderColor:
              copiedKey === 'checklist' ? 'var(--status-confirmed-border)' : 'var(--border-strong)',
            color:
              copiedKey === 'checklist' ? 'var(--status-confirmed-fg)' : 'var(--ink-primary)',
          }}
        >
          {copiedKey === 'checklist' ? (
            <>
              <Check className="w-3.5 h-3.5" aria-hidden />
              Copied checklist
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" aria-hidden />
              Copy Checklist
            </>
          )}
        </button>
      </div>

      {deliverableItems.length === 0 ? (
        <div
          className="rounded-xl border p-6 text-center text-sm"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--ink-secondary)',
          }}
        >
          No deliverables or features were extracted yet.
        </div>
      ) : (
        <ul className="space-y-2.5">
          {deliverableItems.map((item) => {
            const isChecked = Boolean(item.checked);
            return (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => onToggleCheck(item.id)}
                  aria-pressed={isChecked}
                  className="w-full text-left rounded-xl border p-3.5 flex items-start justify-between gap-3 cursor-pointer transition-colors"
                  style={{
                    backgroundColor: isChecked ? 'var(--bg-subtle)' : 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <div className="flex items-start gap-3 min-w-0">
                    {isChecked ? (
                      <CheckSquare
                        className="w-4 h-4 mt-0.5 shrink-0"
                        style={{ color: 'var(--accent-primary)' }}
                        aria-hidden
                      />
                    ) : (
                      <Square
                        className="w-4 h-4 mt-0.5 shrink-0"
                        style={{ color: 'var(--ink-muted)' }}
                        aria-hidden
                      />
                    )}
                    <div className="min-w-0">
                      <div
                        className={`text-sm font-medium ${isChecked ? 'line-through opacity-70' : ''}`}
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {item.value}
                      </div>
                      <div className="text-xs mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                        {item.label}
                        {item.source_quote ? ` · Quote: “${item.source_quote}”` : ''}
                        {item.reply_quote ? ` · Reply: “${item.reply_quote}”` : ''}
                      </div>
                    </div>
                  </div>

                  <StatusBadge status={item.status} size="sm" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};
