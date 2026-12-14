# BriefReady

**BriefReady** turns vague, unstructured client requests into honest, editable project briefs proven by exact verbatim quotes from the client's message.

> **Core Principle:** *"LLMs propose, deterministic code decides."*  
> Nothing is ever assumed or marked `Confirmed` without deterministic verification or explicit user acceptance.

---

## Repository Structure

```text
BriefReady/
├── .github/
│   └── workflows/
│       └── backend-ci.yml      # Runs pytest on PRs targeting main/master
├── frontend/
│   ├── src/                    # Canonical React product frontend
│   ├── vercel.json             # Same-origin API rewrite for the React project
│   └── package.json
├── Round1/
│   ├── index.html              # Separate legacy Round 1 static frontend
│   ├── questionUtils.js        # Deterministic question selection & message building
│   └── shareLinks.js           # WhatsApp, SMS, and Email share-link builders
└── backend/
    ├── app/
    │   ├── main.py             # FastAPI app, CORS, IP rate limiting, API routes
    │   ├── schemas.py          # Strict Pydantic v2 request/response & internal models
    │   ├── sanitiser.py        # 8,000-char limit, control-char stripping, untrusted-data wrapper
    │   ├── llm_client.py       # Groq-primary/NIM-secondary provider clients and bounded retries
    │   ├── rules_extractor.py  # Deterministic regex/rules extractor & fallback engine
    │   ├── validators.py       # Fuzzy+exact quote/offset check, number/date & vague-term guardrails
    │   ├── state_machine.py    # Bounded orchestrator (max 2 retries, rules fallback, loop break)
    │   ├── gap_finder.py       # Project-type-aware gap checker, contradictions, confidence/readiness
    │   ├── renderer.py         # "To be confirmed" brief builder, checklist, guidance, Must/Nice questions
    │   ├── composer.py         # WhatsApp, SMS, and Email message composer (Confirmed-only recap)
    │   └── reply_merger.py     # Sentence-level verification for follow-up client replies
    ├── data/
    │   ├── gap_taxonomy.json   # Fixed 7-category website completeness checklist
    │   └── vague_terms.json    # Subjective, timeline, Hinglish, and relative-date terms
    ├── tests/
    │   ├── eval_dataset.json   # 18 test cases (happy path, vague, contradictions, injections)
    │   ├── test_validators.py  # Unit & API integration tests
    │   ├── test_part_a.py      # Part A reliability, fuzzy match, rules, composer & guidance tests
    │   ├── test_benchmark.py   # Versioned mock/live benchmark integrity tests
    │   └── live_benchmark.py   # Legacy live benchmark; not the Round 3 report
    ├── .env.example
    └── requirements.txt
```

---

## How the Verification Pipeline Works

1. **Input Sanitisation (`app/sanitiser.py`)**
   - Enforces a strict `8,000`-character limit and rejects empty payloads.
   - Strips ASCII control characters and invisible/bidi Unicode characters.
   - Escapes inner delimiter breakouts and wraps untrusted text inside `<client_request_data>...</client_request_data>` with a fixed system prompt treating the contents strictly as data.

2. **Proposal Extraction (`app/llm_client.py`)**
   - Extracts candidate claims labeled `Confirmed`, `Unclear`, or `Missing` (`quote: null` for `Missing`).
   - Supports deterministic mock mode, Groq-primary/NIM-secondary failover, and a legacy Gemini path.

3. **Deterministic Validation & Temp-0 Claim Checking (`app/validators.py`)**
   - Verifies exact verbatim substring presence (`quote in clean_text`) and computes `(start_offset, end_offset)` in Python (`QUOTE_NOT_FOUND` on failure).
   - Verifies all numbers, currency units, and dates/months in the claim appear in the quote (`NUMBER_MISMATCH`).
   - Forces any quote containing vague/subjective terms (`vague_terms.json`) or unresolved relative dates (e.g., `"next Tuesday"`) to `Unclear` (`VAGUE_TERM_CONFIRMED`).
   - Routes `Confirmed` items that pass regex checks to a narrow `temperature=0` `YES/NO` Claim Checker (`CLAIM_NOT_SUPPORTED` on `NO`).

4. **Bounded State Machine (`app/state_machine.py`)**
   - **Hard cap:** Maximum `2` retry rounds, plus per-request token (`MAX_TOKENS_PER_REQUEST`) and time (`MAX_TIME_SECONDS`) budgets.
   - **Failed-items-only retries:** Only failed items and their error codes are sent back to the extractor—never the full payload.
   - **No-progress detection:** Computes a deterministic SHA-256 hash of `(item_id, error_code)` pairs; if the hash repeats, the loop breaks immediately.
   - **Safe degradation:** Never upgrades a retried item to `Confirmed`. Unresolved items go to `rejected_claims` (or `Unclear` when only `VAGUE_TERM_CONFIRMED` applies with a valid quote).

