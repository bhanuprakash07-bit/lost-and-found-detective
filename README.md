# The Lost & Found Detective

An AI-powered Lost & Found platform built for the **"Challenge: The Lost & Found Detective"** problem statement. It unifies lost and found reports across campuses, public spaces, and events, using multimodal matching and a 4-agent workflow to identify matches, verify ownership, notify users, and coordinate item recovery.

## Multi-Agent Architecture

1. **Vision & Intake Agent (`src/agents/visionAgent.js`)**
   - Extracts dominant colors, brands, materials, perceptual byte histograms, and OCR/label cues from uploaded images and descriptions.
   - Works out-of-the-box offline with local image intelligence and upgrades automatically to **Gemini Multimodal Vision** when `GEMINI_API_KEY` is configured.
2. **Detective Matching Agent (`src/agents/matchingAgent.js`)**
   - Autonomously correlates opposite-type (`lost` vs `found`) reports using weighted 4-signal fusion:
     - **Description & Category Semantics (36%)**
     - **Image Intelligence Similarity (28%)**
     - **Spatial Campus Proximity (20%)**
     - **Temporal Plausibility (16%)**
3. **Ownership Verification Agent (`src/agents/verificationAgent.js`)**
   - Generates targeted ownership questions using hidden finder details (never leaked publicly) and category-specific forensics.
   - Evaluates claimant responses and prevents fraudulent claims.
4. **Recovery Coordinator Agent (`src/agents/recoveryAgent.js`)**
   - Dispatches notifications (`in_app`, `email_sim`, `sms_sim`), issues a 6-digit Pickup Handoff Code, assigns the nearest campus security desk, and tracks recovery completion.

## Quick Start

Requires **Node.js >= 22.5** (uses built-in `node:sqlite` and `node:test`, zero external npm dependencies).

```bash
# Start the web dashboard & API (auto-seeds realistic campus demo items)
node server.js
```

Open `http://localhost:3456` in your browser.

### Optional: Enable Live Gemini Multimodal AI

Set `GEMINI_API_KEY` in your environment (never commit secrets to Git):

```powershell
$env:GEMINI_API_KEY="your-api-key"
node server.js
```

### Run Tests

```bash
node --test test/detective.test.js
```

## Deploy to Google Cloud Run

The repository includes a production `Dockerfile` (`node:24-slim`, non-root `node` user, port `8080`, SQLite in `/tmp/detective.db`):

```bash
gcloud run deploy lost-and-found-detective \
  --source . \
  --region asia-south1 \
  --allow-unauthenticated \
  --set-env-vars "GEMINI_API_KEY=your-gemini-api-key"
```

*(Omit `--set-env-vars` if deploying in offline Local Detective AI mode, or configure `GEMINI_API_KEY` in Cloud Run service variables.)*

## GitHub Submission Checklist

- Keep repository **public** with **1 branch only** (`main`) and **under 10 MB** (`.gitignore` excludes `data/`, `*.db`, `.env`, and `node_modules/`).
- Submit the clone URL ending in **`.git`** (e.g. `https://github.com/<username>/lost-and-found-detective.git`).
