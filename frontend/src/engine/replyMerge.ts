import type { BriefItem, BriefQuestion, ReplyUpdateProposal, TemporalRole } from '../types/brief';
import { hasValidQuestionProvenance } from './temporal';

export function applyReplyProposal(
  items: BriefItem[],
  proposal: ReplyUpdateProposal,
  questions: BriefQuestion[] = []
): BriefItem[] {
  const target = items.find((item) => item.id === proposal.item_id);
  if (!target) return items;
  if (!hasValidQuestionProvenance(proposal, questions)) return items;

  const nextStatus = proposal.proposed_label === 'Confirmed' ? 'confirmed' : 'unclear';
  const nextRole: TemporalRole | null | undefined =
    proposal.temporal_role === undefined ? target.temporalRole : proposal.temporal_role;

  return items.map((item) =>
    item.id === proposal.item_id
      ? {
          ...item,
          value: proposal.proposed_text,
          status: nextStatus,
          reply_quote: proposal.reply_quote,
          temporalRole: nextRole,
          edited_by_user: true,
        }
      : item
  );
}
