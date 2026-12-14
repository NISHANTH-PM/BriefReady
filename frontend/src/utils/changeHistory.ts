/**
 * Change-history helpers for client-reply proposals.
 *
 * Pure functions that record a user's decision on a proposal (accepted / rejected / pending)
 * as an immutable `ChangeHistoryEntry`. They never mutate the brief items, the backend
 * response, or the previous history array — each call returns a new array.
 *
 * The decision timestamp is always supplied by the caller (`decidedAt`) so records stay
 * deterministic and testable; nothing is invented here.
 */
import type {
  BriefItem,
  BriefStatus,
  ChangeHistoryEntry,
  ReplyUpdateProposal,
} from '../types/brief';

/**
 * Stable fingerprint of the complete client reply text.
 *
 * A proposal is settled by `reply_quote`, which is only the single sentence that matched, so
 * two different reply sessions can legitimately quote the identical sentence. Folding a
 * fingerprint of the *whole* reply into the history identity keeps those sessions distinct
 * while staying deterministic, so re-verifying the same reply remains idempotent.
 *
 * FNV-1a (32-bit) over the trimmed text, prefixed with its length: dependency-free, stable
 * across environments, and sufficient for disambiguating local history entries.
 */
export function replyTextFingerprint(replyText: string): string {
  const normalized = replyText.trim();
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `r${normalized.length}-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Stable id for a proposal so the same decision is never recorded twice.
 *
 * A proposal is identified by the item it targets, the exact client reply quote that settled
 * it, and a fingerprint of the complete reply text it was verified against. All three are
 * stable across re-verification of the same reply, so the id is idempotent; the fingerprint
 * additionally keeps two reply sessions that quote the same sentence from colliding.
 *
 * When no fingerprint is available the id keeps the exact legacy format
 * (`chg::<itemId>::<replyQuote>`), so proposals and already-persisted entries created before
 * the fingerprint existed resolve to the same id instead of duplicating.
 */
export function proposalHistoryId(
  itemId: string,
  replyQuote: string,
  replyFingerprint: string | null = null
): string {
  const id = `chg::${itemId}::${replyQuote}`;
  return replyFingerprint ? `${id}::${replyFingerprint}` : id;
}

/** Status a proposal would produce, mirroring `App.handleAcceptReplyProposal`. */
function proposedStatusFor(proposal: ReplyUpdateProposal): BriefStatus {
  return proposal.proposed_label === 'Confirmed' ? 'confirmed' : 'unclear';
}

/** Non-empty original source quote of an item, or null when there is none. */
function sourceQuoteOf(item: BriefItem | null | undefined): string | null {
  const quote = item?.source_quote?.trim();
  return quote ? quote : null;
}

/** Non-empty client reply quote, or null when there is none. */
function replyQuoteOf(proposal: ReplyUpdateProposal): string | null {
  const quote = proposal.reply_quote?.trim();
  return quote ? quote : null;
}

/** Replace an entry with the same id, preserving order; append when it is new. */
function upsert(
  history: ChangeHistoryEntry[],
  entry: ChangeHistoryEntry
): ChangeHistoryEntry[] {
  const idx = history.findIndex((e) => e.id === entry.id);
  if (idx === -1) return [...history, entry];
  const next = history.slice();
  next[idx] = entry;
  return next;
}

/**
 * Coerce a persisted (possibly older) history value into a usable array.
 * Older drafts have no `history` field; that is not an error, just an empty history.
 */
export function normalizeHistory(
  history: ChangeHistoryEntry[] | null | undefined
): ChangeHistoryEntry[] {
  return Array.isArray(history) ? history : [];
}

/**
 * Record newly-verified proposals as `pending` so the history view can show them and offer a
 * way back to their decision workflow. Already-recorded proposals (pending or decided) are
 * skipped, so re-verifying the same reply never duplicates entries or overwrites a decision.
 */
export function recordPendingProposals(
  history: ChangeHistoryEntry[],
  items: BriefItem[],
  proposals: ReplyUpdateProposal[]
): ChangeHistoryEntry[] {
  let next = history;
  for (const proposal of proposals) {
    const id = proposalHistoryId(
      proposal.item_id,
      proposal.reply_quote,
      proposal.reply_fingerprint ?? null
    );
    if (next.some((e) => e.id === id)) continue;
    const item = items.find((i) => i.id === proposal.item_id) ?? null;
    next = [
      ...next,
      {
        id,
        item_id: proposal.item_id,
        category: proposal.category,
        label: item?.label ?? proposal.category,
        previous_value: null,
        previous_status: null,
        proposed_value: proposal.proposed_text || null,
        proposed_status: proposedStatusFor(proposal),
        source_quote: sourceQuoteOf(item),
        reply_quote: replyQuoteOf(proposal),
        decision: 'pending',
        decided_at: null,
        reason: null,
      },
    ];
  }
  return next;
}

/**
 * Record an accepted proposal.
 *
 * `item` must be the brief item as it was *before* the proposal was applied, so the entry
 * captures the actual previous value/status. Applying the change to the brief itself is a
 * separate, existing concern (`App.handleAcceptReplyProposal`); this helper only records it.
 */
export function recordAcceptedChange(
  history: ChangeHistoryEntry[],
  item: BriefItem | null,
  proposal: ReplyUpdateProposal,
  decidedAt: number
): ChangeHistoryEntry[] {
  const id = proposalHistoryId(
    proposal.item_id,
    proposal.reply_quote,
    proposal.reply_fingerprint ?? null
  );
  const existing = history.find((e) => e.id === id);
  // Already decided → never duplicate or overwrite a prior decision.
  if (existing && existing.decision !== 'pending') return history;

  return upsert(history, {
    id,
    item_id: proposal.item_id,
    category: proposal.category,
    label: item?.label ?? proposal.category,
    previous_value: item?.value ?? null,
    previous_status: item?.status ?? null,
    proposed_value: proposal.proposed_text || null,
    proposed_status: proposedStatusFor(proposal),
    source_quote: sourceQuoteOf(item),
    reply_quote: replyQuoteOf(proposal),
    decision: 'accepted',
    decided_at: decidedAt,
    reason: null,
  });
}

/**
 * Record an explicitly rejected proposal.
 *
 * A rejection never touches the brief item, so `previous_value`/`previous_status` stay null.
 * The proposed value and reply quote are preserved; `reason` carries the rejection reason
 * when one is available (it is distinct from a backend-rejected update's error codes).
 */
export function recordRejectedProposal(
  history: ChangeHistoryEntry[],
  item: BriefItem | null,
  proposal: ReplyUpdateProposal,
  reason: string | null,
  decidedAt: number
): ChangeHistoryEntry[] {
  const id = proposalHistoryId(
    proposal.item_id,
    proposal.reply_quote,
    proposal.reply_fingerprint ?? null
  );
  const existing = history.find((e) => e.id === id);
  if (existing && existing.decision !== 'pending') return history;

  return upsert(history, {
    id,
    item_id: proposal.item_id,
    category: proposal.category,
    label: item?.label ?? proposal.category,
    previous_value: null,
    previous_status: null,
    proposed_value: proposal.proposed_text || null,
    proposed_status: proposedStatusFor(proposal),
    source_quote: sourceQuoteOf(item),
    reply_quote: replyQuoteOf(proposal),
    decision: 'rejected',
    decided_at: decidedAt,
    reason: reason ?? null,
  });
}
