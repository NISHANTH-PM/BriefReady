# BriefReady

**BriefReady** turns messy, unstructured client messages into honest, editable project briefs where every confirmed claim is proven by an exact verbatim quote—and unstated fields stay locked to **To be confirmed**.

> **Core Principle:** *"LLMs propose, deterministic code decides."*  
> Nothing is ever assumed or marked `Confirmed` without deterministic verification or explicit user acceptance.

---

## Repository Structure

```text
BriefReady-master/
├── frontend/                   # Official React 19 + TypeScript + Vite web app
│   ├── src/
│   │   ├── api/briefApi.ts     # FastAPI client (55s timeout, same-origin /api, explicit ApiError)
│   │   ├── engine/             # Quote offset verifier & explicit offline preview fallback
│   │   ├── components/         # SourcePane, TrustBar, DraftBriefTab, ClientQuestionsTab, DeliverablesTab, ReplyMergerModal
│   │   └── utils/              # Safe localStorage draft persistence, cross-tab sync & WhatsApp/Email composer
│   └── vercel.json             # Production /api/* rewrite + SPA fallback when Root Directory = frontend
├── backend/                    # FastAPI verification pipeline
│   ├── app/
│   │   ├── main.py             # API routes (/api/health, /api/analyze, /api/merge-reply), CORS, IP rate limiter
│   │   ├── schemas.py          # Strict Pydantic v2 schemas (incl. UnansweredQuestion & ReplyConflict)
│   │   ├── sanitiser.py        # 8,000-char limit, control-char stripping, <client_request_data> wrapper
│   │   ├── llm_client.py       # OpenAI-compatible (Groq/NIM), Gemini, and offline MockLLMClient
│   │   ├── rules_extractor.py  # Deterministic regex/rules extractor & multi-question reply parser
│   │   ├── validators.py       # Verbatim quote/offset check, number/date & vague-term guardrails
│   │   ├── state_machine.py    # Bounded orchestrator (max 2 retries, loop-break hash, 40s budget)
│   │   ├── gap_finder.py       # Project-type taxonomy gap checker, scope/timeline contradictions, readiness/confidence
│   │   ├── renderer.py         # Brief fields, checklist, guidance, Must/Nice & contradiction questions
│   │   └── reply_merger.py     # 4-way reply classification & quote-verified update proposals
│   ├── scripts/run_evaluation.py # 7-metric request+reply harness (--offline deterministic vs. live LLM)
│   ├── tests/                  # Pytest suite + eval_dataset.json (18) + eval_holdout.json (16 requests, 20 reply checks)
│   ├── .env.example
│   └── requirements.txt
├── scripts/smoke_test.py       # Live endpoint smoke check
├── EVALUATION_RESULTS.md       # 7-metric offline deterministic harness results & live Groq command
├── DEMO.md                     # 60-second judge demo script & Q&A
└── vercel.json                 # Root Vercel config building frontend/dist + /api/* rewrite + SPA fallback
```

*(Note: `Round1/` remains in the repository as an archival prototype; `frontend/` is the official Round 3 application.)*

---

## Round 3 Final Improvements (And Where to See Each One)

1. **4-Way Client-Reply Analysis & Persistent Change History ([`ReplyMergerModal.tsx`](frontend/src/components/ReplyMergerModal.tsx), [`backend/app/reply_merger.py`](backend/app/reply_merger.py), [`backend/app/rules_extractor.py`](backend/app/rules_extractor.py)):**
   - Click **Merge reply** in the bottom bar (or **Merge client reply** in **Client Questions**).
   - Classifies every follow-up reply into four explicit buckets with summary counts:
     - **Confirmed Answers** (verified against the reply with verbatim `reply_quote` and `Verified` badge),
     - **Partial Answers — Still Unclear** (relative dates or hedged answers capped at `Partial (Unclear)`),
     - **Unanswered Questions** (remaining open `Must ask` / `Nice` questions not yet addressed),
     - **Conflicting Information** (compares `Existing Confirmed` value/quote vs. `New Reply Quote`, explains the clash, and labels explicit revisions vs. silent contradictions against confirmed items).
   - Blocks unverified/prompt-injection claims (`rejected_updates`), provides per-item **Accept** / **Reject** (plus **Accept all confirmed**), prevents duplicate log entries, and records every accepted update in persistent **Change History** across Draft Brief, Deliverables, Client Questions, and Readiness score.
