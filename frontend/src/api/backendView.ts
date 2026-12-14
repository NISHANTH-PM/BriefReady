/**
 * Backend-derived view models (Task 2).
 *
 * Pure mapping helpers that translate the preserved backend `/api/analyze` response into
 * flat, render-ready rows for the UI surfaces that must consume backend data directly:
 * brief fields, checklist, client questions, guidance and channel client messages.
 *
 * These helpers never mutate the backend response and never recompute backend data from
 * the flattened `BriefItem[]` view model. When no backend response is present the
 * components keep their existing item-derived behaviour, so offline fallback stays intact.
 */
import type {
  BriefField,
  BriefItem,
  ChecklistItem,
  ClientMessages,
  ContradictionFlag,
  Guidance,
  QuestionItem,
} from '../types/api';
import type { BlockerLevel, BriefItem as ViewBriefItem, BriefStatus, MessageTone } from '../types/brief';
import { draftClientMessage } from '../utils/messageFormatter';

/** One backend question, ranked for the Client Questions tab. */
export interface BackendQuestionRow {
  id: string;
  text: string;
  blocker: BlockerLevel;
  status: QuestionItem['status'];
  /** Backend-supplied rationale ("why this is asked"), preserved verbatim. */
  why: string | null;
  /** Backend-supplied supporting quote, when the question was derived from one. */
  quote: string | null;
}

/** Map backend `questions` to render rows without inventing or duplicating questions. */
export function mapBackendQuestions(
  questions: QuestionItem[] | null | undefined
): BackendQuestionRow[] {
  return (questions ?? []).map((q) => ({
    id: q.id,
    text: q.text,
    blocker: q.priority === 'must' ? 'must-ask' : 'nice-to-ask',
    status: q.status,
    why: q.why ?? null,
    quote: q.source_quote ?? null,
  }));
}

/**
 * Build the independent context lines for a backend question.
 *
 * The rationale (`why`) and the supporting evidence (`source_quote`) are each shown when
 * present — they are never collapsed into one another, so a quote is never hidden just
 * because a rationale exists.
 */
export function questionContextLines(
  question: Pick<BackendQuestionRow, 'why' | 'quote'>
): string[] {
  const lines: string[] = [];
  if (question.why) lines.push(question.why);
  if (question.quote) lines.push(`“${question.quote}”`);
  return lines;
}

/** One backend checklist entry. */
export interface BackendChecklistRow {
  id: string;
  text: string;
  label: string;
  category: string;
  status: BriefStatus;
  quote: string | null;
  checked: boolean;
}

/**
 * Map backend `checklist` entries to render rows.
 *
 * `checkedOverrides` carries local, user-toggled checkbox state keyed by checklist id so
 * editable UI state stays separate from the (unmutated) backend response.
 */
export function mapBackendChecklist(
  checklist: ChecklistItem[] | null | undefined,
  checkedOverrides: Record<string, boolean> = {}
): BackendChecklistRow[] {
  return (checklist ?? []).map((c) => ({
    id: c.id,
    text: c.text,
    label: c.label,
    category: c.category,
    status: c.status,
    quote: c.quote ?? null,
    checked: c.id in checkedOverrides ? checkedOverrides[c.id] : c.checked,
  }));
}

/**
 * Seed local checkbox overrides for a (new) backend checklist response.
 *
 * Always returns a fresh map derived solely from the supplied checklist, so overrides from a
 * previous analysis are discarded even when checklist ids happen to overlap.
 */
export function seedChecklistChecked(
  checklist: ChecklistItem[] | null | undefined
): Record<string, boolean> {
  const seeded: Record<string, boolean> = {};
  for (const entry of checklist ?? []) {
    seeded[entry.id] = entry.checked;
  }
  return seeded;
}

/** One backend-computed brief field (label + value + completeness + evidence). */
export interface BackendBriefFieldRow {
  key: string;
  label: string;
  value: string;
  confirmed: boolean;
  quotes: string[];
}

