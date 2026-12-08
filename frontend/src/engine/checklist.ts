import type { BriefChecklistItem, BriefField, BriefItem } from '../types/brief';
import { getDeadlineEvidenceQuote, isDeadlineEvidence } from './temporal';

const TBC_DEFAULT = 'To be confirmed';

export function reconcileChecklist(
  items: BriefItem[],
  checklist?: BriefChecklistItem[]
): BriefChecklistItem[] | undefined {
  if (!checklist || checklist.length === 0) return checklist;

  const itemsById = new Map(items.map((item) => [item.id, item]));

  return checklist.map((entry) => {
    if (!entry.linked_item_id) return entry;
    const item = itemsById.get(entry.linked_item_id);
    if (!item) return entry;

    const isDeadlineEntry = entry.key === 'deadline';
    const status = isDeadlineEntry
      ? isDeadlineEvidence(item)
        ? 'confirmed'
        : item.status === 'missing'
        ? 'missing'
        : 'unclear'
      : item.status;
    const quote = getDeadlineEvidenceQuote(item) || entry.quote;

    return {
      ...entry,
      status,
      text: item.value,
      quote: quote || null,
    };
  });
}

export function reconcileBriefFields(
  items: BriefItem[],
  briefFields?: Record<string, BriefField>
): Record<string, BriefField> | undefined {
  if (!briefFields) return undefined;

  const confirmedDeadlines = items.filter(isDeadlineEvidence);
  const existing = briefFields.deadline;

  if (confirmedDeadlines.length === 0) {
    return {
      ...briefFields,
      deadline: {
        key: 'deadline',
        label: existing?.label ?? 'Deadline',
        value: TBC_DEFAULT,
        confirmed: false,
        linked_item_ids: [],
        quotes: [],
      },
    };
  }

  return {
    ...briefFields,
    deadline: {
      key: 'deadline',
      label: existing?.label ?? 'Deadline',
      value: confirmedDeadlines
        .map((item) =>
          item.reply_quote ? `"${getDeadlineEvidenceQuote(item)}" (client reply)` : item.value
        )
        .join('; '),
      confirmed: true,
      linked_item_ids: confirmedDeadlines.map((item) => item.id),
      quotes: confirmedDeadlines.map((item) => item.source_quote || getDeadlineEvidenceQuote(item)),
    },
  };
}
