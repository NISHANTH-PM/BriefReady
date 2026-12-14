/**
 * Accepted client-reply changes — application-level overlay over the original analysis.
 *
 * The `/api/analyze` response is immutable evidence: accepting a reply proposal must never
 * rewrite it and pass the result off as a fresh analysis. Instead the accepted decisions live
 * in `ChangeHistoryEntry[]` (already persisted with the draft) and this module derives:
 *
 * - the item state transition that acceptance applies to the flattened brief items;
 * - a read-only overlay that tells each backend-derived UI surface whether it is showing
 *   backend analysis, an unambiguous locally accepted reply value, or stale original analysis
 *   that needs re-analysis.
 *
 * Nothing here invents backend verification. Relationships are only followed where the backend
 * exposes them explicitly (`BriefField.linked_item_ids`, `ChecklistItem.linked_item_id`,
 * `ContradictionFlag.item_ids`, `QuestionItem.linked_item_id`). Where a mapping is ambiguous,
 * the original analysis value is preserved and flagged instead of being guessed.
 */
import type {
  AnalyzeResponse,
  BriefField,
  ChecklistItem,
  ContradictionFlag,
  QuestionItem,
} from '../types/api';
import type {
  BriefItem,
  BriefStatus,
  ChangeHistoryEntry,
  ReplyUpdateProposal,
} from '../types/brief';
import { recordAcceptedChange } from './changeHistory';

/** How a brief field row is being presented after local reply decisions. */
export type BriefFieldProvenance = 'backend' | 'accepted-reply' | 'stale-ambiguous';

/** One brief field, retaining the original backend value alongside any local overlay. */
export interface BriefFieldOverlay {
  key: string;
  label: string;
  /** Value the UI should render. */
  value: string;
  /** Whether the row is presented as confirmed (backend or accepted reply). */
  confirmed: boolean;
  /** Verbatim backend evidence quotes, never rewritten by a local decision. */
  quotes: string[];
  /** The untouched backend value, kept so provenance is always inspectable. */
  originalValue: string;
  /** The untouched backend confirmation flag. */
  originalConfirmed: boolean;
  provenance: BriefFieldProvenance;
  /** Client reply evidence for an accepted local update, when one applies. */
  replyQuote: string | null;
  /** History entry that produced an accepted local update, when one applies. */
  acceptedEntryId: string | null;
}

/** Read-only overlay consumed by the backend-derived UI surfaces. */
export interface AcceptedChangesOverlay {
  acceptedEntries: ChangeHistoryEntry[];
  acceptedCount: number;
  acceptedItemIds: string[];
  hasAcceptedChanges: boolean;
  briefFields: BriefFieldOverlay[];
  affectedChecklistIds: string[];
  affectedContradictionIds: string[];
  affectedQuestionIds: string[];
  /**
   * True when at least one accepted change could not be reflected in a brief field because
   * the backend gave no unambiguous link. Surfaces use this to say re-analysis is required.
   */
  hasUnmappedAcceptedChange: boolean;
}

/** Status a proposal produces, matching the existing acceptance semantics. */
export function statusForProposal(proposal: ReplyUpdateProposal): BriefStatus {
  return proposal.proposed_label === 'Confirmed' ? 'confirmed' : 'unclear';
}

/**
 * Apply one accepted proposal to the flattened items and record the decision.
 *
 * Pure state transition: returns new arrays and never mutates the inputs. Rejected/pending
 * proposals never reach this function, so they cannot change the brief. The previous item is
 * captured before applying the proposal so the history entry records the real prior state.
 */
export function applyAcceptedProposal(
  items: BriefItem[],
  history: ChangeHistoryEntry[],
  proposal: ReplyUpdateProposal,
  decidedAt: number
): { items: BriefItem[]; history: ChangeHistoryEntry[] } {
  const previousItem = items.find((item) => item.id === proposal.item_id) ?? null;

  const nextItems = items.map((item) =>
    item.id === proposal.item_id
      ? {
          ...item,
          value: proposal.proposed_text,
          status: statusForProposal(proposal),
          reply_quote: proposal.reply_quote,
          edited_by_user: true,
        }
      : item
  );

  return {
    items: nextItems,
    history: recordAcceptedChange(history, previousItem, proposal, decidedAt),
  };
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values));
}

/** Accepted decisions only — pending and rejected proposals never alter derived state. */
function acceptedEntriesOf(history: ChangeHistoryEntry[] | null | undefined): ChangeHistoryEntry[] {
  return (history ?? []).filter((entry) => entry.decision === 'accepted');
}

/**
 * Map one backend field to its overlay row.
 *
 * A local update is only surfaced when the backend explicitly links the field to exactly one
 * item and this analysis has exactly one accepted decision for that item. A field that
 * aggregates several items, or an item with several accepted values, is ambiguous: keep the
 * backend value and flag it as stale rather than choosing one local value.
 */
