# Stillwater — Private Local Therapist & Emotional Support Companion

Stillwater is a **100% private, zero-telemetry, AES-256 encrypted** personal therapy and emotional support companion. It runs in **two automatic modes** from the same codebase:

1. **Public Web Mode (GitHub Pages / Vercel / Cloudflare Pages)** — Anyone can open your public URL and get their own private **AES-256-GCM encrypted vault** stored strictly inside their own browser (`IndexedDB` + Web Crypto API), powered by **in-browser WebGPU AI** (`@mlc-ai/web-llm`). Zero accounts, zero backend servers, zero third-party data sharing—neither you nor any server can ever see a visitor’s conversations.
2. **Local Desktop Mode (macOS + Ollama)** — Run locally on your Mac via `Start Stillwater.command` for an encrypted SQLite vault (`data/sanctuary.db`) powered by your local **Ollama** models (`127.0.0.1:11434`) with zero external network calls.

---

## Push to GitHub

Your `.gitignore` is pre-configured so local encrypted vaults (`data/*.db`) and exports are never committed.

```bash
git init
git add .
git status   # Confirm no .db or export files are staged
git commit -m "Initial commit: Stillwater private therapist app"
git branch -M main
git remote add origin https://github.com/<your-username>/<repo-name>.git
git push -u origin main
```

---

## Deploy Free So Anyone Can Access It

### Option 1: GitHub Pages (Free, Automatic on Push)
This repo includes `.github/workflows/deploy-pages.yml` ready to go:
1. Push your repo to GitHub on the `main` branch.
2. Open your repo on GitHub → **Settings → Pages**.
3. Under **Build and deployment → Source**, choose **GitHub Actions**.
4. Within ~30 seconds your site goes live at `https://<your-username>.github.io/<repo-name>/`.

### Option 2: Vercel (Free, Custom Security Headers)
This repo includes `vercel.json` pointing to `public/` with strict CSP & security headers:
1. Go to [vercel.com](https://vercel.com) → **Add New Project** → import your GitHub repository.
2. Leave the build command empty (Output Directory `public` is auto-read from `vercel.json`).
3. Click **Deploy** — live in seconds!

> **Browser Note for Public Web Mode:** In-browser private AI uses **WebGPU** (supported in Chrome, Edge, and Safari on macOS / Apple Silicon). On first use, the open-source model (~1.8 GB for Llama 3.2 3B) caches once inside the visitor’s browser; after that, every conversation runs 100% on-device.

---

## Run Locally on Your Mac (Ollama Mode)

1. **Double-click** `Start Stillwater.command` in Finder *(or run `npm start`)*.
2. Open `http://127.0.0.1:3471` in your browser.
3. Choose a private passphrase (at least 8 characters) to create your AES-256-GCM encrypted SQLite vault.

*(Tip: append `?mode=browser` to `http://127.0.0.1:3471/?mode=browser` anytime if you want to preview the public In-Browser WebGPU + IndexedDB mode locally!)*

---

## Privacy & Security Architecture

- **Public Web Mode (`public/browser-vault.js`, `public/browser-ai.js`)**:
  - Passphrase derives a 256-bit Key Encryption Key via Web Crypto `PBKDF2-SHA256` (`600,000` iterations) that wraps a random 256-bit AES-GCM Data Encryption Key.
  - Every session, message, continuity memory note, somatic check-in, and setting is encrypted individually with AES-256-GCM + unique 96-bit IV + per-record AAD in browser `IndexedDB`.
  - AI inference runs directly inside the visitor’s browser GPU via WebLLM/WebGPU.
- **Local Mac Mode (`server/crypto.js`, `server/db.js`, `server/index.js`)**:
  - Envelope encryption using `scrypt` (`N=32768`) + AES-256-GCM in `data/sanctuary.db` (`0600` permissions).
  - Binds strictly to `127.0.0.1`, enforces localhost-only `Host`/`Origin` checks, and sends a strict zero-egress CSP.

---

## Verification Tests

```bash
npm test
```
