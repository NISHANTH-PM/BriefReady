# BriefReady

**Turn client conversations into clear, evidence-backed project briefs.**

[![Live demo](https://img.shields.io/badge/Live%20Demo-Open%20BriefReady-6f4b32)](https://briefready-react-preview.vercel.app/)
[![Frontend](https://img.shields.io/badge/Frontend-React%20%2B%20TypeScript-3178c6)](#technology-stack)
[![Backend](https://img.shields.io/badge/Backend-FastAPI-009688)](#technology-stack)

**Live demo:** https://briefready-react-preview.vercel.app/  
**Repository:** https://github.com/NISHANTH-PM/BriefReady

BriefReady helps teams turn vague or unstructured client requests into an editable project brief, identify contradictions and missing information, and handle follow-up replies without silently changing agreed requirements.

> **Core principle: LLMs propose; deterministic code verifies; people decide.**

The system preserves evidence from the client's original wording. A proposed requirement is not treated as confirmed merely because a model generated it, and reply-driven changes require an explicit human decision.

---

## The problem

Client requirements often arrive through informal messages and contain ambiguity, missing details, or conflicting expectations. Teams can overlook these gaps, make assumptions, and lose track of what changed after a client responds.

BriefReady provides a structured workflow for understanding the request, asking better questions, and keeping the resulting brief traceable to the source conversation.

## Key capabilities

### 1. Evidence-backed brief generation
- Extracts candidate requirements from unstructured client messages.
- Organises the information into an editable project brief.
- Preserves verbatim source quotes and evidence for extracted claims.
- Distinguishes confirmed, unclear, and missing information.
- Identifies missing project details and produces prioritised clarification questions.

### 2. Contradiction and gap review
- Detects potential conflicts in requirements, including scope, deadlines, budgets, and platforms.
- Displays the contradiction description and available supporting quotes.
- Shows linked requirements when the backend supplies resolvable links.
- Makes the absence of linked requirements explicit rather than inventing a relationship.
- Allows users to review and acknowledge contradictions.

### 3. Client communication
- Generates a client-facing summary from the brief.
- Supports WhatsApp, SMS, and email sharing.
- Allows users to select clarification questions and prepare a separate questions message.
- Supports different message tones.

### 4. Client reply intelligence
- Analyses a client's follow-up reply against the existing requirements and open questions.
- Returns proposed updates with evidence from the reply.
- Separates accepted, rejected, and pending decisions in change history.
- Does not silently apply proposed changes; the user decides what is accepted.

### 5. Draft persistence
- Saves analysed drafts and backend analysis data in browser local storage.
- Restores the brief, questions, checklist, contradiction review state, and reply-decision history when available.
- Keeps older drafts usable when newer persisted fields are absent or invalid.

---

## How it works

1. **Submit a client request.** The user provides the original message.
2. **Extract candidate requirements.** The backend uses an LLM provider or deterministic fallback to identify claims and evidence.
3. **Verify the evidence.** Deterministic checks validate source quotes, offsets, numbers, dates, and vague terms. Unsupported or unresolved claims are not promoted to confirmed facts.
4. **Review the brief.** The application presents requirements, missing information, clarification questions, and detected contradictions.
5. **Prepare client communication.** The user can share a client summary or a selected set of questions.
6. **Analyse the client's reply.** The backend proposes evidence-backed updates.
7. **Make the decision.** The user accepts or rejects each proposed change. Decisions are recorded in the change history.

## Technology stack

| Layer | Technologies |
| --- | --- |
| Frontend | React 19, TypeScript, Vite, Tailwind CSS 4 |
| Backend | Python, FastAPI, Pydantic |
| LLM integration | OpenAI-compatible provider clients; configured provider chain supports Groq and NVIDIA NIM |
| Deterministic processing | Rules-based extraction/fallback, quote and offset validation, gap analysis, contradiction checks |
| Frontend testing | Vitest |
| Backend testing | pytest |
| Deployment configuration | Vercel frontend configuration and FastAPI backend deployment |

The configured provider and model can vary by deployment environment. The application also supports deterministic fallback when provider calls fail. The health endpoint reports configuration; it does not prove that a provider is reachable.

## Architecture

```text
                    ┌────────────────────────────┐
                    │       React frontend       │
                    │ Brief editor · Questions   │
                    │ Contradictions · Reply log │
                    └─────────────┬──────────────┘
                                  │ /api/*
                                  ▼
                    ┌────────────────────────────┐
                    │       FastAPI backend      │
                    │                            │
                    │  Input sanitisation        │
                    │          │                 │
                    │  LLM proposal extraction   │
                    │          │                 │
                    │  Deterministic validation  │
                    │          │                 │
                    │  Gap / contradiction scan  │
                    │          │                 │
                    │  Brief and reply response  │
                    └─────────────┬──────────────┘
                                  │
                       Provider or rules fallback
```

The frontend calls the backend through the `/api` routes. The React Vercel configuration contains a rewrite to the configured backend origin. The backend owns extraction, verification, gap analysis, contradiction detection, and reply-update proposals. The frontend manages editing, review decisions, communication, and local draft persistence.

## Repository layout

```text
BriefReady/
├── frontend/       # Canonical React application
│   ├── src/
│   ├── package.json
│   └── vercel.json
├── backend/        # FastAPI application, data, tests, evaluation
│   ├── app/
│   ├── data/
│   ├── evaluation/
│   ├── tests/
│   ├── .env.example
│   └── requirements.txt
├── Round1/         # Separate legacy Round 1 static frontend
└── README.md
```

The React application in `frontend/` is the canonical Round 3 frontend. `Round1/` is retained as a separate earlier frontend and is not the current React workflow.

## Run locally

### Prerequisites
- Node.js and npm
- Python 3.10+ (use a version compatible with the dependencies in `backend/requirements.txt`)
- An API key for a supported provider if you want to run live LLM-backed analysis

### 1. Start the backend

From the repository root:

```bash
cd backend
python -m venv .venv
```

Activate the environment:

**Windows PowerShell**
```powershell
.\.venv\Scripts\Activate.ps1
```

**macOS / Linux**
```bash
source .venv/bin/activate
```

Install dependencies and create the local environment file:

```bash
pip install -r requirements.txt
cp .env.example .env
```

For a key-free local run, set mock mode in `backend/.env`:

```dotenv
MOCK_LLM=true
```

To use live provider calls, set `MOCK_LLM=false` and configure the provider variables described below. Do not commit `.env` or expose API keys.

Start the API:

```bash
uvicorn app.main:app --reload --port 8000
```

The API is available at `http://localhost:8000`; interactive documentation is at `http://localhost:8000/docs`.

### 2. Start the frontend

In a second terminal, from the repository root:

```bash
cd frontend
npm install
npm run dev
```

Vite prints the local development URL in the terminal. Configure the frontend API base using the environment variable supported by the frontend configuration when running outside the deployed same-origin setup. For local development, point it to the backend origin, for example `http://localhost:8000`, if the local proxy is not being used.

### 3. Build the frontend

```bash
cd frontend
npm run build
```

The production build is written to `frontend/dist/`.

## Environment variables

Backend provider configuration is read from `backend/.env`. The checked-in `backend/.env.example` is a template and its placeholder values are not credentials.

| Variable | Purpose |
| --- | --- |
| `MOCK_LLM` | Enables deterministic mock mode when set to `true`. |
| `LLM_PRIMARY_PROVIDER` | Selects the primary provider (`groq` or `nim`). |
| `LLM_SECONDARY_PROVIDER` | Selects the secondary provider (`nim`, `groq`, or `none`). |
| `GROQ_API_KEY` | Groq API credential. |
| `GROQ_BASE_URL` | Optional Groq-compatible API base URL. |
| `GROQ_EXTRACTOR_MODEL` | Groq extraction model. |
| `GROQ_CHECKER_MODEL` | Groq claim-checking model. |
| `NIM_API_KEY` | Optional NVIDIA NIM credential. |
| `NIM_BASE_URL` | Optional NVIDIA NIM-compatible API base URL. |
| `NIM_EXTRACTOR_MODEL` | NVIDIA NIM extraction model. |
| `NIM_CHECKER_MODEL` | NVIDIA NIM claim-checking model. |

The backend also supports legacy single-provider aliases documented in `backend/.env.example`. Provider precedence and defaults are defined in the backend configuration. Never place secrets in frontend environment variables that are exposed to the browser.

## API overview

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Reports service and provider configuration state. |
| `POST` | `/api/analyze` | Analyses a client request and returns the structured brief, evidence, questions, gaps, and related analysis data. |
| `POST` | `/api/merge-reply` | Analyses a client reply and returns proposed requirement updates with evidence. |

The backend's interactive API documentation is available at `/docs` when the service is running locally.

## Testing

### Frontend

```bash
cd frontend
npm test
npx tsc -b
npm run build
```

### Backend

```bash
cd backend
MOCK_LLM=true python -m pytest -q
```

On Windows PowerShell:

```powershell
cd backend
$env:MOCK_LLM = "true"
python -m pytest -q
```

### Evaluation and benchmark integrity

The repository includes a versioned evaluation suite. Run the deterministic, no-network benchmark from `backend/`:

```bash
python -m evaluation.run --mode mock --output-dir evaluation/results
```

A live evaluation can be requested with:

```bash
python -m evaluation.run --mode live --output-dir evaluation/results
```

Live mode makes provider calls and may incur API costs. Read the generated report's run-integrity status before interpreting its metrics.

**Evaluation honesty:** mock and controlled-test results are not measurements of real-world LLM accuracy, production latency, or production reliability. A live run that uses mixed or deterministic fallback is not a provider-only benchmark. Quote validity measures whether evidence is grounded in the supplied text; it does not, by itself, prove semantic entailment. Metrics with no valid observations should be reported as unavailable, not as zero or 100%. No live quantitative accuracy claim is made in this README.

## Screenshots

Screenshots are not included in this repository section yet. Add genuine screenshots of the current React application here when they are available; do not use mockups as evidence of the running product.

## Limitations and notes

- LLM output can be incomplete or incorrect; deterministic checks reduce unsupported claims but do not guarantee semantic correctness.
- Contradiction detection is rule-based and may miss subtle conflicts or flag cases that need human interpretation.
- Contradiction review state and accepted/rejected reply decisions are maintained by the frontend; they are not a server-side collaborative audit log.
- Draft persistence uses browser local storage. It is local to the browser and is not cloud synchronisation.
- Provider availability, rate limits, and fallback behaviour can affect the analysis mode and response time.
- The backend health endpoint reports configuration, not live provider reachability.
- The live demo is a hosted deployment and may change independently of this repository. Verify current accessibility and behaviour before relying on it for a presentation.

## Project links

- **Live demo:** https://briefready-react-preview.vercel.app/
- **Source code:** https://github.com/NISHANTH-PM/BriefReady

---

Built by **Team Sharanga**.