2. **Scope/Timeline Contradictions & Auto-Generated `Client Questions` ([`backend/app/gap_finder.py`](backend/app/gap_finder.py), [`backend/app/renderer.py`](backend/app/renderer.py), [`DraftBriefTab.tsx`](frontend/src/components/DraftBriefTab.tsx), [`ClientQuestionsTab.tsx`](frontend/src/components/ClientQuestionsTab.tsx)):**
   - Click the **Contradictory Request** 1-click sample on the landing screen.
   - Detects `timeline_vs_scope` (even without `"simple"` wording, e.g., multi-page/multi-feature builds `"by Friday"`), `scope_complexity_mismatch`, `budget_vs_scope`, `platform_conflict`, and `date_conflict`—while avoiding false alarms on historical platforms (`"ran our last site on Wix"`), migrations, recurring fees, and phased budgets/dates.
   - Surfaces a **Contradictions Detected** panel with supporting quotes, highlights conflicting brief rows with a **Conflict** badge and inline **Why this conflicts** note, adds a `TrustBar` jump pill, and automatically generates targeted **`Must ask`** clarification questions (`Conflict` badge, `why: "Contradiction detected"`) at the top of **Client Questions**.
3. **7-Metric Request + Reply Evaluation Harness ([`EVALUATION_RESULTS.md`](EVALUATION_RESULTS.md), [`backend/scripts/run_evaluation.py`](backend/scripts/run_evaluation.py), [`backend/tests/eval_holdout.json`](backend/tests/eval_holdout.json)):**
   - Evaluates **16 unseen client requests** and **6 `reply_eval` scenarios (20 reply checks)** across 7 core metrics—`Quote Validity (%)`, `Requirement Extraction Accuracy (%)`, `Unsupported Claims / Request`, `Vague-Term Detection Accuracy (%)`, `Missing-Information Recall (%)`, `Reply-Matching Accuracy (%)`, and `Response Latency (median ms)`—plus `Contradiction Detection Accuracy (%)`.
   - Explicitly separates the **Offline Deterministic Harness (`MOCK_LLM=true`)** (`--offline`, verified at `100.0%` quote validity, `0.0` unsupported claims/request, `100.0%` reply-matching accuracy, and `100.0%` contradiction accuracy) from the **Live LLM Benchmark (`MOCK_LLM=false` with `LLM_API_KEY`)**; no live LLM numbers are published until run with a real API key.

---

## Vercel Public Deployment Settings

Deploy the official Vite frontend on Vercel with these exact copy-paste settings (full guide in [`DEPLOY.md`](DEPLOY.md)):

- **Root Directory:** `frontend`
- **Framework Preset:** `Vite`
- **Build Command:** `npm run build`
- **Output Directory:** `dist`
- **Backend Environment Variables:** `MOCK_LLM=false`, `LLM_PROVIDER=openai_compatible`, `LLM_API_KEY`, `LLM_BASE_URL`, `EXTRACTOR_MODEL`, `CHECKER_MODEL`, `ALLOWED_ORIGINS` (e.g. `https://briefreadydemo.vercel.app`)

In [`frontend/vercel.json`](frontend/vercel.json) (and root [`vercel.json`](vercel.json)), `/api/:path*` is rewritten to `https://briefready-api-one.vercel.app/api/:path*` **before** the `/(.*)` → `/index.html` SPA fallback. Placing `/api/:path*` first ensures API calls proxy to FastAPI instead of returning `index.html`, while `/(.*)` → `/index.html` prevents 404s on browser refreshes, new tabs, or incognito loads.

