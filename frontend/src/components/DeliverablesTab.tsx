import React, { useEffect, useState } from 'react';
import { Check, CheckSquare, Copy, Square } from 'lucide-react';
import { mapBackendChecklist, seedChecklistChecked } from '../api/backendView';
import type { ChecklistItem } from '../types/api';
import type { BriefItem, BriefStatus } from '../types/brief';
import { StatusBadge } from './StatusBadge';

interface DeliverablesTabProps {
  items: BriefItem[];
  /** Backend-generated checklist; when present it is the source of truth. */
  checklist?: ChecklistItem[] | null;
  /**
   * Checklist entries linked to a requirement changed by an accepted reply. Their checklist
   * status and checkbox state are never auto-completed — only a stale notice is shown.
   */
  affectedIds?: string[];
  onToggleCheck: (itemId: string) => void;
  onCopyChecklist: (markdown: string) => void;
  copiedKey: string | null;
}

interface ChecklistRow {
  id: string;
  value: string;
  label: string;
  category?: string;
  status: BriefStatus;
  quote: string | null;
  checked: boolean;
}

export const DeliverablesTab: React.FC<DeliverablesTabProps> = ({
  items,
  checklist,
  affectedIds = [],
  onToggleCheck,
  onCopyChecklist,
  copiedKey,
}) => {
  const usesBackendChecklist = Array.isArray(checklist);
  // Editable checkbox state, kept separate from the unmutated backend checklist.
  const [checkedOverrides, setCheckedOverrides] = useState<Record<string, boolean>>({});

  useEffect(() => {
    // Re-seed from scratch whenever a new checklist response arrives so overrides from a
    // previous analysis are never retained, even if checklist ids happen to match.
    if (!Array.isArray(checklist)) return;
    setCheckedOverrides(seedChecklistChecked(checklist));
  }, [checklist]);

  const rows: ChecklistRow[] = usesBackendChecklist
    ? mapBackendChecklist(checklist, checkedOverrides).map((r) => ({
        id: r.id,
        value: r.text,
        label: r.label,
        category: r.category,
        status: r.status,
        quote: r.quote,
        checked: r.checked,
      }))
    : items
        .filter((item) => item.category === 'Deliverables' || item.category === 'Features')
        .map((item) => ({
          id: item.id,
          value: item.value,
          label: item.label,
          status: item.status,
          quote: item.source_quote || null,
          checked: Boolean(item.checked),
        }));

  const buildMarkdown = () => {
    if (rows.length === 0) return '- [ ] No deliverables confirmed yet';
    return rows
      .map((row) => {
        const mark = row.checked ? 'x' : ' ';
        const statusLabel = row.status.toUpperCase();
        return `- [${mark}] **${row.label}**: ${row.value} (${statusLabel})`;
      })
      .join('\n');
  };

  const handleToggle = (row: ChecklistRow) => {
    if (usesBackendChecklist) {
      setCheckedOverrides((prev) => ({ ...prev, [row.id]: !row.checked }));
      return;
    }
    onToggleCheck(row.id);
  };

  const completedCount = rows.filter((r) => r.checked).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold" style={{ color: 'var(--ink-primary)' }}>
            Deliverables &amp; Scope Checklist
          </h3>
          <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
            {completedCount} of {rows.length} checked · Unverified items stay locked until confirmed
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

      {rows.length === 0 ? (
        <div
          className="rounded-xl border p-6 text-center text-sm"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--ink-secondary)',
          }}
        >
          {usesBackendChecklist
            ? 'The API returned no checklist items for this project.'
            : 'No deliverables or features were extracted yet.'}
        </div>
      ) : (
        <ul className="space-y-2.5">
          {rows.map((row) => {
            const isChecked = row.checked;
            const isAffected = affectedIds.includes(row.id);
            return (
              <li key={row.id}>
                <button
                  type="button"
                  onClick={() => handleToggle(row)}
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
                        {row.value}
                      </div>
                      <div className="text-xs mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                        {row.label}
                        {row.category ? ` · ${row.category}` : ''}
                        {row.quote ? ` · Quote: “${row.quote}”` : ''}
                      </div>
                      {isAffected && (
                        <div
                          className="text-[11px] mt-1 leading-relaxed"
                          style={{ color: 'var(--status-unclear-fg)' }}
                        >
                          Linked requirement changed by an accepted reply. Checklist status stays
                          as originally analysed and is not marked complete — re-analyse to update.
                        </div>
                      )}
                    </div>
                  </div>

                  <StatusBadge status={row.status} size="sm" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};
