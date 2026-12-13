# BriefReady Deployment Guide

This guide covers running BriefReady locally with NVIDIA NIM, exposing it via temporary Cloudflare Quick Tunnels (`trycloudflare.com`), and deploying permanently with Docker / `Procfile`.

> [!WARNING]
> **Temporary Tunnel Note:** Cloudflare Quick Tunnels (`*.trycloudflare.com`) are ephemeral and intended for demos and live verification. Each restart generates a new random URL, and quick tunnels have no uptime SLA. For permanent production hosting, deploy `backend/Dockerfile` (or `Procfile`) to Render/Railway/Fly.io and serve the static `Round1/` frontend from any static host (Cloudflare Pages, Vercel, or a reverse proxy in front of the backend).

---

## Prerequisites

- **Python 3.11+** (`pip install -r backend/requirements.txt`)
- **`cloudflared`** (`winget install --id Cloudflare.cloudflared -e`)
- An **NVIDIA NIM** API key (`LLM_API_KEY`)

---

## 1. Configure Backend (`backend/.env`)

Copy `backend/.env.example` to `backend/.env` and set your NVIDIA NIM credentials (never commit `.env`):

```env
MOCK_LLM=false
LLM_PROVIDER=openai_compatible
LLM_API_KEY=<your-nvidia-nim-api-key>
LLM_BASE_URL=https://integrate.api.nvidia.com/v1
EXTRACTOR_MODEL=nvidia/nemotron-3.5-lightning-30b-a3b
CHECKER_MODEL=nvidia/nemotron-3.5-bolt-e4b
MAX_RETRY_ROUNDS=2
MAX_TOKENS_PER_REQUEST=12000
MAX_TIME_SECONDS=40
ALLOWED_ORIGINS=http://localhost:4173,http://127.0.0.1:4173
```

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

## 3. Serve Static Frontend & Expose via Second Cloudflare Tunnel

The official frontend is the static build in `Round1/` (no bundling or build step). Serve it on port `4173`:

```powershell
python -m http.server 4173 --directory Round1
```

When the page is opened from `localhost`/`127.0.0.1`, it calls the backend at `http://127.0.0.1:8000` directly. For a tunneled or production deployment, route same-origin `/api/*` requests to the backend (reverse proxy) so the static frontend can reach the API.

In a fourth terminal, start the frontend quick tunnel:

```powershell
cloudflared tunnel --url http://127.0.0.1:4173
```

Note the generated URL (e.g., `https://<frontend-tunnel>.trycloudflare.com`).

---

## 4. Update `ALLOWED_ORIGINS` & Restart Backend

Add both tunnel origins to `ALLOWED_ORIGINS` in `backend/.env`:

```env
ALLOWED_ORIGINS=http://localhost:4173,http://127.0.0.1:4173,https://<backend-tunnel>.trycloudflare.com,https://<frontend-tunnel>.trycloudflare.com
```

Restart `uvicorn` on port `8000` so the updated `ALLOWED_ORIGINS` list takes effect.

---

## 5. Verify Live Endpoints

Check backend health:

```powershell
curl.exe -s https://<backend-tunnel>.trycloudflare.com/api/health
```

Expected response includes `"status":"ok"`, `"mock_llm":false`, `"provider":"openai_compatible"`, and `"llm_configured":true`.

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
- **Frontend:** Deploy the static `Round1/` directory (HTML/JS, no build step) to Cloudflare Pages, Vercel, or a reverse proxy in front of the backend. Ensure same-origin `/api/*` requests are routed to the backend so the frontend reaches your permanent API URL.

---

## 7. Vercel Static Frontend + API Rewrite

The frontend is a static build in `Round1/` with no bundler. It calls the API
same-origin (`/api/*`) in production and `http://127.0.0.1:8000` only when
served from `localhost`/`127.0.0.1` on a non-`8000` port. No backend URL or
secret is baked into the HTML.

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

The project (`brief_ready_demo`, scope `nishanth-pm`) is configured with
**Root Directory = `Round1`** and **Production Branch = `master`**. Vercel reads
exactly one config from the Root Directory, so `Round1/vercel.json` is the active
file; the identical repo-root `vercel.json` is kept as a fallback. Because the
production branch is `master`, pushes to feature branches only build protected
Previews — update `https://briefreadydemo.vercel.app` via `vercel deploy --prod`
or by merging to `master`.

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

### Deploying to production

The project is `brief_ready_demo` under the `nishanth-pm` scope, with Root
Directory `Round1` and Production Branch `master`.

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

Verify:
```powershell
curl.exe -s https://briefreadydemo.vercel.app/api/health
```
It must return the FastAPI JSON with `"status":"ok"` and a `provider` field.
No `ALLOWED_ORIGINS` change is needed — the backend CORS regex already allows
`https://*.vercel.app`.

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