5. **Gap Analysis, Contradictions & Rendering (`app/gap_finder.py`, `app/renderer.py`)**
   - Emits `Missing` items for unmentioned categories in `data/gap_taxonomy.json` (`pages`, `features`, `content_owner`, `deadline`, `budget`, `definition_of_done`, `platform`).
   - Flags deterministic contradictions (e.g., `"simple"` / `"1-page"` scope paired with `>= 5` features and/or tight deadlines, or conflicting budgets, deadlines, or platforms).
   - Computes deterministic metrics:
     - `confidence_score = round((verified_quotes / total_proposed_quotes) * 100, 1)`
     - `readiness_score = round((confirmed_items / total_items) * 100)`
   - Defaults every unconfirmed brief field to `"To be confirmed"` and ranks clarification questions (`must` before `nice`).

6. **Follow-Up Reply Merging (`app/reply_merger.py`)**
   - Splits client replies into exact character-offset sentences, verifies proposed updates verbatim against those sentences, keeps vague replies as `Unclear`, and returns `proposed_updates` without mutating existing `items` until the user explicitly accepts.

Provider metadata uses `mode: "llm"` for provider-only analysis, `"mixed"` when deterministic
rules supplement provider output, `"rules_fallback"` when rules produce the full extraction,
and `"mock"` for offline mock execution. `rules_supplemented` is separate from the
whole-request `rules_fallback_used` flag.

---

## API Endpoints

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Service health, provider configuration state, and active model configuration |
| `POST` | `/api/analyze` | Runs the full verification pipeline on `{"text": "..."}` |
| `POST` | `/api/merge-reply` | Verifies `{"items": [...], "reply": "..."}` against exact reply sentences |

Both `POST` endpoints enforce in-memory per-IP rate limiting (`429 Too Many Requests` when exceeded) and emit privacy-safe structured JSON logs (latencies, token usage, retry rounds, and error codes—never raw client text or quotes).

---

## Local Development & Testing

### 1. Setup

```bash
cd backend
python -m venv .venv
```

Activate the virtual environment:
- **Windows (PowerShell):** `.\.venv\Scripts\Activate.ps1`
- **macOS / Linux:** `source .venv/bin/activate`

Install dependencies and configure environment variables:

```bash
pip install -r requirements.txt
cp .env.example .env
```

> Offline mode: the backend defaults to mock mode when `MOCK_LLM` is unset. The checked-in
> `backend/.env.example` deliberately sets `MOCK_LLM=false`; its placeholder keys are not
> credentials. Set `MOCK_LLM=true` for a key-free local run.
> CI (`.github/workflows/backend-ci.yml`) runs the suite with `MOCK_LLM=true`.

#### Provider configuration (live mode)

Live extraction uses an explicit ordered provider chain: **Groq primary → NVIDIA NIM
secondary → deterministic rules fallback**. `NIM_API_KEY` is optional; when it is absent
the secondary is disabled and provider failure goes straight to rules.

| Variable | Purpose |
| --- | --- |
| `LLM_PRIMARY_PROVIDER` | `groq` (default) or `nim`. |
| `LLM_SECONDARY_PROVIDER` | `nim` (default for a Groq primary), `groq`, or `none`. |
| `GROQ_API_KEY` / `GROQ_BASE_URL` / `GROQ_EXTRACTOR_MODEL` / `GROQ_CHECKER_MODEL` | Independently configured Groq endpoint and models. |
| `NIM_API_KEY` / `NIM_BASE_URL` / `NIM_EXTRACTOR_MODEL` / `NIM_CHECKER_MODEL` | Independently configured NVIDIA NIM endpoint and models. |

**Precedence:** prefixed `GROQ_*`/`NIM_*` values win over the legacy single-provider
aliases (`LLM_API_KEY`, `LLM_BASE_URL`, `EXTRACTOR_MODEL`, `CHECKER_MODEL`); legacy
aliases apply to the **primary provider only** and never to the secondary. Missing
fields fall back to documented provider defaults. In live mode a missing primary API
key fails startup/request validation with an error naming the required variable —
NIM is never selected as a silent primary. A legacy `LLM_BASE_URL` pointing at NVIDIA
NIM while the primary is Groq is rejected with a migration hint; set
`LLM_PRIMARY_PROVIDER=nim` explicitly. `LLM_PROVIDER=gemini` keeps the legacy Gemini
path and bypasses the Groq/NIM chain.

