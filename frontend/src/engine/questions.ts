import type { BriefItem, BriefQuestion, BriefStatus } from '../types/brief';
import { isQuestionableItem } from './temporal';

export interface ClientQuestionView {
  id: string;
  category: string;
  status: BriefStatus;
  blocker: 'must-ask' | 'nice-to-ask';
  text: string;
}

function sortQuestions(questions: ClientQuestionView[]): ClientQuestionView[] {
  return [...questions].sort(
    (a, b) => (a.blocker === 'must-ask' ? -1 : 1) - (b.blocker === 'must-ask' ? -1 : 1)
  );
}

export function buildClientQuestions(
  items: BriefItem[],
  backendQuestions?: BriefQuestion[]
): ClientQuestionView[] {
  const itemsById = new Map(items.map((item) => [item.id, item]));
  const hasBackendQuestions = Boolean(backendQuestions && backendQuestions.length > 0);
  const openBackendQuestions = (backendQuestions ?? []).filter(
    (question) => question.status === 'open'
  );

  if (hasBackendQuestions) {
    const mapped: ClientQuestionView[] = [];
    for (const question of openBackendQuestions) {
      if (question.linked_item_id) {
        const item = itemsById.get(question.linked_item_id);
        if (!item) continue;
        if (item.status === 'confirmed' || !isQuestionableItem(item)) continue;
        mapped.push({
          id: question.id,
          category: item.category,
          status: item.status,
          blocker: question.priority === 'must' ? 'must-ask' : 'nice-to-ask',
          text: question.text,
        });
        continue;
      }

      mapped.push({
        id: question.id,
        category: 'Missing Decisions',
        status: 'missing',
        blocker: question.priority === 'must' ? 'must-ask' : 'nice-to-ask',
        text: question.text,
      });
    }
    return sortQuestions(mapped);
  }

  const fallback = items
    .filter((item) => item.status === 'missing' || item.status === 'unclear')
    .filter(isQuestionableItem)
    .map((item) => ({
      id: `q-${item.id}`,
      category: item.category,
      status: item.status,
      blocker:
        item.blocker_level ?? (item.status === 'missing' ? 'must-ask' : 'nice-to-ask'),
      text:
        item.question ||
        (item.status === 'missing'
          ? `Could you confirm the details for "${item.category}"?`
          : `Could you clarify what "${item.source_quote || item.value}" means for this project?`),
    }));

  return sortQuestions(fallback);
}
