import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BriefItem, ChangeHistoryEntry, ReplyUpdateProposal } from '../types/brief';
import {
  normalizeHistory,
  proposalHistoryId,
  recordAcceptedChange,
  recordPendingProposals,
  recordRejectedProposal,
  replyTextFingerprint,
} from './changeHistory';
import { loadDraft, saveDraft, type PersistedDraft } from './storage';

const ITEM: BriefItem = {
  id: 'i-deadline',
  category: 'Dates',
  label: 'Deadline',
  value: 'To be confirmed',
  status: 'missing',
  source_quote: 'target launch is October 18',
  edited_by_user: false,
};

const PROPOSAL: ReplyUpdateProposal = {
  item_id: 'i-deadline',
  category: 'Dates',
  current_label: 'Missing',
  proposed_label: 'Confirmed',
  current_text: 'Target launch is unspecified',
  proposed_text: 'October 18',
  reply_quote: 'Launch is October 18.',
  start_offset: 0,
  end_offset: 21,
  verified: true,
  reason: 'Verified against exact client reply sentence.',
};

const DECIDED_AT = 1_700_000_000_000;

function createFakeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    clear: () => {
      map.clear();
    },
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    get length() {
      return map.size;
    },
  } as unknown as Storage;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('change history decisions', () => {
  it('records an accepted proposal with the real previous and new values', () => {
    const history = recordAcceptedChange([], ITEM, PROPOSAL, DECIDED_AT);

    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      item_id: 'i-deadline',
      category: 'Dates',
      label: 'Deadline',
      decision: 'accepted',
      previous_value: 'To be confirmed',
      previous_status: 'missing',
      proposed_value: 'October 18',
      proposed_status: 'confirmed',
      decided_at: DECIDED_AT,
    });
  });

  it('records original source evidence and reply evidence separately', () => {
    const history = recordAcceptedChange([], ITEM, PROPOSAL, DECIDED_AT);

    expect(history[0]?.source_quote).toBe('target launch is October 18');
    expect(history[0]?.reply_quote).toBe('Launch is October 18.');
    expect(history[0]?.source_quote).not.toBe(history[0]?.reply_quote);
  });

  it('records an explicitly rejected proposal without changing its brief item', () => {
    const item: BriefItem = { ...ITEM };
    const history = recordRejectedProposal([], item, PROPOSAL, 'Client retracted the date', DECIDED_AT);

    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      decision: 'rejected',
      // A rejection is never applied, so there is no previous value.
      previous_value: null,
      previous_status: null,
      proposed_value: 'October 18',
      reply_quote: 'Launch is October 18.',
      reason: 'Client retracted the date',
      decided_at: DECIDED_AT,
    });
    // The brief item itself is untouched by a rejection.
    expect(item.value).toBe('To be confirmed');
    expect(item.status).toBe('missing');
  });

  it('keeps pending proposals distinct from accepted changes', () => {
    const pending = recordPendingProposals([], [ITEM], [PROPOSAL]);

    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      decision: 'pending',
      previous_value: null,
      previous_status: null,
      proposed_value: 'October 18',
      decided_at: null,
    });

    // A pending entry folds into the same record once accepted — no duplicate, no pending left.
    const accepted = recordAcceptedChange(pending, ITEM, PROPOSAL, DECIDED_AT);
    expect(accepted).toHaveLength(1);
    expect(accepted[0]?.decision).toBe('accepted');
    expect(accepted.filter((e) => e.decision === 'pending')).toHaveLength(0);
  });

  it('prevents duplicate history entries for the same decision', () => {
    const once = recordPendingProposals([], [ITEM], [PROPOSAL]);
    const twice = recordPendingProposals(once, [ITEM], [PROPOSAL]);
    expect(twice).toHaveLength(1);

    const accepted1 = recordAcceptedChange([], ITEM, PROPOSAL, DECIDED_AT);
    const accepted2 = recordAcceptedChange(accepted1, ITEM, PROPOSAL, DECIDED_AT + 999);
    expect(accepted2).toHaveLength(1);
    // The first decision is preserved; a repeated accept does not overwrite the timestamp.
    expect(accepted2[0]?.decided_at).toBe(DECIDED_AT);

    // A rejection also cannot overwrite an already-accepted decision.
    const afterReject = recordRejectedProposal(accepted1, ITEM, PROPOSAL, null, 5);
    expect(afterReject[0]?.decision).toBe('accepted');

    expect(proposalHistoryId(PROPOSAL.item_id, PROPOSAL.reply_quote)).toBe(accepted1[0]?.id);
  });

  it('keeps history immutable after the underlying item is edited later', () => {
    const item: BriefItem = { ...ITEM };
    const history = recordAcceptedChange([], item, PROPOSAL, DECIDED_AT);

    // Mutating the live item must not alter the recorded snapshot.
    item.value = 'Edited later';
    item.status = 'confirmed';

    expect(history[0]?.previous_value).toBe('To be confirmed');
    expect(history[0]?.previous_status).toBe('missing');
    expect(history[0]?.proposed_value).toBe('October 18');
  });

  it('fingerprints the complete reply deterministically', () => {
    const reply = 'Launch is October 18.';
    // Same reply text (ignoring surrounding whitespace) → same fingerprint, so re-verifying
    // the same reply stays idempotent.
    expect(replyTextFingerprint(reply)).toBe(replyTextFingerprint(`  ${reply}\n`));
    // Different complete replies → different fingerprints.
    expect(replyTextFingerprint(reply)).not.toBe(
      replyTextFingerprint('Launch is still undecided. Launch is October 18.')
    );
  });

  it('re-verifying the same complete reply is idempotent', () => {
    const proposal: ReplyUpdateProposal = {
      ...PROPOSAL,
      reply_fingerprint: replyTextFingerprint('Client said launch is October 18.'),
    };

    const once = recordPendingProposals([], [ITEM], [proposal]);
    const twice = recordPendingProposals(once, [ITEM], [proposal]);

    expect(twice).toHaveLength(1);
    expect(twice[0]).toMatchObject({ decision: 'pending', item_id: 'i-deadline' });
  });

  it('matches a legacy history entry when a proposal has no fingerprint', () => {
    // A pre-fingerprint entry persisted by an older build uses the exact legacy id format.
    const legacyId = `chg::${ITEM.id}::${PROPOSAL.reply_quote}`;
    const legacyEntry: ChangeHistoryEntry = {
      id: legacyId,
      item_id: ITEM.id,
      category: 'Dates',
      label: 'Deadline',
      previous_value: null,
      previous_status: null,
      proposed_value: 'October 18',
      proposed_status: 'confirmed',
      source_quote: 'target launch is October 18',
      reply_quote: PROPOSAL.reply_quote,
      decision: 'pending',
      decided_at: null,
      reason: null,
    };

    // A fingerprint-less proposal (absent or explicit null) resolves to the same legacy id.
    expect(proposalHistoryId(PROPOSAL.item_id, PROPOSAL.reply_quote)).toBe(legacyId);
    expect(proposalHistoryId(PROPOSAL.item_id, PROPOSAL.reply_quote, null)).toBe(legacyId);

    // Re-verifying it folds into the legacy entry instead of adding a duplicate.
    const afterPending = recordPendingProposals([legacyEntry], [ITEM], [PROPOSAL]);
    expect(afterPending).toHaveLength(1);

    // Accepting it updates the legacy entry in place rather than creating a second record.
    const afterAccept = recordAcceptedChange([legacyEntry], ITEM, PROPOSAL, DECIDED_AT);
    expect(afterAccept).toHaveLength(1);
    expect(afterAccept[0]?.id).toBe(legacyId);
    expect(afterAccept[0]?.decision).toBe('accepted');
  });

  it('creates separate entries for different reply sessions quoting the same sentence', () => {
    // Both sessions settled the same item with the identical sentence, but the complete
    // reply text differs — each session must keep its own history entry.
    const sessionA: ReplyUpdateProposal = {
      ...PROPOSAL,
      reply_fingerprint: replyTextFingerprint('Session A. Launch is October 18.'),
    };
    const sessionB: ReplyUpdateProposal = {
      ...PROPOSAL,
      reply_fingerprint: replyTextFingerprint('Session B. Launch is October 18.'),
    };
    expect(sessionA.reply_quote).toBe(sessionB.reply_quote);

    const afterA = recordPendingProposals([], [ITEM], [sessionA]);
    const afterB = recordPendingProposals(afterA, [ITEM], [sessionB]);

    expect(afterB).toHaveLength(2);
    expect(new Set(afterB.map((e) => e.id)).size).toBe(2);
    // The collapsed identity (without the fingerprint) would have collided — this is the bug.
    expect(proposalHistoryId(sessionA.item_id, sessionA.reply_quote)).toBe(
      proposalHistoryId(sessionB.item_id, sessionB.reply_quote)
    );
  });
});