Per call, Groq is tried first. Rate limits, 5xx responses, timeouts, and transport
errors are retried a bounded number of times by that provider, then NIM is attempted;
401/403 are not retried on Groq and switch immediately. If both providers fail, a
structured `ProviderFailoverError` carries provider attempts (no credentials or URLs)
to the existing pipeline, which falls back to rules. Deterministic quote validation,
grounding, and no-upgrade-on-retry rules still run after any provider response.

Analysis metadata reports the configured primary/secondary providers, the provider
that actually succeeded (or `rules` after extraction failure), and sanitized provider
attempt outcomes, HTTP status, latency, and token usage. Failed calls contribute any
reported token usage to the request total. Reply merging reports equivalent operation
metadata. The health endpoint reports configuration only; `reachability` remains
`unknown` because health checks never call providers. Credentials, URLs, prompts, and
client text are not included in observability metadata.

### 2. Run the API Server

```bash
cd backend
uvicorn app.main:app --reload --port 8000
```

Interactive API docs are available at `http://localhost:8000/docs`.

### 3. Run Unit Tests & Benchmark

```bash
cd backend
pytest -v -s
```

In offline `MOCK_LLM=true` / rules mode the whole suite runs without any API key.
The former `tests/test_benchmark.py` simulated numbers are withdrawn: its baseline
deliberately injected failures and was not a fair comparator. Use the Round 3
evaluation command below. Mock timing is local deterministic execution, not provider
latency or model accuracy.

The older `backend/tests/live_benchmark.py` is retained for compatibility and is not the
Round 3 report. Use `python -m evaluation.run` for the versioned benchmark. Its per-case
execution mode distinguishes provider-only (`live_llm`), mixed provider/rules (`mixed`),
whole-request deterministic fallback (`rules_fallback`), and mock output.

#### Round 3 evaluation benchmark

Run the reproducible, no-network suite (18 brief cases and 11 reply cases):

```bash
cd backend
python -m evaluation.run --mode mock --output-dir evaluation/results
```

The command writes timestamped JSON and Markdown reports. JSON retains case IDs,
expected labels, predictions, provenance checks, execution modes, outcomes, and
available telemetry, but omits input/reply text and credentials. The report includes
a concise `readme_summary`.

To explicitly run against the provider configured for the backend:

```bash
cd backend
python -m evaluation.run --mode live --output-dir evaluation/results
```

Live mode makes provider calls for both the current pipeline and baseline; the current
pipeline may also make claim-check and retry calls and can incur provider costs.
Configure the provider as described above before running.

Live results record provider/model, timestamp, benchmark version, Git revision,
worktree state, and an evaluation-input hash. `VALID` means every observation was
provider-only; `DEGRADED` means an observation was mixed, fell back, or failed;
`INVALID` means no provider-backed observation occurred. This status is a run-integrity
classification, not a quality score. Mock, mixed, and whole-request rules-fallback
populations are separate and are never presented as provider-only.

Metrics use explicit denominators; empty denominators are `null`/unavailable, not zero
or 100%. Quote validity checks exact evidence grounding, not semantic entailment.
Semantic false-`Confirmed` rate, input/output token split, and monetary cost remain
unavailable without adjudicated claim labels or richer provider telemetry. No
statistical significance is claimed. The single-call baseline uses the same public
extractor operation, prompt, and model configuration, then the same deterministic
quote validation and gap scoring; it skips claim checking and state-machine retries.
Provider-internal retries and schema repairs may still occur and are counted when the
configured client exposes attempt telemetry.

Run the evaluation integrity tests:

```bash
cd backend
pytest -q tests/test_benchmark.py
```

#### Release verification commands

Run these from the repository root. They use mocked/offline backend behavior and do not
make provider calls:

```powershell
Set-Location frontend
npm test
npx tsc -b
npm run build

Set-Location ..\backend
$env:MOCK_LLM = "true"
python -m pytest -q
python -m evaluation.run --mode mock --output-dir evaluation/results
```

On macOS/Linux, set `MOCK_LLM=true` in the shell before running the backend commands.
The benchmark command writes local reports under `backend/evaluation/results`; do not
describe these mock results as live-provider accuracy, latency, or failover evidence.

## Frontends and deployment

The **React application in `frontend/` is the canonical Round 3 submission frontend**.
Its `frontend/vercel.json` rewrites same-origin `/api/*` requests to the configured
BriefReady backend. `Round1/` is a separate legacy static frontend and must not be
mistaken for the current React workflow.

Repository configuration and `DEPLOY.md` identify the existing Vercel project
`brief_ready_demo` as rooted at `Round1/`. No Vercel project-link metadata for
`frontend/` is present in this repository, so the React frontend's remote project and
deployment status are unverified. Keep the existing Round1 project intact; use a
separate Vercel project rooted at `frontend/` for the canonical React deployment, with
the React build output set to `dist`. Verify the deployed origin and API rewrite before
claiming the React workflow is live.
