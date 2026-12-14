# BriefReady — 60-Second Judge Demo Script

## 0–10s · The Pain & Why Not a Chatbot
> "Ask a normal chatbot to turn a messy client DM into a project brief and it smoothly guesses the missing deadline, budget, or features. BriefReady refuses to guess: **LLMs propose, deterministic code decides.** Every confirmed claim must match an exact verbatim quote, and anything missing stays locked to *To be confirmed*."

## 10–25s · 1-Click Sample + Quote Proof + Contradiction Highlighting
1. On the landing screen, click **Contradictory Request** (1 click auto-analyzes).
2. Point to the **left pane**: every confirmed detail is underlined in green (`1-page`, `e-commerce`, `multi-vendor`, `dashboards`, `AI recommendations`, `enterprise SSO`, `$500`), while vague words (`simple`, `minimal`) are highlighted in amber.
3. Point to the **Draft Brief** tab on the right: show the top **Contradiction Detected** alert surfacing the exact conflicting quotes (`“simple”`, `“e-commerce”`, `“multi-vendor”`, `“dashboards”`, `“by Friday”`), plus the **Conflict** badge and inline **Why this conflicts** note directly on affected brief rows.

## 25–45s · Auto-Generated Contradiction Questions & 4-Way Reply Analysis
1. Switch to **Client Questions**: point out that targeted contradiction clarification questions (**Conflict** badge, `Contradiction detected`) are automatically generated at the top of **Must ask**, above standard `Must ask` and `Nice to ask` questions. Click **Copy** on a question—or **Copy client message** in the sticky bar (WhatsApp / Email tone).
2. Click **Merge reply** → **Fill sample reply** (`"Not $500, make it $3,500 and let us target November 30 instead of Friday. Start with a 3-page landing site with checkout only, and Maya Lin will sign off on the final build."`) → **Verify reply**.
3. Show the **4-way reply classification** summary strip and sections:
   - **Confirmed Answers** (with verbatim `reply_quote` and `Verified` badge),
   - **Partial Answers — Still Unclear** (hedged or relative answers capped at `Partial (Unclear)`),
   - **Unanswered Questions** (remaining open `Must ask` / `Nice` items), and
   - **Conflicting Information** (`Existing Confirmed` value/quote vs. `New Reply Quote`, flagging explicit revisions vs. silent contradictions).
4. Click **Accept** or **Reject** per item—updates stay pending until accepted, and accepting immediately updates **Change History**, Draft Brief, Deliverables, Client Questions, and **Readiness** score.

## 45–60s · TrustBar, Refresh & Multi-Tab Persistence
1. Point to the top **TrustBar**: `Quotes verified`, `Hallucinations caught`, the contradiction jump pill, and the honest mode badge (`AI + Quote Verified` when live, or `Backend Mock Mode (Not Live AI)` / `Rules Fallback (Not AI)` / `Offline Preview (Not AI-Verified)` when not live).
2. Refresh the browser page or open the app in a new tab: Vercel's `/api/:path*` rewrite before `/(.*)` → `/index.html` prevents 404s, and `localStorage` + cross-tab sync keeps the draft and **Change History** intact.

---

## Likely Judge Questions & Honest Answers

- **How do you guarantee the AI doesn't hallucinate?**  
  Every `Confirmed` or `Unclear` claim proposed by the LLM is checked deterministically in Python (`validators.py`): exact/normalized substring match (`start_offset`, `end_offset`), number/currency/date match (`NUMBER_MISMATCH`), content-word grounding, vague-term guardrails, and a narrow `temperature=0` YES/NO entailment check. Unverified claims are rejected or capped at `Unclear`—retries can never upgrade an item to `Confirmed`.
- **How do contradictions surface in the brief and client follow-ups?**  
  `gap_finder.py` detects `timeline_vs_scope` (even without `"simple"` wording), `scope_complexity_mismatch`, `budget_vs_scope`, `platform_conflict`, and `date_conflict` while skipping false positives on historical platforms, migrations, recurring fees, and phased budgets. `DraftBriefTab.tsx` highlights conflicting rows with a **Conflict** badge and inline explanation, and `renderer.py` + `ClientQuestionsTab.tsx` automatically generate **Must ask** contradiction clarification questions (`why: "Contradiction detected"`).
- **What happens if the LLM API is slow, rate-limited (429), or down?**  
  Client timeout is 55s (above the 40s backend budget) with a live timer and Cancel button. If the upstream LLM fails or rate-limits, the backend falls back to deterministic rules (`mode: "rules_fallback"`) and the UI displays an explicit warning banner—never pretending fallback output is AI-verified. If the backend itself is offline, the UI surfaces an error with **Retry** and an explicit optional **Offline Preview (not AI-verified)**.
- **How does Reply Merger handle 4-way classifications, changed minds, or vague replies?**  
  `reply_merger.py` classifies follow-ups into **Confirmed Answers**, **Partial Answers — Still Unclear** (e.g., `"next Friday"`, `"maybe $3,000"`), **Unanswered Questions**, and **Conflicting Information** (distinguishing explicit revisions like `"Not $500, make it $3,500"` from silent contradictions against confirmed items) while blocking unverified/injection lines in `rejected_updates`.
- **Why does the demo say `Backend Mock Mode` if no key is set?**  
  We never disguise offline/mock runs as live AI. When `MOCK_LLM=false` and `LLM_API_KEY` is configured on the backend, the badge reads `AI + Quote Verified` with the active model name—and `EVALUATION_RESULTS.md` likewise separates offline deterministic harness results from live LLM benchmarks.
