import { analyzeViaBackend, ApiError } from '../api/briefApi';
import type { BriefExtractionResult, BriefItem, ContradictionItem } from '../types/brief';
import { computeBriefMetrics, verifyBriefItems } from './verifier';

export class ExtractionError extends Error {
  readonly code: 'EMPTY_INPUT' | 'TOO_LONG' | 'RATE_LIMIT' | 'TIMEOUT' | 'NETWORK' | 'SERVER' | 'CONFIG' | 'CANCELLED';
  readonly canUseOfflineFallback: boolean;

  constructor(
    code: ExtractionError['code'],
    message: string,
    canUseOfflineFallback = false
  ) {
    super(message);
    this.name = 'ExtractionError';
    this.code = code;
    this.canUseOfflineFallback = canUseOfflineFallback;
  }
}

const VAGUE_TERMS_CATALOG: Array<{
  pattern: RegExp;
  label: string;
  explanation: string;
  question: string;
}> = [
  {
    pattern: /\bmodern\b/i,
    label: 'Aesthetic: "modern"',
    explanation: '"modern" is subjective (editorial, minimalist, bold SaaS, or brutalist?)',
    question: 'When you say "modern", are there 2–3 reference websites whose look & feel you like?',
  },
  {
    pattern: /\bquickly\b/i,
    label: 'Timeline: "quickly"',
    explanation: '"quickly" has no target date or sprint milestone',
    question: 'What exact target launch date or week are you aiming for?',
  },
  {
    pattern: /\basap\b/i,
    label: 'Timeline: "ASAP"',
    explanation: '"ASAP" does not specify a concrete deadline or priority order',
    question: 'Is there a hard external deadline (event, launch, campaign) driving "ASAP"?',
  },
  {
    pattern: /\bsoon\b/i,
    label: 'Timeline: "soon"',
    explanation: '"soon" is open-ended without a calendar date',
    question: 'What specific date or timeframe does "soon" mean for your team?',
  },
  {
    pattern: /\bclean\b/i,
    label: 'Visual Density: "clean"',
    explanation: '"clean" could mean sparse whitespace, strict grid, or minimal copy',
    question: 'By "clean", do you prefer minimal copy with lots of whitespace or a structured information grid?',
  },
  {
    pattern: /\bsimple\b|\bsuper simple\b|\bminimal\b/i,
    label: 'Scope: "simple / minimal"',
    explanation: '"simple" is relative and often hides unstated features or flows',
    question: 'Which core 1–2 user actions must work in v1 for this to feel complete yet simple?',
  },
  {
    pattern: /\bpremium\b/i,
    label: 'Brand Tone: "premium"',
    explanation: '"premium" needs visual & copy references to avoid misaligned design',
    question: 'Which brand or site represents the "premium" feel you have in mind?',
  },
  {
    pattern: /\bfast\b/i,
    label: 'Performance: "fast"',
    explanation: '"fast" has no measurable target (e.g., Core Web Vitals or sub-2s LCP)',
    question: 'Are there specific performance targets or heavy media assets (video/3D) we should plan around?',
  },
  {
    pattern: /\bnice\b|\bsleek\b|\bprofessional\b/i,
    label: 'Visual Direction: subjective adjective',
    explanation: 'Subjective style adjective without concrete brand guidelines',
    question: 'Do you have existing brand colors, fonts, or inspiration links we should match?',
  },
];

/**
 * Deterministic heuristic extractor used ONLY when the user explicitly requests
 * an offline preview because the backend is unreachable. Never invents claims.
 */
