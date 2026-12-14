# BriefReady Deployment Guide

This guide covers the canonical React Round 3 frontend, its API rewrite, and the
Groq-primary/NVIDIA-NIM-secondary backend. It documents repository configuration, not
proof that a current remote deployment is healthy.

## Canonical and legacy frontends

- **Canonical Round 3 frontend:** `frontend/` (React/Vite). Its `vercel.json` sends
  same-origin `/api/*` requests to `https://briefready-api-one.vercel.app`.
- **Legacy frontend:** `Round1/` (static HTML/JS). The repository deployment notes
  identify the existing Vercel project `brief_ready_demo` as rooted at `Round1`.
- The React Vercel project name, production alias, and deployment status are not
  recorded in this repository. No Vercel settings or deployments are changed here.
  Configure a separate project rooted at `frontend/` for the canonical submission and
  verify the deployed React page and API rewrite before presenting it as live.

> [!WARNING]
> **Temporary Tunnel Note:** Cloudflare Quick Tunnels (`*.trycloudflare.com`) are
> ephemeral and have no uptime SLA. For permanent hosting, deploy `backend/Dockerfile`
> (or `Procfile`) and the canonical React frontend as described below. Keep `Round1/`
> separate as the legacy static frontend.

---

## Prerequisites

- **Python 3.11+** (`pip install -r backend/requirements.txt`)
- **`cloudflared`** (`winget install --id Cloudflare.cloudflared -e`)
- A **Groq API key** for live mode; an NVIDIA NIM key is optional for secondary failover.

---

## 1. Configure Backend (`backend/.env`)

Copy `backend/.env.example` to `backend/.env` and set credentials locally (never commit
`.env`). The example contains placeholders, not usable keys.

```env
MOCK_LLM=false
LLM_PRIMARY_PROVIDER=groq
LLM_SECONDARY_PROVIDER=nim
GROQ_API_KEY=<your-groq-api-key>
NIM_API_KEY=<your-nvidia-nim-api-key>
MAX_RETRY_ROUNDS=2
MAX_TOKENS_PER_REQUEST=12000
MAX_TIME_SECONDS=40
ALLOWED_ORIGINS=http://localhost:5173,http://127.0.0.1:5173
```

For an offline demo, set `MOCK_LLM=true`; no provider credentials are needed and no
live-provider behavior is exercised. For live mode, Groq is primary and NIM is the
optional secondary. If the primary key is missing, startup/request validation fails;
if both configured providers fail, the pipeline uses deterministic rules. The
`/api/health` endpoint reports configuration only, not provider reachability.

---

## 2. Start Backend & Expose via Cloudflare Tunnel

Start the FastAPI backend on port `8000`:

```powershell
cd backend
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

In a second terminal, start the backend quick tunnel:

```powershell
cloudflared tunnel --url http://127.0.0.1:8000
```

Note the generated URL (e.g., `https://<backend-tunnel>.trycloudflare.com`).

---

## 3. Run the React frontend

From a second terminal, start the React/Vite frontend:

```powershell
cd frontend
npm ci
npm run dev -- --host 127.0.0.1
```

On localhost, the React app targets `http://127.0.0.1:8000`. In production, leave
`VITE_API_BASE_URL` unset so same-origin `/api/*` uses `frontend/vercel.json`. Do not
put provider credentials in frontend environment variables.

To build and serve a local production preview:

```powershell
cd frontend
npm run build
npm run preview -- --host 127.0.0.1
```

`Round1/` can still be served separately as the legacy static frontend; it is not the
canonical React application.

---

## 4. CORS for local development or a temporary tunnel

The Vite development server calls the API on a different localhost port; allow its
specific origin (the default backend configuration already includes localhost:5173).
The same-origin Vercel rewrite does not require CORS. If hosting the frontend elsewhere,
add only that specific origin to `ALLOWED_ORIGINS` in `backend/.env` and restart the
backend. Do not use wildcard credentialed origins for a public deployment.

```env
ALLOWED_ORIGINS=http://localhost:5173,https://<your-specific-frontend-origin>
```

---

## 5. Verify Live Endpoints

Check backend health:

```powershell
curl.exe -s https://<backend-tunnel>.trycloudflare.com/api/health
```

Expected response includes `"status":"ok"`, `"mock_llm":false`, a primary provider
such as `"groq"`, `"llm_configured":true`, and `"reachability":"unknown"`.

Test `/api/analyze`:

```powershell
curl.exe -s -X POST https://<backend-tunnel>.trycloudflare.com/api/analyze `
  -H "Content-Type: application/json" `
  -d '{"text":"We need a 5-page Shopify site by October 18, budget $4,500."}'
```

---

## 6. Permanent Deployment (Docker / Procfile)

- **Backend Docker (`backend/Dockerfile`):**
  ```bash
  docker build -t briefready-backend ./backend
  docker run -p 8000:8000 --env-file backend/.env briefready-backend
  ```
