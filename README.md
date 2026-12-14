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
├── Round1/
│   ├── index.html              # Official static frontend
│   ├── questionUtils.js        # Deterministic question selection & message building
│   └── shareLinks.js           # WhatsApp, SMS, and Email share-link builders
└── backend/
    ├── app/
    │   ├── main.py             # FastAPI app, CORS, IP rate limiting, API routes
    │   ├── schemas.py          # Strict Pydantic v2 request/response & internal models
    │   ├── sanitiser.py        # 8,000-char limit, control-char stripping, untrusted-data wrapper
    │   ├── llm_client.py       # Provider-agnostic LLM wrapper (NIM/OpenAI-compatible & Gemini, retries)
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
    │   ├── test_benchmark.py   # Simulated pipeline vs. naive single-call baseline (offline mock)
    │   └── live_benchmark.py   # Live-provider benchmark (skipped unless MOCK_LLM=false + LLM_API_KEY)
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
   - Supports offline deterministic `MOCK_LLM=true` mode as well as `openai_compatible` and `gemini` providers.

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

---

## API Endpoints

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Service health and active extractor/checker model configuration |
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

> Offline mode: the suite needs no API keys when `MOCK_LLM` is unset or `true`
> (the code default is mock). Note `backend/.env.example` ships with `MOCK_LLM=false`
> plus placeholder live credentials — set `MOCK_LLM=true` for a key-free offline run.
> CI (`.github/workflows/backend-ci.yml`) runs the suite with `MOCK_LLM=true`.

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
**Every number in this subsection comes from a simulated, deterministic benchmark —
no live LLM provider is called.** These results show that the verification pipeline
behaves exactly as designed on the 18-case `tests/eval_dataset.json`; they are *not*
measured model accuracy or a production performance claim.

Simulated benchmark — `tests/test_benchmark.py` (18 cases, `MockLLMClient` + rules):

- **100.0%** quote validity vs. a **simulated ~88.6%** naive single-call baseline
- **0.0%** ungrounded `Confirmed` rate (every `Confirmed` item has verified character offsets)
- **18/18** simulated hallucinations caught and rejected
- **0** vague terms (`0` vs `22` simulated baseline) and **0** prompt-injection overrides (`0` vs `2` simulated baseline) confirmed
- Bounded retry loops (`<= 2` rounds, early exit on repeated error-set hash)

> **What the "baseline" is (scope):** the baseline is a *constructed* naive mock —
> `MockLLMClient(simulate_hallucination=True)` run without the sanitiser, validators,
> or retries — that deliberately injects hallucinated, vague, and prompt-injection
> claims. It is a deterministic fixture used to demonstrate that the pipeline catches
> those injections. It is **not** a measured single-call LLM baseline.

> **What the latency is (scope):** in mock/rules mode the pipeline runs entirely
> in-process, measuring single-digit to low-tens of milliseconds (~2–4 ms average,
> ~13–16 ms p95 when measured locally). This is a **local wall-clock timing, not a
> network or live-LLM measurement**, and it varies by machine and run. It is not a
> production or provider-latency claim.

#### Live benchmark — requires credentials, not run by default

`tests/live_benchmark.py` measures the same invariants against a **real configured
provider**. It is skipped unless **both** `MOCK_LLM=false` **and** `LLM_API_KEY` are
set (`@pytest.mark.skipif`), so the default `pytest` run produces **no live numbers**
and none are reported in this README. It uses whatever provider/model `backend/.env`
configures through `LLM_PROVIDER`, `LLM_BASE_URL`, `EXTRACTOR_MODEL`, and
`CHECKER_MODEL` (e.g. an OpenAI-compatible NVIDIA NIM or Groq endpoint); the model is
not hard-coded. To run it (first 5 evaluation cases):

```bash
# backend/.env: MOCK_LLM=false, LLM_API_KEY=<key>, plus provider/model variables
cd backend
pytest -v -s tests/live_benchmark.py
```

It prints the execution-mode counts (LLM-backed vs. rules fallback), per-population
Confirmed counts, ungrounded-`Confirmed` rate, vague-term recall, missing-slot accuracy,
and p95 latency for the sampled cases.

> **Live-run status:** the benchmark reports `VALID` only when every sampled case was
> LLM-backed, `DEGRADED` when only some cases were LLM-backed, and `INVALID` when no
> case was LLM-backed. LLM-backed and fallback metrics are printed separately and are
> never combined into a single live-LLM figure; a complete fallback fails the run
> instead of passing on vacuous assertions. No live result is published here.
