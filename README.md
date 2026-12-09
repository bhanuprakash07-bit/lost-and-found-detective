# The Lost & Found Detective

An AI-powered Lost & Found platform built for **"Challenge: The Lost & Found Detective"**. It unifies lost and found reports across campuses, public spaces, and events, using multimodal matching, semantic embeddings, and a 4-agent workflow to identify matches, verify ownership, notify users, and coordinate item recovery.

## Google Services & Multi-Agent Architecture

- **Google Gemini Multimodal Vision (`gemini-2.5-flash`)** & **Gemini Embeddings (`gemini-embedding-001`)**: Extracts visual attributes, compares candidate lost/found pairs side-by-side, computes semantic embedding vectors, generates dynamic anti-fraud ownership questions, and evaluates answers with prompt-injection boundaries.
- **Google Cloud Run**: Production `Dockerfile` (`node:24-slim`, non-root `node` user, port `8080`, graceful `SIGTERM` shutdown, `/api/health` readiness check).
- **Google Cloud Firestore (Optional Cloud Persistence)**: Automatically syncs items and matches to Firestore via Cloud Run metadata credentials when `ENABLE_FIRESTORE=true` and `FIRESTORE_PROJECT_ID` are set, with SQLite (`node:sqlite`) as zero-config local storage.
- **Google Maps Desk Directions**: Every campus security handoff desk links directly to Google Maps coordinates.

### 4-Agent Pipeline

1. **Vision & Intake Agent (`src/agents/visionAgent.js`)** — Extracts colors, brands, materials, OCR hints, and Gemini embeddings while isolating finder `privateDetails`.
2. **Detective Matching Agent (`src/agents/matchingAgent.js`)** — Correlates opposite-type reports using weighted 4-signal fusion (Description/Embeddings 36%, Image AI 28%, Spatial Distance 20%, Timeline 16%) plus Gemini pairwise verification.
3. **Verification Agent (`src/agents/verificationAgent.js`)** — Generates non-leaking ownership questions and grades answers against hidden finder notes.
4. **Recovery Coordinator Agent (`src/agents/recoveryAgent.js`)** — Dispatches alerts, issues a private 6-digit Pickup Code with brute-force lockout protection, assigns the nearest campus security desk, and closes recovery.

## Quick Start

Requires **Node.js >= 22.5** (uses built-in `node:sqlite`, `node:test`, `fetch`, and `node:crypto` — zero external npm dependencies).

```bash
node server.js
```

Open `http://localhost:3456`.

### Enable Live Gemini AI

```powershell
$env:GEMINI_API_KEY="your-api-key"
node server.js
```

### Run Tests & Coverage

```bash
npm test
npm run test:coverage
```

## Deploy to Google Cloud Run

```bash
gcloud run deploy lost-and-found-detective \
  --source . \
  --region asia-south1 \
  --allow-unauthenticated \
  --set-env-vars "GEMINI_API_KEY=your-gemini-api-key"
```

*(Optionally add `,ENABLE_FIRESTORE=true,FIRESTORE_PROJECT_ID=your-gcp-project-id` if Firestore API is enabled on your project.)*

## GitHub Submission Checklist

- Keep repository **public** with **1 branch only** (`main`) and **under 10 MB**.
- Submit the clone URL ending in **`.git`** (`https://github.com/<username>/lost-and-found-detective.git`).