/** Map backend `brief_fields` to render rows, preserving backend ordering. */
export function mapBackendBriefFields(
  briefFields: Record<string, BriefField> | null | undefined
): BackendBriefFieldRow[] {
  return Object.values(briefFields ?? {}).map((f) => ({
    key: f.key,
    label: f.label,
    value: f.value,
    confirmed: f.confirmed,
    quotes: f.quotes ?? [],
  }));
}

/** Human-readable labels for the backend `Guidance.stage_hint` values. */
const GUIDANCE_STAGE_LABELS: Record<string, string> = {
  resolve_contradictions: 'Resolve contradictions',
  clarify_must_haves: 'Clarify must-haves',
  review_optional: 'Review optional items',
  ready: 'Ready to send',
};

/** Flattened backend guidance ready for display. */
export interface GuidanceSummary {
  stageHint: string;
  stageLabel: string;
  nextAction: string;
  mustAskRemaining: number;
  readyToSend: boolean;
}

/**
 * Summarise backend `guidance` for display.
 * Returns null when the backend returned no guidance, so the UI never invents one.
 */
export function summarizeGuidance(
  guidance: Guidance | null | undefined
): GuidanceSummary | null {
  if (!guidance) return null;
  return {
    stageHint: guidance.stage_hint,
    stageLabel: GUIDANCE_STAGE_LABELS[guidance.stage_hint] ?? guidance.stage_hint,
    nextAction: guidance.next_action,
    mustAskRemaining: guidance.must_ask_remaining,
    readyToSend: guidance.ready_to_send,
  };
}

/**
 * Pick the backend-generated client message for the active channel.
 * Returns null when there is no backend response, or the selected channel is blank, so the
 * caller can fall back to the local composer instead of copying an empty message.
 */
export function selectClientMessage(
  messages: ClientMessages | null | undefined,
  tone: MessageTone
): string | null {
  if (!messages) return null;
  const value =
    tone === 'whatsapp' ? messages.whatsapp : tone === 'sms' ? messages.sms : messages.email;
  return value && value.trim().length > 0 ? value : null;
}

/**
 * Resolve the existing client message used by the Copy/Share actions.
 *
 * Prefers the backend-generated channel message for the active tone and only falls back to the
 * local recap composer when the API supplied none. Deliberately independent of the per-question
 * selection, so the normal online flow is never replaced by the questions message.
 */
export function resolveClientMessage(
  messages: ClientMessages | null | undefined,
  items: ViewBriefItem[],
  tone: MessageTone
): string {
  return selectClientMessage(messages, tone) ?? draftClientMessage(items, tone);
}

/**
 * Seed local per-question selection for a (new) backend questions response.
 *
 * Every question starts selected. Always returns a fresh map derived solely from the supplied
 * questions, so a deselect from a previous analysis is discarded even when question ids overlap.
 */
export function seedQuestionSelections(
  questions: ReadonlyArray<{ id: string }> | null | undefined
): Record<string, boolean> {
  const seeded: Record<string, boolean> = {};
  for (const question of questions ?? []) {
    seeded[question.id] = true;
  }
  return seeded;
}

/** One item-derived question shown when no backend question response is available. */
export interface FallbackQuestionRow {
  id: string;
  text: string;
  blocker: BlockerLevel;
  status: BriefStatus;
}

/**
 * Derive client questions from missing/unclear items for the offline fallback.
 *
 * This is the single source of truth for the fallback question list: both the Client Questions
 * tab (rendering) and the message composer (selection-aware preview/share) call it, so the
 * checkboxes and the generated message always refer to the same questions.
 */
export function deriveFallbackQuestions(items: ViewBriefItem[]): FallbackQuestionRow[] {
  return items
    .filter((i) => i.status === 'missing' || i.status === 'unclear')
    .map((item) => ({
      id: item.id,
      text:
        item.question ||
        (item.status === 'missing'
          ? `Could you confirm the details for "${item.category}"?`
          : `Could you clarify what "${item.source_quote || item.value}" means for this project?`),
      blocker: item.blocker_level ?? (item.status === 'missing' ? 'must-ask' : 'nice-to-ask'),
      status: item.status,
    }))
    .sort((a, b) => (a.blocker === 'must-ask' ? -1 : 1) - (b.blocker === 'must-ask' ? -1 : 1));
}

