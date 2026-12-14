# BriefReady Round 3 Status & Checklist

**Branch:** `release/round3-polish` (branched from local `main` baseline `b80d3af`)  
**Canonical Frontend:** `frontend/` (React 19 + TypeScript + Vite)  
**Backend:** `backend/` (FastAPI + Pydantic v2 + deterministic verifier)

---

## Decisions Recorded
1. **Git Setup:** Initialized local Git repository in `BriefReady-master`, committed untouched baseline on `main` (`b80d3af`), and created branch `release/round3-polish`. (`git@github.com:NISHANTH-PM/BriefReady.git` unreachable from this machine without SSH key; no push/merge performed without user approval.)
2. **Official Frontend:** Standardized on `frontend/` (React + TypeScript + Vite). `Round1/` lacked `/api/analyze` integration and Contradiction Detection UI. Vercel config, `DEPLOY.md`, and `README.md` will be updated in Phase 5 (and `vercel.json` updated cleanly).
3. **LLM Mode:** Running Phases 1–4 with `MOCK_LLM=true` locally while making all live error/timeout/429/fallback paths real and honest; will provide exact 1-line live benchmark command if no live API key is configured in `backend/.env`.

---

## Phase Checklist
- [x] **Phase 0: Reality Check** — Audited all files, identified 6s timeout bug, silent fallback masking, `Round1/` vs `frontend/` split, and `test_benchmark.py` mock-vs-mock baseline.
- [x] **Environment Setup** — Installed Python 3.12.10, created `backend/.venv`, installed `backend/requirements.txt` & `frontend/` npm deps; baseline `pytest` passed 142 tests in `MOCK_LLM=true` mode.
- [x] **Phase 1: Make the Core Flow Real**
  - [x] Raised `frontend/src/api/briefApi.ts` timeouts to `55_000ms` (above backend's 40s `MAX_TIME_SECONDS`) and added same-origin `/api/*` support
  - [x] Removed silent fallback masking on `400`/`429`/`500`/network/timeout errors; added `ApiError` & `ExtractionError` with Retry + Cancel + optional explicit offline preview
  - [x] Labelled `backend-llm` vs `backend-rules-fallback` vs `backend-mock` vs `offline-fallback` honestly in `TrustBar.tsx` and `ReplyMergerModal.tsx`
  - [x] Added elapsed timer, cold-start hint, and Cancel button in `LoadingStepper.tsx`
  - [x] Handled missing `LLM_API_KEY` cleanly (`503` on POST, safe `200` on `/api/health`) and `mode`/`fallback_reason` in `/api/merge-reply`
- [x] **Phase 2: Verify the 3 Committed Improvements**
  - [x] Reply Merge: per-item Accept/Reject + visible Change List (`ReplyMergerModal.tsx`), relative dates, partial/hedged answers, negations & changed minds on Confirmed items (`reply_merger.py`, `rules_extractor.py`, `briefApi.ts`), `reply_quote` badges on Brief & Deliverables
  - [x] Contradiction Detection: fixed built-in Contradictory sample detection (`dashboards?`, `multi-vendor`, `AI recommendations`, `enterprise SSO`, `by Friday` in `gap_finder.py`), prevented false-alarm budget contradictions on recurring/monthly/historical/phased spend, rendered conflicting `c.quotes` badges in `DraftBriefTab.tsx`
  - [x] Evaluation: created `backend/tests/eval_holdout.json` (12 unseen requests with pre-written expected answers) & `backend/scripts/run_evaluation.py` (real single-call baseline vs pipeline on same model); documented honest `NOT RUN LIVE YET` status in `EVALUATION_RESULTS.md` (no fabricated comparison)
- [x] **Phase 3: Break It, Then Make It Obvious**
  - [x] Stress-tested empty, whitespace, control-char-only, 1-word, gibberish, >8,000 chars, emoji/XSS, Hinglish, and prompt-injection payloads across `/api/analyze`, `/api/merge-reply`, and `frontend` client validation
  - [x] Double-click locks (`inFlightRef` + disabled inputs/buttons during requests), safe `localStorage` recovery on malformed/stale drafts
  - [x] Audited desktop & 375px mobile responsiveness (`flex-wrap`, `break-words`, contradiction banner stays visible across filters, contradiction pill in `TrustBar`)
  - [x] Made sample chips true 1-click auto-analyzing samples + clear "why it beats a chatbot" 3-step landing guide
  - [x] Aligned `briefApi.ts` & `types/brief.ts` 100% with `schemas.py` & `main.py`
- [x] **Phase 4: Prove It**
  - [x] `pytest` in `backend/`: **165 passed** in `MOCK_LLM=true` mode (exit `0`)
  - [x] `npm test`, `npx tsc -b`, `npm run build` in `frontend/`: **9 passed**, TypeScript + Vite build clean (exit `0`)
  - [x] `python scripts/smoke_test.py --base-url http://127.0.0.1:8000`: all 3 checks (`health`, `analyze`, `merge-reply`) passed (exit `0`)
  - [x] Real-browser E2E walkthrough (`http://127.0.0.1:5173`): verified 1-click Contradictory sample, quote highlights, Contradictions banner, Client Questions copy, Reply Merge (Accept/Reject + Change List + Readiness bump), page refresh persistence, empty-input validation, and 375x812 mobile responsiveness; fixed minor UX polish (hide Retry button on client input validation, update confirmed `Definition of done` category from `Missing Decisions` to `Constraints`)
- [x] **Phase 5: Package**
  - [x] Updated `vercel.json`, `frontend/vercel.json`, `DEPLOY.md`, `README.md`, and `backend/.env.example` for `frontend/` as the official frontend
  - [x] Created `DEMO.md` (60-second judge demo script & honest Q&A) and `EVALUATION_RESULTS.md` (live eval guide & honest `NOT RUN LIVE YET` status)
  - [ ] Live deployment & live LLM evaluation (pending user approval to push/deploy and real `LLM_API_KEY` in `backend/.env`)

---

## Commands Run & Observed Results
| Timestamp | Command | Result | Notes |
| :--- | :--- | :--- | :--- |
| Phase 0 | `cd backend; pytest -v` | Exit `1` | `pytest` not installed (no Python runtime yet) |
| Phase 0 | `cd frontend; npm test; npx tsc -b; npm run build` | Exit `1` | `node_modules` missing; 0 `*.test.*` files |
| Setup | `cd frontend; npm install` | Exit `0` | Added 120 packages in 17s |
| Setup | `cd backend; $env:MOCK_LLM="true"; .\.venv\Scripts\pytest.exe -v -s` | Exit `0` | 142 passed in 2.12s |
| Phase 1 | `cd backend; .\.venv\Scripts\pytest.exe -q` | Exit `0` | 144 passed in 1.54s |
| Phase 1 | `cd frontend; npm test; npx tsc -b; npm run build` | Exit `0` | Vitest 7 passed; `tsc -b` + `vite build` exit 0 |
| Phase 2 | `cd backend; $env:MOCK_LLM="true"; .\.venv\Scripts\pytest.exe -q` | Exit `0` | 154 passed in 1.57s |
| Phase 2 | `cd backend; .\.venv\Scripts\python.exe scripts\run_evaluation.py` | Exit `1` | Safely refused without `LLM_API_KEY` |
| Phase 2 | `cd frontend; npm test; npx tsc -b; npm run build` | Exit `0` | Vitest 7 passed; `tsc -b` + `vite build` exit 0 |
| Phase 3 | `cd backend; $env:MOCK_LLM="true"; .\.venv\Scripts\pytest.exe -q` | Exit `0` | 165 passed in 4.21s |
| Phase 3 | `cd frontend; npm test; npx tsc -b; npm run build` | Exit `0` | Vitest 9 passed; `tsc -b` + `vite build` exit 0 |
| Phase 4 | `python scripts/smoke_test.py --base-url http://127.0.0.1:8000` | Exit `0` | `health`, `analyze`, `merge-reply` all PASS |
| Phase 4 | Browser E2E (`http://127.0.0.1:5173`) | PASS | Desktop + 375x812 mobile walkthrough verified with screenshot |
| Final | `cd backend; $env:MOCK_LLM="true"; .\.venv\Scripts\pytest.exe -q` | Exit `0` | 165 passed in 2.96s |
| Final | `cd frontend; npm test; npx tsc -b; npm run build` | Exit `0` | Vitest 9 passed; `tsc -b` + `vite build` exit 0 |
| Final | `python scripts/smoke_test.py --base-url http://127.0.0.1:8000` | Exit `0` | `health`, `analyze`, `merge-reply` all PASS |