function extractHeuristic(text: string): BriefItem[] {
  const items: BriefItem[] = [];
  let idx = 1;
  const nextId = () => `offline-${idx++}`;

  const deliverableMatch = text.match(
    /\b(\d+-page\s+)?(website|web\s*app|mobile\s*app|landing\s*page|storefront|shopify\s*site|portfolio|dashboard|mvp|app|redesign)\b/i
  );
  if (deliverableMatch) {
    items.push({
      id: nextId(),
      category: 'Deliverables',
      label: 'Primary Deliverable',
      value: deliverableMatch[0].trim(),
      status: 'confirmed',
      source_quote: deliverableMatch[0].trim(),
      edited_by_user: false,
      checked: false,
    });
  } else {
    items.push({
      id: nextId(),
      category: 'Deliverables',
      label: 'Primary Deliverable',
      value: 'To be confirmed',
      status: 'missing',
      source_quote: '',
      edited_by_user: false,
      blocker_level: 'must-ask',
      question: 'What exact deliverable are we building (website, web app, landing page, or mobile app)?',
    });
  }

  const budgetMatch = text.match(/(\$[\d,]+(?:\s*(?:max|cap|budget|k))?|\b\d+k\s*budget\b)/i);
  if (budgetMatch) {
    items.push({
      id: nextId(),
      category: 'Constraints',
      label: 'Budget Mentioned',
      value: budgetMatch[0].trim(),
      status: 'confirmed',
      source_quote: budgetMatch[0].trim(),
      edited_by_user: false,
    });
  } else {
    items.push({
      id: nextId(),
      category: 'Constraints',
      label: 'Budget Range',
      value: 'To be confirmed',
      status: 'missing',
      source_quote: '',
      edited_by_user: false,
      blocker_level: 'must-ask',
      question: 'What target budget range have you set aside for this project?',
    });
  }

  const hardDateMatch = text.match(
    /\b((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:,?\s+\d{4})?|\d{4}-\d{2}-\d{2})\b/i
  );
  if (hardDateMatch) {
    items.push({
      id: nextId(),
      category: 'Dates',
      label: 'Target Timeline',
      value: hardDateMatch[0].trim(),
      status: 'confirmed',
      source_quote: hardDateMatch[0].trim(),
      temporal_role: 'commitment',
      edited_by_user: false,
    });
  }

  const relDateMatch = text.match(
    /\b(by\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|next\s+week|end\s+of\s+(?:the\s+)?month)|next\s+(?:monday|tuesday|wednesday|thursday|friday))\b/i
  );
  if (relDateMatch && !hardDateMatch) {
    items.push({
      id: nextId(),
      category: 'Dates',
      label: 'Relative Date',
      value: `"${relDateMatch[0].trim()}" — relative date without calendar date`,
      status: 'unclear',
      source_quote: relDateMatch[0].trim(),
      temporal_role: 'commitment',
      edited_by_user: false,
      blocker_level: 'must-ask',
      question: `What exact calendar date does "${relDateMatch[0].trim()}" refer to?`,
    });
  }

  const mobileMatch = text.match(/\b(work on phones|mobile[- ]friendly|responsive|ios|android)\b/i);
  if (mobileMatch) {
    items.push({
      id: nextId(),
      category: 'Constraints',
      label: 'Platform / Device Support',
      value: mobileMatch[0].trim(),
      status: 'confirmed',
      source_quote: mobileMatch[0].trim(),
      edited_by_user: false,
    });
  }

  for (const term of VAGUE_TERMS_CATALOG) {
    const match = text.match(term.pattern);
    if (match) {
      items.push({
        id: nextId(),
        category: 'Vague Terms',
        label: term.label,
        value: term.explanation,
        status: 'unclear',
        source_quote: match[0],
        edited_by_user: false,
        blocker_level: term.label.includes('Timeline') ? 'must-ask' : 'nice-to-ask',
        question: term.question,
      });
    }
  }

  if (!/\b(\d+[-\s]*pages?|sitemap|home|about|contact|checkout|login)\b/i.test(text)) {
    items.push({
      id: nextId(),
      category: 'Missing Decisions',
      label: 'Pages / Sitemap',
      value: 'To be confirmed',
      status: 'missing',
      source_quote: '',
      edited_by_user: false,
      blocker_level: 'must-ask',
      question: 'Which specific pages, screens, or user flows should be included?',
    });
  }

  if (!/\b(copy|content|photos|figma|assets|logo|brand)\b/i.test(text)) {
    items.push({
      id: nextId(),
      category: 'Responsibilities',
      label: 'Content & Asset Owner',
      value: 'To be confirmed',
      status: 'missing',
      source_quote: '',
      edited_by_user: false,
      blocker_level: 'must-ask',
      question: 'Who will provide copy, branding, and imagery (client or developer)?',
    });
  }

  if (!hardDateMatch && !relDateMatch) {
    items.push({
      id: nextId(),
      category: 'Dates',
      label: 'Target Deadline',
      value: 'To be confirmed',
      status: 'missing',
      source_quote: '',
      edited_by_user: false,
      blocker_level: 'must-ask',
      question: 'What is your target launch date or hard deadline?',
    });
  }

  return items;
}