- **PaaS (`Procfile` at repo root):**
  ```text
  web: cd backend && uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}
  ```
- **Canonical frontend:** Deploy `frontend/` as a separate Vercel project rooted at
  `frontend/`, with build command `npm run build` and output directory `dist`.
  `frontend/vercel.json` configures the same-origin API rewrite. This is a recommended
  configuration, not a claim that the project has already been created or deployed.
- **Legacy frontend:** `Round1/` remains deployable independently and is not removed.

---

## 7. Existing Round1 Vercel project and React submission deployment

The deployment notes and matching `Round1/vercel.json` identify the existing
`brief_ready_demo` project as rooted at `Round1`; its API rewrite targets
`briefready-api-one.vercel.app`. This describes repository records, not an independently
verified current Vercel setting.

The canonical React app is in `frontend/`, and its `frontend/vercel.json` contains the
same API rewrite. There is no project-link metadata for a React Vercel project in this
repository, so its project name, domain, and deployment state cannot be established
from checked-in files. Keep the existing Round1 project and create/verify a separate
React project rooted at `frontend/` before demonstrating the canonical app.

A same-origin rewrite proxies `/api/*` from the Vercel origin to the FastAPI
backend:

```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "rewrites": [
    {
      "source": "/api/:path*",
      "destination": "https://briefready-api-one.vercel.app/api/:path*"
    }
  ]
}
```

The checked-in notes say the existing project is `brief_ready_demo` under the
`nishanth-pm` scope, with **Root Directory = `Round1`** and **Production Branch =
`master`**. Confirm these remote settings in Vercel before relying on them.

> [!IMPORTANT]
> The destination is `https://briefready-api-one.vercel.app`, the stable
> production alias of the `briefready-api` project. Its `/api/health` returns
> the exact `HealthResponse` fields (`mock_llm`, `provider`,
> `extractor_model`, ...), so it is the correct backend for **this** repo.
>
> Several similarly named hosts are **not** this backend — do not use them:
> `https://briefready.vercel.app` (a Gemini service),
> `https://briefready-api.vercel.app` (returns only `{"status":"ok"}`), and
> `https://briefready-kdrjqp5sh-nishanth-pm.vercel.app` (an ephemeral,
> protected deployment URL).

### Existing Round1 production project (legacy)

Do not use these instructions to publish the canonical React frontend.

- **Dashboard:** Deployments → open the build → **Promote to Production**.
- **CLI:** because Root Directory is `Round1`, a CLI deploy must upload a tree
  that contains a `Round1/` folder (a plain `vercel deploy` from inside
  `Round1/` fails with *"The specified Root Directory \"Round1\" does not
  exist"*). Deploy from a staging folder or the repo root after `vercel link`:
  ```powershell
  npx vercel@latest link --yes --project brief_ready_demo --scope nishanth-pm
  npx vercel@latest deploy --prod --yes --scope nishanth-pm
  ```
  `Round1/.vercelignore` keeps submission PDFs and `.env*` out of the upload so
  a CLI deploy does not publish local secrets or documents.

Legacy Round1 rewrite smoke check:
```powershell
curl.exe -s https://briefreadydemo.vercel.app/api/health
```
This verifies the legacy origin and rewrite only. It does not prove that the React
frontend is deployed or that live provider calls succeed.

### Canonical React project (recommended)

Create or select a separate Vercel project with Root Directory `frontend`, build command
`npm run build`, and output directory `dist`. Keep `VITE_API_BASE_URL` unset to use the
rewrite in `frontend/vercel.json`. Verify the exact deployed React origin and
`/api/health` before a demo; no Vercel setting is changed by this guide.

---

## 8. Deployment Smoke Test

`scripts/smoke_test.py` verifies the three live endpoints through the frontend
origin (exercising the rewrite) or directly against a backend origin.

```powershell
# Full check through the deployed frontend (tests health, analyze, merge-reply)
python scripts/smoke_test.py --base-url https://briefreadydemo.vercel.app

# Backend only, skipping the paid /api/analyze LLM call
python scripts/smoke_test.py --base-url https://briefready-api-one.vercel.app --skip-analyze --require-llm

# Local mock-mode backend
python scripts/smoke_test.py --base-url http://127.0.0.1:8000
```

What it checks:

- `GET /api/health` → `200`, JSON, `status == "ok"`; with `--require-llm`, fails
  if `llm_configured` is false.
- `POST /api/analyze` → `200`, non-empty `items`, a `questions` list, and `meta.mode`.
- `POST /api/merge-reply` → `200`, non-empty `sentences`, at least one
  `proposed_updates` entry, and a `rejected_updates` list.

Exit code is `0` only if every requested check passes. `--skip-analyze` avoids
consuming live LLM tokens during quick connectivity checks.

> [!NOTE]
> `/api/analyze` may return `mode: "rules_fallback"` if the backend's LLM is
> slow or unavailable. That still counts as a pass — it proves connectivity and
> the deterministic fallback path. Use `--require-llm` if you specifically need
> the live model.