---

## Clone & Run Locally

### Prerequisites
- **Python 3.11+**
- **Node.js 18+** (with `npm`)

### 1. Start the Backend (`backend/`)

**Option A — Offline deterministic mode (no API key required):**
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1        # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
copy .env.example .env              # macOS/Linux: cp .env.example .env (defaults to MOCK_LLM=true)
uvicorn app.main:app --reload --port 8000
```

**Option B — Real LLM mode (Groq / NVIDIA NIM / Gemini):**
1. Edit `backend/.env`:
   ```env
   MOCK_LLM=false
   LLM_PROVIDER=openai_compatible
   LLM_API_KEY=<your-api-key>
   LLM_BASE_URL=https://api.groq.com/openai/v1
   EXTRACTOR_MODEL=openai/gpt-oss-20b
   CHECKER_MODEL=openai/gpt-oss-20b
   ALLOWED_ORIGINS=https://briefreadydemo.vercel.app,http://localhost:3000,http://localhost:5173,http://127.0.0.1:5500
   ```
2. Start Uvicorn:
   ```powershell
   cd backend
   .\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --port 8000
   ```

### 2. Start the Frontend (`frontend/`)

In a second terminal:
```powershell
cd frontend
npm install
npm run dev
```
Open `http://localhost:5173`. It automatically connects to `http://127.0.0.1:8000` in local development (or set `VITE_API_BASE_URL`).

---

## Running Tests, Build & Evaluation

### Backend Tests (`pytest`)
```powershell
cd backend
$env:MOCK_LLM="true"
.\.venv\Scripts\pytest.exe -v
```

### Frontend Tests, Typecheck & Build
```powershell
cd frontend
npm test
npx tsc -b
npm run build
```

### Endpoint Smoke Test (against running backend)
```powershell
python scripts/smoke_test.py --base-url http://127.0.0.1:8000
```

### 7-Metric Evaluation Harness (Offline Deterministic vs. Live LLM)
See [`EVALUATION_RESULTS.md`](EVALUATION_RESULTS.md). Because no `LLM_API_KEY` is checked into the repository, [`EVALUATION_RESULTS.md`](EVALUATION_RESULTS.md) publishes only **Offline Deterministic Harness (`MOCK_LLM=true`)** metrics and explicitly marks live LLM results as **not run live yet**:

```powershell
# Offline deterministic harness (MOCK_LLM=true, 16 requests / 20 reply checks)
cd backend; .\.venv\Scripts\python.exe scripts\run_evaluation.py --offline --dataset tests\eval_holdout.json

# Live single-call LLM baseline vs. BriefReady pipeline (requires MOCK_LLM=false and LLM_API_KEY in backend/.env)
cd backend; .\.venv\Scripts\python.exe scripts\run_evaluation.py --dataset tests\eval_holdout.json
```

---

## Known Limitations

- **Live LLM evaluation pending key:** The 7-metric harness, 16 unseen holdout requests, and 6 `reply_eval` scenarios (20 checks) are ready, but live single-call vs. pipeline metrics require configuring a live `LLM_API_KEY` in `backend/.env`.
- **Single-turn reply merger:** Follow-up reply merging verifies sentences against the latest reply without persisting multi-turn reply threads on a server (all drafts and **Change History** live in browser `localStorage` with cross-tab sync).
- **Offline/Mock mode vs. live LLM:** When `MOCK_LLM=true` or when upstream LLM calls fall back to `rules_extractor.py`, extraction uses deterministic patterns and handles common phrasing well, but cannot generalize to arbitrary creative phrasing like a live LLM.
- **In-memory IP rate limiter:** FastAPI's sliding-window IP rate limiter resets across separate serverless instances or restarts.