function detectOfflineContradictions(text: string): ContradictionItem[] {
  const contradictions: ContradictionItem[] = [];
  const simplicity = text.match(/\b(?:simple|super simple|minimal|basic|1-page|single-page)\b/i);
  const features = Array.from(
    new Set(
      (
        text.match(
          /\b(?:e-?commerce|multi-vendor|dashboards?|ai\s+recommendations?|sso|login|payments?|checkout|booking|analytics|live\s+chat)\b/gi
        ) ?? []
      ).map((m) => m.toLowerCase())
    )
  );
  if (simplicity && features.length >= 3) {
    contradictions.push({
      id: 'offline-contradiction-scope',
      type: 'scope_complexity_mismatch',
      description: `Contradiction: request asks for "${simplicity[0]}" scope alongside complex features (${features.slice(0, 4).join(', ')}).`,
      item_ids: [],
      quotes: [simplicity[0], ...features.slice(0, 3)],
    });
  }
  return contradictions;
}

/**
 * Explicit offline deterministic rules preview (ONLY invoked when user chooses offline fallback).
 */
export function extractBriefOfflinePreview(text: string): BriefExtractionResult {
  const trimmed = text.trim();
  if (!trimmed) {
    return {
      items: [],
      verification: {
        totalQuotesChecked: 0,
        verifiedQuotesCount: 0,
        hallucinationsCaught: 0,
        caughtItems: [],
      },
      extractorMode: 'offline-fallback',
    };
  }

  const rawItems = extractHeuristic(trimmed);
  const { items, verification } = verifyBriefItems(trimmed, rawItems);
  const metrics = computeBriefMetrics(items, verification);
  const contradictions = detectOfflineContradictions(trimmed);

  return {
    items,
    verification,
    contradictions,
    metrics,
    extractorMode: 'offline-fallback',
  };
}

/**
 * Primary extractor: always calls the real FastAPI backend (`/api/analyze`).
 * Surfaces explicit, honest errors instead of silently falling back to regex.
 */
export async function extractBrief(
  text: string,
  options?: { signal?: AbortSignal }
): Promise<BriefExtractionResult> {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new ExtractionError(
      'EMPTY_INPUT',
      'Paste a client message or pick a sample prompt before building your brief.',
      false
    );
  }
  if (trimmed.length > 8000) {
    throw new ExtractionError(
      'TOO_LONG',
      `Client message is ${trimmed.length.toLocaleString()} characters (maximum is 8,000). Please shorten or split the message.`,
      false
    );
  }

  try {
    return await analyzeViaBackend(trimmed, { signal: options?.signal });
  } catch (err) {
    if (err instanceof ApiError) {
      const codeMap: Record<ApiError['code'], ExtractionError['code']> = {
        VALIDATION: 'EMPTY_INPUT',
        RATE_LIMIT: 'RATE_LIMIT',
        CONFIG_ERROR: 'CONFIG',
        SERVER_ERROR: 'SERVER',
        TIMEOUT: 'TIMEOUT',
        NETWORK_ERROR: 'NETWORK',
        CANCELLED: 'CANCELLED',
      };
      throw new ExtractionError(
        codeMap[err.code],
        err.message,
        err.canUseOfflineFallback
      );
    }
    throw new ExtractionError(
      'SERVER',
      'Unexpected error communicating with the verification server. Please retry.',
      true
    );
  }
}