function overlayForField(
  field: BriefField,
  acceptedByItem: Map<string, ChangeHistoryEntry[]>
): BriefFieldOverlay {
  const linkedItemIds = field.linked_item_ids ?? [];
  const relevant = linkedItemIds.flatMap((id) => acceptedByItem.get(id) ?? []);

  const base = {
    key: field.key,
    label: field.label,
    originalValue: field.value,
    originalConfirmed: field.confirmed,
    quotes: field.quotes ?? [],
  };

  if (relevant.length === 0) {
    return {
      ...base,
      value: field.value,
      confirmed: field.confirmed,
      provenance: 'backend',
      replyQuote: null,
      acceptedEntryId: null,
    };
  }

  const entry = relevant[0];
  const updatedValue = entry?.proposed_value?.trim();

  if (linkedItemIds.length === 1 && relevant.length === 1 && updatedValue) {
    return {
      ...base,
      value: updatedValue,
      confirmed: entry.proposed_status === 'confirmed',
      provenance: 'accepted-reply',
      replyQuote: entry.reply_quote,
      acceptedEntryId: entry.id,
    };
  }

  return {
    ...base,
    value: field.value,
    confirmed: field.confirmed,
    provenance: 'stale-ambiguous',
    replyQuote: null,
    acceptedEntryId: null,
  };
}

function affectedChecklistIds(
  checklist: ChecklistItem[] | null | undefined,
  acceptedItemIds: Set<string>
): string[] {
  return (checklist ?? [])
    .filter((entry) => Boolean(entry.linked_item_id) && acceptedItemIds.has(entry.linked_item_id as string))
    .map((entry) => entry.id);
}

function affectedContradictionIds(
  contradictions: ContradictionFlag[] | null | undefined,
  acceptedItemIds: Set<string>
): string[] {
  return (contradictions ?? [])
    .filter((contradiction) =>
      (contradiction.item_ids ?? []).some((id) => acceptedItemIds.has(id))
    )
    .map((contradiction) => contradiction.id);
}

function affectedQuestionIds(
  questions: QuestionItem[] | null | undefined,
  acceptedItemIds: Set<string>,
  contradictionIds: string[]
): string[] {
  const contradictionQuestionIds = new Set(contradictionIds.map((id) => `q-${id}`));
  return (questions ?? [])
    .filter(
      (question) =>
        (Boolean(question.linked_item_id) &&
          acceptedItemIds.has(question.linked_item_id as string)) ||
        contradictionQuestionIds.has(question.id)
    )
    .map((question) => question.id);
}

/**
 * Derive the read-only accepted-changes overlay for the current analysis.
 *
 * The backend response is treated as immutable input. When no backend analysis exists the
 * overlay still reports accepted changes (offline mode has no backend-derived surfaces to
 * annotate, but the state must remain consistent).
 */
export function deriveAcceptedChangesOverlay(
  backendApi: AnalyzeResponse | null | undefined,
  history: ChangeHistoryEntry[] | null | undefined
): AcceptedChangesOverlay {
  const acceptedEntries = acceptedEntriesOf(history);
  const acceptedItemIds = unique(acceptedEntries.map((entry) => entry.item_id));
  const acceptedItemIdSet = new Set(acceptedItemIds);

  const acceptedByItem = new Map<string, ChangeHistoryEntry[]>();
  for (const entry of acceptedEntries) {
    const current = acceptedByItem.get(entry.item_id) ?? [];
    acceptedByItem.set(entry.item_id, [...current, entry]);
  }

  const briefFields = Object.values(backendApi?.brief_fields ?? {}).map((field) =>
    overlayForField(field, acceptedByItem)
  );

  const mappedEntryIds = new Set(
    briefFields
      .filter((field) => field.provenance === 'accepted-reply' && field.acceptedEntryId)
      .map((field) => field.acceptedEntryId as string)
  );

  const contradictionIds = backendApi
    ? affectedContradictionIds(backendApi.contradictions, acceptedItemIdSet)
    : [];

  return {
    acceptedEntries,
    acceptedCount: acceptedEntries.length,
    acceptedItemIds,
    hasAcceptedChanges: acceptedEntries.length > 0,
    briefFields,
    affectedChecklistIds: backendApi
      ? affectedChecklistIds(backendApi.checklist, acceptedItemIdSet)
      : [],
    affectedContradictionIds: contradictionIds,
    affectedQuestionIds: backendApi
      ? affectedQuestionIds(backendApi.questions, acceptedItemIdSet, contradictionIds)
      : [],
    hasUnmappedAcceptedChange: acceptedEntries.some((entry) => !mappedEntryIds.has(entry.id)),
  };
}