/** Human-readable labels for the backend `ContradictionFlag.type` values. */
const CONTRADICTION_TYPE_LABELS: Record<string, string> = {
  scope_complexity_mismatch: 'Scope vs complexity',
  conflicting_budget: 'Conflicting budget',
  conflicting_deadline: 'Conflicting deadline',
  conflicting_timeline_urgency: 'Timeline urgency conflict',
  conflicting_platform: 'Conflicting platform',
};

/** One side of a contradiction, resolved to a traceable verified brief item. */
export interface ContradictionSide {
  itemId: string;
  /** Backend verification label of the underlying item (Confirmed / Unclear / Missing). */
  label: BriefItem['label'];
  category: string;
  /** The conflicting requirement text, exactly as the backend verified it. */
  text: string;
  /** The item's own verified source quote, when it has one. */
  quote: string | null;
}

/** A backend contradiction prepared for the review UI. */
export interface ContradictionRow {
  id: string;
  type: string;
  typeLabel: string;
  description: string;
  sides: ContradictionSide[];
  /** Verbatim backend evidence quotes (never invented, never re-paired to a side). */
  quotes: string[];
  /** Backend clarification question linked to this contradiction, when one exists. */
  relatedQuestionId: string | null;
  relatedQuestionText: string | null;
}

/**
 * Map backend `contradictions` to review rows.
 *
 * The `ContradictionFlag` contract carries only `id`, `type`, `description`, `item_ids` and
 * `quotes` — no severity, confidence, or explicit two-sided structure. So we resolve
 * `item_ids` against the verified `items` to give each side a traceable requirement, and keep
 * `quotes` as verbatim evidence. `item_ids` and `quotes` are never paired by position, because
 * the backend does not guarantee they correspond index-for-index.
 *
 * A contradiction's clarification question (when the backend generated one) is linked by the
 * deterministic id convention `q-<contradiction.id>` from `backend/app/renderer.py`.
 */
export function mapBackendContradictions(
  contradictions: ContradictionFlag[] | null | undefined,
  items: BriefItem[] | null | undefined,
  questions: QuestionItem[] | null | undefined
): ContradictionRow[] {
  const itemById = new Map((items ?? []).map((i) => [i.id, i]));
  const questionById = new Map((questions ?? []).map((q) => [q.id, q]));

  return (contradictions ?? []).map((c) => {
    const sides: ContradictionSide[] = (c.item_ids ?? [])
      .map((id) => itemById.get(id))
      .filter((item): item is BriefItem => Boolean(item))
      .map((item) => ({
        itemId: item.id,
        label: item.label,
        category: item.category,
        text: item.text,
        quote: item.quote ?? null,
      }));

    const related = questionById.get(`q-${c.id}`) ?? null;

    return {
      id: c.id,
      type: c.type,
      typeLabel: CONTRADICTION_TYPE_LABELS[c.type] ?? c.type.replace(/_/g, ' '),
      description: c.description,
      sides,
      quotes: c.quotes ?? [],
      relatedQuestionId: related ? related.id : null,
      relatedQuestionText: related ? related.text : null,
    };
  });
}

/**
 * Seed local review state for a (new) analysis.
 *
 * Always returns a fresh map derived solely from the supplied contradictions, so review
 * acknowledgements from a previous analysis are discarded even when contradiction ids overlap.
 */
export function seedContradictionReviews(
  contradictions: ContradictionFlag[] | null | undefined
): Record<string, boolean> {
  const seeded: Record<string, boolean> = {};
  for (const c of contradictions ?? []) {
    seeded[c.id] = false;
  }
  return seeded;
}

/**
 * Flip the local "reviewed" acknowledgement for one contradiction, returning a new map so the
 * backend contradiction object and the previous state are never mutated.
 */
export function toggleContradictionReview(
  reviews: Record<string, boolean>,
  id: string
): Record<string, boolean> {
  return { ...reviews, [id]: !reviews[id] };
}
