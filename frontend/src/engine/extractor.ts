import { analyzeViaBackendDetailed } from '../api/briefApi';
import { SAMPLE_INPUTS } from '../data/samples';
import type { BriefExtractionResult, BriefItem, BriefQuestion } from '../types/brief';
import { computeBriefMetrics, normalizeText, verifyBriefItems } from './verifier';

export class ExtractionError extends Error {
  readonly code: 'EMPTY_INPUT' | 'RATE_LIMIT' | 'TIMEOUT';

  constructor(code: 'EMPTY_INPUT' | 'RATE_LIMIT' | 'TIMEOUT', message: string) {
    super(message);
    this.name = 'ExtractionError';
    this.code = code;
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
    pattern: /\b(?:quickly|jaldi)\b/i,
    label: 'Timeline: "quickly"',
    explanation: '"quickly" / "jaldi" has no target date or sprint milestone',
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

function buildVagueChatMock(): BriefItem[] {
  return [
    {
      id: 'vc-1',
      category: 'Deliverables',
      label: 'Primary Deliverable',
      value: 'Website build',
      status: 'confirmed',
      source_quote: 'website',
      edited_by_user: false,
      checked: false,
    },
    {
      id: 'vc-2',
      category: 'Constraints',
      label: 'Device Support',
      value: 'Responsive mobile-friendly layout ("work on phones")',
      status: 'confirmed',
      source_quote: 'work on phones',
      edited_by_user: false,
    },
    {
      id: 'vc-3',
      category: 'Features',
      label: 'Sitemap & Blog',
      // Deliberate AI hallucination: this quote does NOT exist in the Vague Chat sample!
      // The deterministic verifier will catch it and demote it to "missing".
      value: '5-page marketing site with blog & contact form',
      status: 'confirmed',
      source_quote: '5-page marketing site with blog',
      edited_by_user: false,
      blocker_level: 'must-ask',
      question: 'Which exact pages and sections do you need (e.g., Home, About, Services, Contact)?',
    },
    {
      id: 'vc-4',
      category: 'Vague Terms',
      label: 'Design Style ("modern")',
      value: '"modern" — aesthetic direction undefined',
      status: 'unclear',
      source_quote: 'modern',
      edited_by_user: false,
      blocker_level: 'nice-to-ask',
      question: 'Could you share 2–3 websites you consider "modern" so we align on visual style?',
    },
    {
      id: 'vc-5',
      category: 'Vague Terms',
      label: 'Delivery Speed ("quickly")',
      value: '"quickly" — no target launch date specified',
      status: 'unclear',
      source_quote: 'quickly',
      edited_by_user: false,
      blocker_level: 'must-ask',
      question: 'What exact target launch date or week does "quickly" mean for you?',
    },
    {
      id: 'vc-6',
      category: 'Vague Terms',
      label: 'Layout Feel ("clean")',
      value: '"clean" — subjective layout & content density',
      status: 'unclear',
      source_quote: 'clean',
      edited_by_user: false,
      blocker_level: 'nice-to-ask',
      question: 'What does "clean" mean to you — minimal copy, bold typography, or structured cards?',
    },
    {
      id: 'vc-7',
      category: 'Missing Decisions',
      label: 'Pages / Sitemap',
      value: 'To be confirmed',
      status: 'missing',
      source_quote: '',
      edited_by_user: false,
      blocker_level: 'must-ask',
      question: 'How many pages or sections should be included in the initial launch?',
    },
    {
      id: 'vc-8',
      category: 'Responsibilities',
      label: 'Content & Copy Owner',
      value: 'To be confirmed',
      status: 'missing',
      source_quote: '',
      edited_by_user: false,
      blocker_level: 'must-ask',
      question: 'Who will provide the final copy, logo, and photos — your team or should we include copywriting?',
    },
    {
      id: 'vc-9',
      category: 'Dates',
      label: 'Target Deadline',
      value: 'To be confirmed',
      status: 'missing',
      source_quote: '',
      edited_by_user: false,
      blocker_level: 'must-ask',
      question: 'What is your hard launch date, and when can you kick off?',
    },
    {
      id: 'vc-10',
      category: 'Constraints',
      label: 'Budget Range',
      value: 'To be confirmed',
      status: 'missing',
      source_quote: '',
      edited_by_user: false,
      blocker_level: 'must-ask',
      question: 'Do you have a target budget range in mind so I can tailor the scope?',
    },
  ];
}

function buildAgencyEmailMock(): BriefItem[] {
  return [
    {
      id: 'ae-1',
      category: 'Deliverables',
      label: 'Core Storefront',
      value: '5-page Shopify storefront for Roast & Co.',
      status: 'confirmed',
      source_quote: '5-page Shopify storefront',
      edited_by_user: false,
      checked: false,
    },
    {
      id: 'ae-2',
      category: 'Features',
      label: 'Subscription Flow',
      value: 'Monthly coffee subscription flow',
      status: 'confirmed',
      source_quote: 'monthly subscription flow',
      edited_by_user: false,
      checked: false,
    },
    {
      id: 'ae-3',
      category: 'Deliverables',
      label: 'About Page',
      value: 'Dedicated About Us story page',
      status: 'confirmed',
      source_quote: 'About Us story page',
      edited_by_user: false,
      checked: false,
    },
    {
      id: 'ae-4',
      category: 'Dates',
      label: 'Target Launch Date',
      value: 'October 18 (before holiday market)',
      status: 'confirmed',
      source_quote: 'target launch is October 18',
      edited_by_user: false,
    },
    {
      id: 'ae-5',
      category: 'Constraints',
      label: 'Budget Cap',
      value: 'Capped at $4,500',
      status: 'confirmed',
      source_quote: 'Budget is capped at $4,500',
      edited_by_user: false,
    },
    {
      id: 'ae-6',
      category: 'Responsibilities',
      label: 'Design & Photography Assets',
      value: 'Client internal designer supplies Figma files & product photos by next Tuesday',
      status: 'confirmed',
      source_quote: 'internal designer will supply Figma files and product photos by next Tuesday',
      edited_by_user: false,
    },
    {
      id: 'ae-7',
      category: 'Constraints',
      label: 'Compliance Requirement',
      // Deliberate AI hallucination: email never mentions SOC2!
      value: 'SOC2 certified hosting & GDPR audit',
      status: 'confirmed',
      source_quote: 'SOC2 certified hosting',
      edited_by_user: false,
      blocker_level: 'nice-to-ask',
      question: 'Are there any specific security, tax, or regional compliance requirements for checkout?',
    },
    {
      id: 'ae-8',
      category: 'Vague Terms',
      label: 'Brand Feel ("premium")',
      value: '"feel premium" — subjective visual & motion polish',
      status: 'unclear',
      source_quote: 'feel premium',
      edited_by_user: false,
      blocker_level: 'nice-to-ask',
      question: 'Are there any motion/typography details in the Figma files that define the "premium" feel?',
    },
    {
      id: 'ae-9',
      category: 'Vague Terms',
      label: 'Mobile Speed ("load fast")',
      value: '"load fast on mobile" — no numeric LCP target defined',
      status: 'unclear',
      source_quote: 'load fast on mobile',
      edited_by_user: false,
      blocker_level: 'nice-to-ask',
      question: 'Should we optimize product imagery for sub-2s mobile load times?',
    },
    {
      id: 'ae-10',
      category: 'Missing Decisions',
      label: 'Shopify Plan & App Fees',
      value: 'To be confirmed',
      status: 'missing',
      source_quote: '',
      edited_by_user: false,
      blocker_level: 'must-ask',
      question: 'Will subscription app fees (e.g., Recharge/Skio) and Shopify plan costs be billed separately from the $4,500 build?',
    },
    {
      id: 'ae-11',
      category: 'Responsibilities',
      label: 'Copywriting & Domain Access',
      value: 'To be confirmed',
      status: 'missing',
      source_quote: '',
      edited_by_user: false,
      blocker_level: 'must-ask',
      question: 'Who will provide the final copy for the 5 pages and DNS/Shopify store collaborator access?',
    },
  ];
}

function buildContradictoryMock(): BriefItem[] {
  return [
    {
      id: 'cr-1',
      category: 'Deliverables',
      label: 'Initial Format',
      value: '1-page MVP',
      status: 'confirmed',
      source_quote: '1-page MVP',
      edited_by_user: false,
      checked: false,
    },
    {
      id: 'cr-2',
      category: 'Dates',
      label: 'Requested Deadline',
      value: 'By Friday',
      status: 'confirmed',
      source_quote: 'by Friday',
      edited_by_user: false,
    },
    {
      id: 'cr-3',
      category: 'Constraints',
      label: 'Budget Cap',
      value: '$500 maximum',
      status: 'confirmed',
      source_quote: '$500 max',
      edited_by_user: false,
    },
    {
      id: 'cr-4',
      category: 'Features',
      label: 'Requested Enterprise Scope',
      value: 'Custom e-commerce, multi-vendor dashboards, AI recommendations, enterprise SSO',
      status: 'confirmed',
      source_quote: 'full custom e-commerce, multi-vendor dashboards, AI recommendations, and enterprise SSO',
      edited_by_user: false,
      checked: false,
    },
    {
      id: 'cr-5',
      category: 'Features',
      label: 'Payment Gateway',
      // Deliberate AI hallucination: Stripe is never mentioned in the message!
      value: 'Stripe checkout integration',
      status: 'confirmed',
      source_quote: 'Stripe checkout integration',
      edited_by_user: false,
      blocker_level: 'must-ask',
      question: 'Which payment processor (if any) is needed for Phase 1?',
    },
    {
      id: 'cr-6',
      category: 'Vague Terms',
      label: 'Scope Conflict ("super simple")',
      value: '"super simple" conflicts with multi-vendor + AI + SSO',
      status: 'unclear',
      source_quote: 'super simple',
      edited_by_user: false,
      blocker_level: 'must-ask',
      question: 'The message asks for a "super simple 1-page MVP" alongside multi-vendor, AI, and SSO — which single core workflow should ship for $500 by Friday?',
    },
    {
      id: 'cr-7',
      category: 'Vague Terms',
      label: 'Scope Conflict ("keep it minimal")',
      value: '"keep it minimal" requires cutting Phase 2 features',
      status: 'unclear',
      source_quote: 'keep it minimal',
      edited_by_user: false,
      blocker_level: 'must-ask',
      question: 'Can we defer multi-vendor dashboards, AI recommendations, and SSO to Phase 2?',
    },
    {
      id: 'cr-8',
      category: 'Missing Decisions',
      label: 'Phase 1 Priority Cut',
      value: 'To be confirmed',
      status: 'missing',
      source_quote: '',
      edited_by_user: false,
      blocker_level: 'must-ask',
      question: 'If we must hit Friday and $500, should we build a waitlist/validation landing page first?',
    },
    {
      id: 'cr-9',
      category: 'Responsibilities',
      label: 'Content & Product Data Owner',
      value: 'To be confirmed',
      status: 'missing',
      source_quote: '',
      edited_by_user: false,
      blocker_level: 'nice-to-ask',
      question: 'Who will supply product catalog data, branding, and hosting credentials?',
    },
  ];
}

/**
 * Deterministic heuristic extractor for arbitrary custom client messages
 * typed or pasted by judges/users. Never invents facts; every Confirmed or
 * Unclear item is anchored to an exact substring from `text`.
 */
function extractHeuristic(text: string): BriefItem[] {
  const items: BriefItem[] = [];
  let idx = 1;
  const nextId = () => `custom-${idx++}`;

  // 1. Detect concrete deliverables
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

  // 2. Detect explicit budget / money (currencied -> confirmed; uncurrenced like "budget 20k" -> unclear)
  const budgetMatch = text.match(
    /((?:\$|₹|€|£)\s?[\d,]+(?:\s*(?:k|lakh|lakhs|max|cap|budget))?|\b\d+k\s*budget\b)/i
  );
  const uncurrencedBudgetMatch = !budgetMatch
    ? text.match(/\bbudget(?:\s+(?:is|of|around|about))?\s+\d[\d,]*(?:\s?(?:k|lakh|lakhs))?\b/i)
    : null;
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
  } else if (uncurrencedBudgetMatch) {
    items.push({
      id: nextId(),
      category: 'Constraints',
      label: 'Budget (Currency Needed)',
      value: `${uncurrencedBudgetMatch[0].trim()} — currency not specified`,
      status: 'unclear',
      source_quote: uncurrencedBudgetMatch[0].trim(),
      edited_by_user: false,
      blocker_level: 'must-ask',
      question: 'Which currency is this budget in (e.g., INR or USD)?',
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

  // 3. Detect explicit dates
  const dateMatch = text.match(
    /\b(by\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|next\s+week|end\s+of\s+month|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}))\b/i
  );
  if (dateMatch) {
    items.push({
      id: nextId(),
      category: 'Dates',
      label: 'Target Timeline',
      value: dateMatch[0].trim(),
      status: 'confirmed',
      source_quote: dateMatch[0].trim(),
      edited_by_user: false,
    });
  }

  // 4. Detect device / platform constraints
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

  // 5. Scan for vague / subjective terms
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

  // 6. Always ensure unmentioned core brief pillars are locked to "To be confirmed"
  if (!/\b(\d+\s*pages?|sitemap|home|about|contact|checkout|login)\b/i.test(text)) {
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

  if (!dateMatch) {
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

function buildOfflineQuestions(items: BriefItem[]): BriefQuestion[] {
  return items
    .filter((item) => item.status !== 'confirmed' && item.question)
    .map((item) => ({
      id: `q-${item.id}`,
      priority: item.blocker_level === 'must-ask' ? 'must' : 'nice',
      status: 'open',
      text: item.question as string,
      linked_item_id: item.id,
      source_quote: item.source_quote || null,
      why: null,
    }));
}

/**
 * Synchronous real-time extractor for instant split-screen updates.
 * Runs the same deterministic `verifyBriefItems` referee with zero delay.
 */
export function extractBriefSync(text: string): BriefExtractionResult {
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
      questions: [],
      extractorMode: 'heuristic',
    };
  }

  const normalizedInput = normalizeText(trimmed);
  const sampleVague = normalizeText(SAMPLE_INPUTS[0].text);
  const sampleEmail = normalizeText(SAMPLE_INPUTS[1].text);
  const sampleContradictory = normalizeText(SAMPLE_INPUTS[2].text);

  let rawItems: BriefItem[];
  let extractorMode: 'mock-sample' | 'heuristic' = 'mock-sample';

  if (normalizedInput === sampleVague) {
    rawItems = buildVagueChatMock();
  } else if (normalizedInput === sampleEmail) {
    rawItems = buildAgencyEmailMock();
  } else if (normalizedInput === sampleContradictory) {
    rawItems = buildContradictoryMock();
  } else {
    extractorMode = 'heuristic';
    rawItems = extractHeuristic(trimmed);
  }

  const neutralItems = rawItems.map((item) =>
    item.category === 'Dates' ? { ...item, temporalRole: item.temporalRole ?? null } : item
  );
  const { items, verification } = verifyBriefItems(trimmed, neutralItems);
  const metrics = computeBriefMetrics(items, verification);

  return {
    items,
    verification,
    metrics,
    questions: buildOfflineQuestions(items),
    extractorMode,
  };
}

/**
 * Public async extractor interface.
 * Calls POST /api/analyze when the FastAPI backend is reachable, and falls back
 * gracefully to the offline deterministic verifier so static deployments still work.
 */
export async function extractBrief(text: string): Promise<BriefExtractionResult> {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new ExtractionError(
      'EMPTY_INPUT',
      'Paste a client message or pick a sample prompt before building your brief.'
    );
  }

  // Simulate realistic error paths if triggered for testing/demo
  if (trimmed === '/error-rate-limit') {
    throw new ExtractionError(
      'RATE_LIMIT',
      'Extractor rate limit reached (429). Please wait a few seconds and try again.'
    );
  }
  if (trimmed === '/error-timeout') {
    throw new ExtractionError(
      'TIMEOUT',
      'Extractor timed out after 15s. Your draft text is safe — please retry.'
    );
  }

  const { result: backendResult, fallbackNotice } = await analyzeViaBackendDetailed(trimmed);
  if (backendResult) {
    return backendResult;
  }

  const offline = extractBriefSync(trimmed);
  return fallbackNotice ? { ...offline, fallbackNotice } : offline;
}
