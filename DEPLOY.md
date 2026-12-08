# BriefReady Deployment Guide

This guide covers running BriefReady locally with NVIDIA NIM, exposing it via temporary Cloudflare Quick Tunnels (`trycloudflare.com`), and deploying permanently with Docker / `Procfile`.

> [!WARNING]
> **Temporary Tunnel Note:** Cloudflare Quick Tunnels (`*.trycloudflare.com`) are ephemeral and intended for demos and live verification. Each restart generates a new random URL, and quick tunnels have no uptime SLA. For permanent production hosting, deploy `backend/Dockerfile` (or `Procfile`) to Render/Railway/Fly.io and `frontend/` to Cloudflare Pages or Vercel.

---

## Prerequisites

- **Python 3.11+** (`pip install -r backend/requirements.txt`)
- **Node.js 20+** (`cd frontend && npm install`)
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
ALLOWED_ORIGINS=http://localhost:5173,http://127.0.0.1:4173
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

## 3. Build Frontend & Expose via Second Cloudflare Tunnel

Set `VITE_API_BASE_URL` to the backend tunnel URL, build the production bundle, and start `vite preview`:

```powershell
cd frontend
$env:VITE_API_BASE_URL="https://<backend-tunnel>.trycloudflare.com"
npm run build
npx vite preview --host 127.0.0.1 --port 4173
```

In a fourth terminal, start the frontend quick tunnel:

```powershell
cloudflared tunnel --url http://127.0.0.1:4173
```

Note the generated URL (e.g., `https://<frontend-tunnel>.trycloudflare.com`).

---

## 4. Update `ALLOWED_ORIGINS` & Restart Backend

Add both tunnel origins to `ALLOWED_ORIGINS` in `backend/.env`:

```env
ALLOWED_ORIGINS=http://localhost:5173,http://127.0.0.1:4173,https://<backend-tunnel>.trycloudflare.com,https://<frontend-tunnel>.trycloudflare.com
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
- **Frontend:** Deploy `frontend/` (`npm run build`, output `frontend/dist`) to Cloudflare Pages or Vercel with `VITE_API_BASE_URL` set to your permanent backend URL.
