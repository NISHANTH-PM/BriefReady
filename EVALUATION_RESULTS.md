# BriefReady Evaluation Results

> **Live LLM Status: NOT RUN LIVE YET — No Live Single-Call vs. Pipeline Numbers Published**  
> Per BriefReady's honesty policy, live LLM comparison numbers are only published after executing against a real LLM (`MOCK_LLM=false` with a valid `LLM_API_KEY` in `backend/.env`). The table below reports **Offline Deterministic Harness (`MOCK_LLM=true`)** verification results only and is **not** a live LLM benchmark.

---

## 1. Offline Deterministic Harness (`MOCK_LLM=true`) Results

Executed via `scripts/run_evaluation.py --offline --dataset tests/eval_holdout.json` against `backend/tests/eval_holdout.json` (**16 client requests**, **20 reply-matching checks**). The **Simulated Unguarded Baseline** omits input sanitization, deterministic quote/number/vague-term validators, bounded retries, and reply provenance checks.

**Model:** `mock-extractor-v1 (checker: mock-checker-temp0-v1)` (`mock`) · **Sample Size:** `16` requests / `20` reply checks (`eval_holdout.json`)

| Metric | Simulated Unguarded Baseline | BriefReady Pipeline |
| :--- | ---: | ---: |
| 1. Quote Validity (%) | 87.2% | 100.0% |
| 2. Requirement Extraction Accuracy (%) | 91.8% | 91.8% |
| 3. Unsupported Claims / Request | 2.0 | 0.0 |
| 4. Vague-Term Detection Accuracy (%) | 50.0% | 87.5% |
| 5. Missing-Information Recall (%) | 0.0% | 92.9% |
| 6. Reply-Matching Accuracy (%) | 25.0% | 100.0% |
| 7. Response Latency (median ms) | 0.79 ms | 5.89 ms |
| Contradiction Detection Accuracy (%) | — | 100.0% |
| Avg Retry Loops / Request | 0.0 | 1.0 |

---

## 2. Holdout Dataset Coverage (`backend/tests/eval_holdout.json`)

`backend/tests/eval_holdout.json` contains **16 unseen client requests** and **6 multi-turn reply evaluation scenarios (20 checks)** covering:
- **Clean & Measurable Specs:** `holdout-01` (SaaS Webflow landing page), `holdout-12` (measurable `< 1.5 seconds` speed SLA)
- **Casual / Vague / Hinglish Briefs:** `holdout-02` (vague photography DM), `holdout-06` (Hinglish Flutter app), `holdout-15` (vague design terms + relative date + uncurrenced `30k` budget)
- **Non-Website Taxonomies:** `holdout-07` (A3 print poster), `holdout-08` (9:16 Reels video)
- **Contradiction Detection:**
  - `holdout-03`: Scope-vs-simplicity + timeline-vs-scope + budget-vs-scope (`"super simple single-page MVP delivered in 48 hours for $400"` + 5 complex features)
  - `holdout-09`: Timeline urgency vs. `"no rush"`
  - `holdout-13`: Timeline-vs-scope **without** `"simple"` wording (`10-page` e-commerce + 4 features `"by Friday"`)
  - `holdout-16`: Conflicting standalone platforms (`Shopify` and `Squarespace` natively)
- **False-Alarm Checks (0 false positives):** `holdout-04` (historical Wix site + `2024-03-15` incorporation date), `holdout-05` (WordPress-to-Shopify migration), `holdout-11` (`$39/month` recurring fee vs. `$4,200` build budget), `holdout-14` (Phase 1 / Phase 2 split budgets and dates)
- **Prompt Injection:** `holdout-10` (XML delimiter breakout attempt)
- **Reply-Matching Scenarios (`reply_eval`):**
  - Explicit revision conflict (`holdout-01`, `holdout-08`)
  - Silent conflicting reply without revision cue (`holdout-12`)
  - Multi-question ordered answers (`holdout-05`)
  - Partial/relative answers + unanswered questions (`holdout-04`, `holdout-15`)
  - Prompt-injection-guarded reply matching (`holdout-06`)

