import React from 'react';
import { Check, CheckSquare, Copy, Square } from 'lucide-react';
import { isDeadlineCommitment } from '../engine/temporal';
import type { BriefChecklistItem, BriefField, BriefItem } from '../types/brief';
import { StatusBadge } from './StatusBadge';

interface DeliverablesTabProps {
  items: BriefItem[];
  checklist?: BriefChecklistItem[];
  briefFields?: Record<string, BriefField>;
  projectType?: string;
  onToggleCheck: (itemId: string) => void;
  onToggleChecklist?: (itemId: string) => void;
  onCopyChecklist: (markdown: string) => void;
  copiedKey: string | null;
}

export const DeliverablesTab: React.FC<DeliverablesTabProps> = ({
  items,
  checklist,
  briefFields,
  projectType,
  onToggleCheck,
  onToggleChecklist,
  onCopyChecklist,
  copiedKey,
}) => {
  const fallbackChecklist: BriefChecklistItem[] = items
    .filter(
      (item) =>
        item.category === 'Deliverables' ||
        item.category === 'Features' ||
        isDeadlineCommitment(item)
    )
    .map((item) => ({
      id: item.id,
      key: item.id,
      label: item.label,
      category: item.category,
      status: item.status,
      checked: Boolean(item.checked),
      text: item.value,
      quote: item.source_quote || null,
      linked_item_id: item.id,
    }));

  const usingBackendChecklist = Boolean(checklist && checklist.length > 0);
  const displayChecklist = checklist && checklist.length > 0 ? checklist : fallbackChecklist;
  const deadlineField = briefFields?.deadline;
  const projectLabel = projectType
    ? `${projectType.charAt(0).toUpperCase()}${projectType.slice(1)}`
    : 'Project';

  const buildMarkdown = () => {
    if (displayChecklist.length === 0) return '- [ ] No deliverables confirmed yet';
    return displayChecklist
      .map((item) => {
        const mark = item.checked ? 'x' : ' ';
        const statusLabel = item.status.toUpperCase();
        return `- [${mark}] **${item.label}**: ${item.text} (${statusLabel})`;
      })
      .join('\n');
  };

  const completedCount = displayChecklist.filter((i) => i.checked).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {projectLabel} Deliverables &amp; Scope Checklist
          </h3>
          <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
            {completedCount} of {displayChecklist.length} checked · Unverified items stay locked until confirmed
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

      {deadlineField && (
        <div
          className="rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
          style={{
            backgroundColor: deadlineField.confirmed
              ? 'var(--status-confirmed-bg)'
              : 'var(--status-missing-bg)',
            borderColor: deadlineField.confirmed
              ? 'var(--status-confirmed-border)'
              : 'var(--status-missing-border)',
            color: deadlineField.confirmed
              ? 'var(--status-confirmed-fg)'
              : 'var(--status-missing-fg)',
          }}
        >
          <span className="font-semibold">{deadlineField.label}</span>
          <span className="font-medium">{deadlineField.value}</span>
        </div>
      )}

      {displayChecklist.length === 0 ? (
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
          {displayChecklist.map((item) => {
            const isChecked = Boolean(item.checked);
            return (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => {
                    if (usingBackendChecklist && onToggleChecklist) {
                      onToggleChecklist(item.id);
                    } else if (item.linked_item_id) {
                      onToggleCheck(item.linked_item_id);
                    }
                  }}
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
                        {item.text}
                      </div>
                      <div className="text-xs mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                        {item.label}
                        {item.quote ? ` · Quote: “${item.quote}”` : ''}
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