describe('change history persistence', () => {
  it('restores history from a persisted draft', () => {
    vi.stubGlobal('window', { localStorage: createFakeStorage() });
    const history = recordAcceptedChange([], ITEM, PROPOSAL, DECIDED_AT);
    const draft: PersistedDraft = {
      sourceText: 'client message',
      items: [ITEM],
      verification: null,
      history,
      updatedAt: 1,
    };

    saveDraft(draft);
    const loaded = loadDraft();

    expect(loaded).not.toBeNull();
    expect(normalizeHistory(loaded?.history)).toHaveLength(1);
    expect(loaded?.history?.[0]).toMatchObject({ decision: 'accepted', proposed_value: 'October 18' });
  });

  it('loads older drafts that have no history field', () => {
    vi.stubGlobal('window', { localStorage: createFakeStorage() });
    const legacyDraft = {
      sourceText: 'legacy client message',
      items: [ITEM],
      verification: null,
      updatedAt: 1,
    } as PersistedDraft;

    saveDraft(legacyDraft);
    const loaded = loadDraft();

    expect(loaded).not.toBeNull();
    expect(loaded?.sourceText).toBe('legacy client message');
    expect(loaded?.history).toBeUndefined();
    // Missing history is not an error: it simply normalizes to an empty history.
    expect(normalizeHistory(loaded?.history)).toEqual([]);
  });

  it('a new analysis starts from a clean history and cannot inherit the previous one', () => {
    const afterAnalysisA = recordAcceptedChange([], ITEM, PROPOSAL, DECIDED_AT);

    // On a new successful analysis the App resets history via `normalizeHistory(null)`.
    const afterAnalysisB = normalizeHistory(null);
    expect(afterAnalysisB).toEqual([]);

    // Because the previous history is not inherited, the same proposal key can be recorded
    // afresh for the new analysis (it would be skipped if old entries had leaked in).
    const recorded = recordPendingProposals(afterAnalysisB, [ITEM], [PROPOSAL]);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.decision).toBe('pending');
    expect(afterAnalysisA).toHaveLength(1);
  });
});
