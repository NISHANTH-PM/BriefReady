import type {
  BriefItem,
  BriefMetrics,
  CaughtHallucination,
  QuoteMatchRange,
  VerificationSummary,
} from '../types/brief';

interface NormalizedMap {
  normalized: string;
  /** Maps each character index in `normalized` back to its index in the original string */
  indexMap: number[];
}

/**
 * Normalizes text for deterministic quote verification:
 * - Case-insensitive (lowercased)
 * - Punctuation-insensitive (non-alphanumeric characters treated as word boundaries/spaces)
 * - Whitespace-insensitive (collapsed to single spaces, trimmed)
 *
 * Also retains an index map back to the original string so verified quotes
 * can be accurately highlighted and scrolled to in the source text pane.
 */
export function normalizeWithMap(input: string): NormalizedMap {
  const chars: string[] = [];
  const indexMap: number[] = [];
  let pendingSpace = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const isAlphaNum = /[a-zA-Z0-9]/.test(ch);

    if (isAlphaNum) {
      if (pendingSpace && chars.length > 0) {
        chars.push(' ');
        indexMap.push(i - 1);
      }
      chars.push(ch.toLowerCase());
      indexMap.push(i);
      pendingSpace = false;
    } else {
      if (chars.length > 0) {
        pendingSpace = true;
      }
    }
  }

  return {
    normalized: chars.join(''),
    indexMap,
  };
}

/**
 * Convenience helper for normalized string comparison.
 */
export function normalizeText(input: string): string {
  return normalizeWithMap(input).normalized;
}

/**
 * Searches `sourceText` for `quote` using normalized (case/whitespace/punctuation-insensitive)
 * substring matching. Returns the exact `[start, end]` character range in `sourceText`,
 * or `null` if the quote does not exist in `sourceText`.
 */
export function findQuoteRange(
  sourceText: string,
  quote: string
): QuoteMatchRange | null {
  if (!sourceText || !quote) return null;

  const sourceMap = normalizeWithMap(sourceText);
  const normalizedQuote = normalizeText(quote);

  if (!normalizedQuote) return null;

  const matchIdx = sourceMap.normalized.indexOf(normalizedQuote);
  if (matchIdx === -1) return null;

  const start = sourceMap.indexMap[matchIdx];
  const endCharIdx = sourceMap.indexMap[matchIdx + normalizedQuote.length - 1];

  // Expand end slightly to include trailing punctuation if it's immediately attached (e.g. closing quote)
  let end = endCharIdx + 1;
  while (end < sourceText.length && /['"”’%]/.test(sourceText[end])) {
    end++;
  }

  return { start, end };
}

/**
 * Deterministic client-side referee.
 * Checks every `confirmed` and `unclear` item's `source_quote` against `sourceText`.
 * Any item whose quote cannot be verified as a normalized substring in `sourceText`
 * is demoted to `missing` ("To be confirmed") and logged as a caught hallucination.
 */
export function verifyBriefItems(
  sourceText: string,
  rawItems: BriefItem[]
): { items: BriefItem[]; verification: VerificationSummary } {
  let totalQuotesChecked = 0;
  let verifiedQuotesCount = 0;
  let hallucinationsCaught = 0;
  const caughtItems: CaughtHallucination[] = [];

  const verifiedItems: BriefItem[] = rawItems.map((item) => {
    if (item.status === 'missing') {
      return {
        ...item,
        value: item.edited_by_user ? item.value : 'To be confirmed',
        source_quote: '',
      };
    }

    totalQuotesChecked++;
    const match = findQuoteRange(sourceText, item.source_quote);

    if (match) {
      verifiedQuotesCount++;
      return {
        ...item,
        hallucination_caught: false,
      };
    }

    // Quote failed deterministic verification -> demote to missing
    hallucinationsCaught++;
    const rejectedQuote = item.source_quote || '(no source quote provided)';
    caughtItems.push({
      id: item.id,
      label: item.label,
      category: item.category,
      rejectedQuote,
    });

    return {
      ...item,
      status: 'missing',
      value: 'To be confirmed',
      source_quote: '',
      hallucination_caught: true,
      rejected_quote: rejectedQuote,
      blocker_level: item.blocker_level ?? 'must-ask',
      question:
        item.question ||
        `Could you confirm the details for "${item.label}"? It wasn't explicitly specified in your message.`,
    };
  });

  return {
    items: verifiedItems,
    verification: {
      totalQuotesChecked,
      verifiedQuotesCount,
      hallucinationsCaught,
      caughtItems,
    },
  };
}

/**
 * Computes deterministic Confidence and Readiness metrics matching the backend formulas.
 */
export function computeBriefMetrics(
  items: BriefItem[],
  verification: VerificationSummary | null
): BriefMetrics {
  const verifiedQuotes =
    verification?.verifiedQuotesCount ??
    items.filter((i) => i.status !== 'missing' && Boolean(i.source_quote)).length;
  const totalProposedQuotes =
    verification?.totalQuotesChecked ??
    verifiedQuotes + (verification?.hallucinationsCaught ?? 0);

  const confidenceScore =
    totalProposedQuotes > 0
      ? Math.round((verifiedQuotes / totalProposedQuotes) * 1000) / 10
      : 0;

  const confirmedItems = items.filter((i) => i.status === 'confirmed').length;
  const totalItems = items.length;
  const readinessScore =
    totalItems > 0 ? Math.round((confirmedItems / totalItems) * 100) : 0;

  return {
    confidenceScore,
    verifiedQuotes,
    totalProposedQuotes,
    readinessScore,
    confirmedItems,
    totalItems,
  };
}