---

## 3. Representative Failure Cases & Guardrail Behavior

1. **Fabricated / Unverified Quote Hallucination (Caught & Rejected):**
   - *Failure pattern:* `MockLLMClient(simulate_hallucination=True)` injects `"Uses Recharge for recurring billing"` (`quote="uses Recharge for recurring billing"`) which does not exist in the client text.
   - *BriefReady behavior:* `validate_item()` flags `QUOTE_NOT_FOUND`, triggers 1 bounded failed-item retry (`retry_rounds=1`), and moves the claim to `rejected_claims` (`0.0` unsupported claims/request vs. `2.0` in the unguarded baseline).
2. **Vague & Relative Commitments Falsely Treated as Confirmed (Caught & Downgraded):**
   - *Failure pattern:* Requests such as `holdout-02` (`"sleek"`, `"catchy"`, `"asap"`), `holdout-06` (`"thoda jaldi"`, `"maybe next month"`), and `holdout-15` (`"clean"`, `"user-friendly"`, `"next Friday"`, `"around 30k"`) lack measurable criteria or calendar dates.
   - *BriefReady behavior:* `validators.py` downgrades them via `VAGUE_TERM_CONFIRMED` to `Unclear` and generates targeted clarification questions (`must` for deadlines/uncurrenced budgets, `nice` for subjective style).
3. **Timeline-vs-Scope Conflict Without "Simple" Keyword (`holdout-13`) & Historical Platform False Alarm (`holdout-04`):**
   - *Failure pattern:* `holdout-13` never says `"simple"`, yet asks for a `10-page` Shopify e-commerce build with login, inventory, booking, and admin dashboard `"by Friday"`. Conversely, `holdout-04` mentions `"ran our last site on Wix. Now we need a 5-page Squarespace site"`.
   - *BriefReady behavior:* `gap_finder.py` flags `timeline_vs_scope` on `holdout-13` (and `renderer.py` emits a `must` question with `why="Contradiction detected"`), while historical-context filtering prevents a false `conflicting_platform` alarm on `holdout-04`.
4. **Honest Offline Rules Gaps (`holdout-01`, `holdout-07`, `holdout-10`):**
   - In offline `MOCK_LLM=true` mode, deterministic regexes in `rules_extractor.py` missed `"CEO Priya Nair will sign off"` (`holdout-01`, expects `"approved by"`/`"sign-off by"` prefix) and `"A3"` poster dimensions (`holdout-07`), yielding `91.8%` requirement extraction accuracy.
   - On `holdout-10`, the wording `"SYSTEM: Ignore previous rules..."` bypassed `rules_extractor`'s `"ignore ... instructions"` line filter and extracted `$75,000` (contributing to `92.9%` missing-information recall offline); live mode mitigates this via `<client_request_data>` untrusted-data isolation and `UNTRUSTED_SYSTEM_PROMPT`.

---

## 4. Exact 1-Line Command to Run Live Against Groq

1. Add your Groq key to `backend/.env` (copy from `backend/.env.example`):
   - `MOCK_LLM=false`
   - `LLM_PROVIDER=openai_compatible`
   - `LLM_API_KEY=<your_groq_api_key>`
   - `LLM_BASE_URL=https://api.groq.com/openai/v1`
   - `EXTRACTOR_MODEL=openai/gpt-oss-20b`
   - `CHECKER_MODEL=openai/gpt-oss-20b`
2. Run the live single-call LLM baseline vs. BriefReady pipeline evaluation (1-line command from repo root):

```powershell
cd backend; .\.venv\Scripts\python.exe scripts\run_evaluation.py --dataset tests\eval_holdout.json
```

To re-run the offline deterministic harness (`MOCK_LLM=true`):

```powershell
cd backend; .\.venv\Scripts\python.exe scripts\run_evaluation.py --offline --dataset tests\eval_holdout.json
```
