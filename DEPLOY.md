# BriefReady Deployment Guide

This guide covers running BriefReady locally, deploying the public frontend on **Vercel**, and running the FastAPI backend permanently with Docker or `Procfile`.

> [!NOTE]
> `frontend/` (React 19 + TypeScript + Vite) is the official Round 3 production frontend. `Round1/` is retained only as an archival prototype.

---

## Prerequisites

- **Python 3.11+** (`pip install -r backend/requirements.txt`)
- **Node.js 18+** (`npm install` inside `frontend/`)
- An LLM API key (`LLM_API_KEY`) for live AI mode (or `MOCK_LLM=true` for offline deterministic mode)

---

## 1. Backend Environment Variables (`backend/.env` or Hosting Dashboard)

Copy `backend/.env.example` to `backend/.env` for local runs (never commit `.env`), or configure these exact variables on your backend host (e.g., Render, Railway, Fly.io, or Vercel Serverless):

```env
MOCK_LLM=false
LLM_PROVIDER=openai_compatible
LLM_API_KEY=<your-groq-or-nim-api-key>
LLM_BASE_URL=https://api.groq.com/openai/v1
EXTRACTOR_MODEL=openai/gpt-oss-20b
CHECKER_MODEL=openai/gpt-oss-20b
ALLOWED_ORIGINS=https://briefreadydemo.vercel.app,http://localhost:3000,http://localhost:5173,http://127.0.0.1:5500
MAX_RETRY_ROUNDS=2
MAX_TOKENS_PER_REQUEST=12000
MAX_TIME_SECONDS=40
```

> [!TIP]
> `backend/app/main.py` also enables `allow_origin_regex` for `https://*.vercel.app` preview URLs, `https://*.trycloudflare.com`, `https://*.pages.dev`, and `localhost` / `127.0.0.1`, while `ALLOWED_ORIGINS` explicitly whitelists `https://briefreadydemo.vercel.app` and your custom origins. Set `MOCK_LLM=true` only when running without an API key (the UI will display `Backend Mock Mode (Not Live AI)`).

---

## 2. Start Backend & Frontend Locally

Backend (`http://127.0.0.1:8000`):
```powershell
cd backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Frontend (`http://127.0.0.1:5173`):
```powershell
cd frontend
npm install
npm run dev
```

---

## 3. Vercel Public Frontend Deployment (Copy-Paste Settings)

### Recommended Vercel Project Settings

Use these exact settings in **Vercel → Project Settings → Build and Deployment**:

| Setting | Value |
| :--- | :--- |
| **Root Directory** | `frontend` |
| **Framework Preset** | `Vite` |
| **Build Command** | `npm run build` |
| **Output Directory** | `dist` |
| **Install Command** | `npm install` *(Vercel default)* |

- **Frontend Environment Variables:** Leave `VITE_API_BASE_URL` **unset** in Vercel so `getApiBaseUrl()` (`frontend/src/api/briefApi.ts`) resolves to `""` (same-origin `/api/*`) in production and `http://127.0.0.1:8000` on `localhost`/`127.0.0.1`. (Only set `VITE_API_BASE_URL` if deploying to a static host without `/api/*` rewrites.)
- **Alternative (Root Directory = repository root):** If you leave Vercel's Root Directory at `.`, root [`vercel.json`](vercel.json) automatically runs `cd frontend && npm install`, `cd frontend && npm run build`, outputs `frontend/dist`, and applies the exact same rewrites.

### How `/api/:path*` Rewrites + SPA Fallback Prevent 404s

Both [`frontend/vercel.json`](frontend/vercel.json) (when Root Directory = `frontend`) and root [`vercel.json`](vercel.json) declare rewrites in this strict order:

```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "rewrites": [
    {
      "source": "/api/:path*",
      "destination": "https://briefready-api-one.vercel.app/api/:path*"
    },
    {
      "source": "/(.*)",
      "destination": "/index.html"
    }
  ]
}
```

1. **`/api/:path*` is evaluated first:** Requests to `/api/health`, `/api/analyze`, and `/api/merge-reply` match rule #1 and proxy directly to the FastAPI backend (`https://briefready-api-one.vercel.app/api/:path*`) instead of being intercepted by the SPA fallback.
2. **`/(.*)` → `/index.html` is evaluated second:** Any non-API browser navigation—including **page refreshes**, **opening URLs in a new tab**, or **opening the app in an incognito window**—falls through to `/index.html`, preventing Vercel `404: NOT_FOUND` errors.
3. **Cross-tab & Incognito Draft Safety:** `frontend/src/utils/storage.ts` wraps `localStorage` access defensively (so restricted/incognito storage never crashes the app) and synchronizes draft and Change History state across open tabs via `storage` events (`subscribeToDraftChanges`) with echo-loop protection.

Verify live endpoints after deployment:
```powershell
curl.exe -s https://briefreadydemo.vercel.app/api/health
python scripts/smoke_test.py --base-url https://briefreadydemo.vercel.app
```

---

## 4. Permanent Backend Deployment (Docker / Procfile)

Configure the backend environment variables from Section 1 (`MOCK_LLM=false`, `LLM_PROVIDER=openai_compatible`, `LLM_API_KEY`, `LLM_BASE_URL`, `EXTRACTOR_MODEL`, `CHECKER_MODEL`, `ALLOWED_ORIGINS`) on your backend runtime:

- **Backend Docker (`backend/Dockerfile`):**
  ```bash
  docker build -t briefready-backend ./backend
  docker run -p 8000:8000 --env-file backend/.env briefready-backend
  ```
- **PaaS (`Procfile` at repo root):**
  ```text
  web: cd backend && uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}
  ```

---

## 5. Deployment Smoke Test

`scripts/smoke_test.py` checks `GET /api/health`, `POST /api/analyze`, and `POST /api/merge-reply`:

```powershell
# Local backend
python scripts/smoke_test.py --base-url http://127.0.0.1:8000

# Deployed frontend (through Vercel /api rewrite)
python scripts/smoke_test.py --base-url https://briefreadydemo.vercel.app
```
