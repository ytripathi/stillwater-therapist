# Stillwater — Private Local & In-Browser Therapist Companion

**Stillwater** is a privacy-first, AES-256-GCM encrypted personal therapy and emotional support companion web application. It is designed to offer a calm, trauma-informed, non-judgmental space for daily reflection, emotional processing, somatic check-ins, and nervous-system grounding—**without ever sending a user’s conversations to a third-party cloud API or database**.

> **Live Public Web App (100% In-Browser WebGPU + IndexedDB):**  
> https://ytripathi.github.io/stillwater-therapist/

---

## Table of Contents

1. [What Stillwater Is](#what-stillwater-is)
2. [Dual-Mode Architecture](#dual-mode-architecture)
3. [Technology Stack](#technology-stack)
4. [Repository Structure](#repository-structure)
5. [Privacy, Encryption & Security Model](#privacy-encryption--security-model)
6. [Local Development & Setup Guide](#local-development--setup-guide)
7. [Testing & Verification](#testing--verification)
8. [Deployment (GitHub Pages & Vercel)](#deployment-github-pages--vercel)
9. [Customization Guide](#customization-guide)
10. [Safety & Clinical Boundaries](#safety--clinical-boundaries)

---

## What Stillwater Is

Stillwater combines evidence-based therapeutic communication principles with a calm, distraction-free interface:

- **Therapeutic Frameworks**: Prompt architecture integrates Attachment Theory (Bowlby, Ainsworth), Somatic Experiencing & Trauma-Informed Care (van der Kolk), Acceptance and Commitment Therapy (ACT), Emotion-Focused Therapy (EFT), Schema Therapy, and Shame Resilience (Brené Brown) in warm, accessible human language.
- **Listen First, Fix Later**: Paces empathetically, validates feelings before offering perspectives, and ends reflections with a single gentle open-ended question.
- **Somatic & Nervous System Awareness**: Users can quietly tag physical sensations (*tight throat*, *heavy chest*, *exhaustion*, *nausea*, *skin flare-up*, etc.) onto messages or log them in an encrypted Somatic Timeline.
- **Continuity Memory**: Remembers recurring patterns, somatic cues, personal context, and milestones across sessions—editable by the user, with one-click on-device session distillation (**Save to Memory**).
- **Grounding & Breath Sanctuary**: Built-in animated breathing pacer (*Physiological Sigh*, *Box Breathing 4·4·4·4*, *4-7-8 Settling Breath*), *5-4-3-2-1* sensory grounding checklist, and somatic release guides.
- **Interactive Comforting Companion ("Milo")**: A gentle, softly breathing illustrated cat in the workspace corner that users can pet for calming somatic reminders, reacts attentively while Stillwater responds, and can be tucked away anytime.
- **Deterministic Crisis Safety Protocol**: Immediate local pattern detection surfaces free, confidential 24/7 crisis helplines (**Tele-MANAS: 14416 / 1800-891-4416**, **Vandrevala Foundation: +91 9999 666 555**, **findahelpline.com**) and switches the AI into crisis-support mode—even if the AI engine is offline.

---

## Dual-Mode Architecture

Stillwater ships a single frontend (`public/`) with an automatic runtime adapter (`public/backend.js`) that seamlessly supports **two 100%-private modes**:

```text
                        ┌───────────────────────────────────────┐
                        │       Frontend SPA (public/)          │
                        │  index.html · styles.css · app.js     │
                        └───────────────────┬───────────────────┘
                                            │
                                   public/backend.js
                                  (auto-detects host)
                                            │
              ┌─────────────────────────────┴─────────────────────────────┐
              ▼                                                           ▼
┌─────────────────────────────────────────┐   ┌─────────────────────────────────────────┐
│    MODE 1: Public Static Web Mode       │   │    MODE 2: Local Desktop Mode           │
│    (GitHub Pages / Vercel / ?mode=browser)  │    (macOS / Linux / Windows + Ollama)   │
├─────────────────────────────────────────┤   ├─────────────────────────────────────────┤
│ • Vault : Browser IndexedDB             │   │ • Vault : SQLite (data/sanctuary.db)    │
│ • Crypto: Web Crypto API                │   │ • Crypto: Node.js node:crypto           │
│           PBKDF2-SHA256 (600,000 iters) │   │           scrypt (N=32768, r=8, p=1)    │
│           + AES-256-GCM Envelope Keys   │   │           + AES-256-GCM Envelope Keys   │
│ • AI    : @mlc-ai/web-llm (WebGPU)      │   │ • AI    : Local Ollama API              │
│           Runs on visitor's own GPU     │   │           http://127.0.0.1:11434        │
│ • Server: None (pure static files)      │   │ • Server: Node.js node:http (127.0.0.1) │
└─────────────────────────────────────────┘   └─────────────────────────────────────────┘
```

- When hosted on **GitHub Pages, Vercel, or Cloudflare Pages** (or visited locally with `?mode=browser`), Stillwater runs **100% inside the visitor’s browser**. Every visitor’s data is isolated and encrypted in their own browser’s `IndexedDB`, and AI inference runs directly on their own GPU via WebGPU.
- When run locally via `npm start` or `Start Stillwater.command`, Stillwater detects the local Node.js backend at `http://127.0.0.1:3471/api/status`, stores data in an encrypted local SQLite file (`data/sanctuary.db`), and streams tokens from your local **Ollama** installation with zero external network calls.

---

## Technology Stack

| Layer | Local Desktop Mode | Public In-Browser Mode |
|---|---|---|
| **Runtime** | Node.js `>= 22.5.0` (uses built-in `node:sqlite`, `node:crypto`, `node:http` — **zero npm dependencies**) | Modern Browser with Web Crypto API, IndexedDB & WebGPU (Chrome, Edge, Safari macOS 15+) |
| **Frontend** | Vanilla HTML5, CSS3 Custom Properties, Native ES Modules (`type="module"`) — zero bundler/framework overhead | Identical static frontend (`public/`) |
| **Encryption at Rest** | Envelope encryption: `scrypt` (`N=32768`) KEK wrapping random 256-bit AES-GCM DEK + per-record IV & AAD | Envelope encryption: `PBKDF2-SHA256` (`600,000` iterations) KEK wrapping random 256-bit AES-GCM DEK + per-record IV & AAD |
| **Database** | Built-in `node:sqlite` (`DatabaseSync`, WAL mode, `secure_delete = ON`, `0600` file perms) | Browser `IndexedDB` (`stillwater_vault_v1`) storing ciphertext-only records |
| **AI Inference** | Local Ollama (`http://127.0.0.1:11434/api/chat`) via NDJSON -> Server-Sent Events (SSE) streaming | `@mlc-ai/web-llm` loaded via ESM (`esm.run` / `jsDelivr`) executing quantized models (`q4f16_1` / `q4f32_1`) on WebGPU |
| **Security Headers** | Strict zero-egress CSP (`default-src 'self'`), `HttpOnly; SameSite=Strict` cookie, Host/Origin validation | Vercel `vercel.json` strict CSP restricting network fetches strictly to WebLLM CDN + Hugging Face weight cache |

---

## Repository Structure

```text
Therapist/
├── package.json                          # Zero-dependency Node.js project scripts (start, test)
├── README.md                             # Developer & deployment documentation
├── Start Stillwater.command              # macOS double-click launcher (starts Ollama + server + browser)
├── vercel.json                           # Static deployment & security headers for Vercel
├── .gitignore                            # Prevents private SQLite vaults (*.db) & exports from ever being committed
├── .github/
│   └── workflows/
│       └── deploy-pages.yml              # GitHub Actions auto-deploy of public/ to GitHub Pages
├── data/
│   └── .gitignore                        # Local encrypted SQLite vault lives here (ignored by Git)
├── server/                               # Local Desktop Mode backend (Node.js stdlib only)
│   ├── index.js                          # 127.0.0.1 HTTP server, CSP/CSRF/Host guards, SSE chat & REST API
│   ├── crypto.js                         # AES-256-GCM envelope encryption, scrypt KDF, DEK wrap, Buffer zeroing
│   ├── db.js                             # Encrypted SQLite vault CRUD, local export, full wipe
│   ├── ollama.js                         # Loopback-only Ollama client (tags, streaming chat, JSON distillation)
│   └── prompt.js                         # Therapeutic system prompt, memory/somatic injector, crisis detector
├── public/                               # Standalone static SPA (deployed to GitHub Pages / Vercel)
│   ├── index.html                        # Semantic UI shell (Auth, Sanctuary, Modals, About, Milo Companion)
│   ├── styles.css                        # Warm Organic Linen & Sage + Quiet Dusk dark theme + animations
│   ├── icon.svg                          # Minimal organic ripple brand icon
│   ├── app.js                            # UI state, safe DOM rendering, streaming, modals, Milo interactions
│   ├── backend.js                        # Unified dual-mode adapter (auto-switches Local Ollama vs Browser WebGPU)
│   ├── browser-vault.js                  # Web Crypto AES-256-GCM + IndexedDB encrypted browser vault
│   ├── browser-ai.js                     # WebLLM/WebGPU loader, shader-f16 detection, streaming & JSON distillation
│   ├── browser-prompt.js                 # Browser-local therapeutic prompt builder & crisis detector
│   └── .nojekyll                         # Disables Jekyll processing on GitHub Pages
└── tests/
    └── verify.js                         # Automated crypto, ciphertext-at-rest, crisis, and HTTP security suite
```

---

## Privacy, Encryption & Security Model

1. **Envelope Encryption (Both Modes)**:
   - User passphrase -> Key Encryption Key (**KEK**) via `scrypt` (local) or `PBKDF2-SHA256` 600k iterations (browser) with a 256-bit random salt.
   - KEK wraps a randomly generated 256-bit Data Encryption Key (**DEK**).
   - Every sensitive row (`sessions`, `messages`, `memory_notes`, `somatic_checkins`, `settings`) is encrypted with **AES-256-GCM**, a unique random 96-bit IV, and Associated Authenticated Data (`stillwater:<table>:<id>`) preventing ciphertext swapping or tampering.
   - Changing passphrases re-wraps only the DEK with a fresh salt—no bulk re-encryption needed.
2. **In-Memory Key Lifecycle**:
   - The decrypted DEK exists only in RAM while unlocked.
   - Manual **Lock Vault** or configurable **Auto-Lock** (15 / 30 / 60 min) immediately clears the key from memory (`Buffer.fill(0)` on Node, nulling the `CryptoKey` reference in browser) and returns to the lock screen.
   - Unlock endpoints enforce brute-force throttling (5 failed tries -> 30-second cooldown).
3. **Browser & Network Hardening**:
   - All user/AI content is rendered via safe DOM APIs (`textContent`, `createTextNode`)—zero `innerHTML` injection vectors.
   - Local server binds strictly to `127.0.0.1`, rejects non-local `Host` headers (anti-DNS-rebinding) and external `Origin` headers (anti-CSRF), and authenticates via `HttpOnly; SameSite=Strict` cookies.
   - On-disk SQLite directory is `0700` and database file is `0600`.

---

## Local Development & Setup Guide

### Prerequisites
- **Node.js `v22.5.0+`** (required for built-in `node:sqlite`; tested on Node `v26.x`). Check with `node -v`.
- **Ollama** (optional, required only for Local Desktop Ollama Mode): install from [ollama.com](https://ollama.com) or via Homebrew (`brew install ollama`).

### 1. Clone the Repository
```bash
git clone https://github.com/ytripathi/stillwater-therapist.git
cd stillwater-therapist
```
*(No `npm install` step is needed—there are zero third-party packages!)*

### 2. Pull a Local AI Model (for Local Ollama Mode)
```bash
ollama pull llama3.1:latest
# Other great local options:
# ollama pull gemma3:12b
# ollama pull qwen2.5:14b
```

### 3. Run Locally
- **macOS One-Click:** Double-click `Start Stillwater.command` in Finder (automatically starts Ollama if needed, starts the encrypted server, and opens your browser).
- **Terminal (macOS / Linux / Windows):**
  ```bash
  npm start
  ```
  Then open **http://127.0.0.1:3471**.
- **Access Your Mac’s Local Ollama Vault from Your Phone (Same Home Wi-Fi):**
  ```bash
  npm run start:lan
  ```
  Terminal will print your private Wi-Fi URL (e.g., `http://192.168.x.x:3471`). Open it in Safari/Chrome on your phone while connected to the same Wi-Fi network.
- **Custom Port:**
  ```bash
  PORT=4000 npm start
  ```

### 4. Preview Public In-Browser Mode Locally
To develop or test the **WebGPU + IndexedDB** public mode locally without deploying, open:
```text
http://127.0.0.1:3471/?mode=browser
```
You can also serve `public/` with any static file server (e.g., `python3 -m http.server 8080 -d public`).

---

## Testing & Verification

Run the automated local verification suite at any time:

```bash
npm test
```

`tests/verify.js` verifies:
1. **Envelope Encryption & Ciphertext-at-Rest Audit**: Writes sensitive session titles, messages, memory notes, and somatic check-ins, locks the vault, rejects wrong passphrases, scans the raw SQLite binary on disk to guarantee **zero plaintext leakage**, and validates passphrase re-wrapping.
2. **Crisis Detector & Therapeutic Prompt Context**: Verifies self-harm/crisis trigger accuracy, false-positive resilience, somatic/memory injection, and crisis helpline presence.
3. **HTTP Security & Auth Lifecycle**: Verifies strict CSP headers, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, cross-origin blocking (`403`), unauthenticated rejection (`401`), `HttpOnly; SameSite=Strict` cookie issuance, and post-lock session invalidation.

---

## Deployment (GitHub Pages & Vercel)

### GitHub Pages (Included Workflow)
1. Push to your `main` branch.
2. Go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
3. `.github/workflows/deploy-pages.yml` automatically deploys `./public` on every push to `main`.

### Vercel (Included Config)
1. Import the repository at [vercel.com](https://vercel.com).
2. Leave build settings empty—`vercel.json` automatically serves `./public` with tailored CSP and security headers.

---

## Customization Guide

- **Therapeutic Prompt & Frameworks**: Edit `server/prompt.js` (Local Mode) and `public/browser-prompt.js` (Browser Mode).
- **Curated WebGPU Models**: Edit `CURATED_WEBGPU_MODELS` in `public/browser-ai.js` (uses WebLLM `prebuiltAppConfig` IDs with automatic `q4f16_1` -> `q4f32_1` fallback for GPUs without `shader-f16`).
- **Somatic Cues & Breathing Presets**: Edit `SOMATIC_CUES` and `BREATH_PATTERNS` in `public/app.js`.
- **Theme Tokens**: All colors, spacing, and typography tokens live in `:root` and `[data-theme="dark"]` at the top of `public/styles.css`.

---

## Safety & Clinical Boundaries

Stillwater is an **AI emotional support companion**, not a licensed therapist, medical provider, or emergency service. If you or someone you know is experiencing thoughts of self-harm or crisis:
- **Tele-MANAS (India, 24/7 Free & Confidential):** `14416` or `1800-891-4416`
- **Vandrevala Foundation (24/7 Crisis Support):** `+91 9999 666 555`
- **International 24/7 Helplines:** [findahelpline.com](https://findahelpline.com)
