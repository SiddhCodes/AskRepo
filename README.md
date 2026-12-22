# AskRepo

AskRepo is an AI-powered codebase Q&A workspace. Paste any public GitHub repository URL to index its source files with Tree-sitter AST chunking, hybrid dense + sparse vector search in Pinecone, and grounded Gemini streaming answers with clickable line-level citations.

## Architecture

- **`apps/web`** — React 19 + Vite + Tailwind CSS + Shiki 3-pane IDE workspace (File Explorer, Code Viewer, Chat Panel) and Email/Password + GitHub OAuth sign-in.
- **`apps/api`** — Express 5 API server handling authentication (`/api/auth/*`), user-scoped repository libraries (`/api/repos/*`), SSE ingestion progress streams, hybrid RAG retrieval (dense + sparse RRF), and Gemini tool-calling chat (`readFile`, `listFiles`).
- **`apps/worker`** — BullMQ background worker that shallow-clones repositories, filters binary/ignored files, extracts Tree-sitter AST chunks, generates Gemini embeddings, and upserts vectors into Pinecone namespaces.
- **`packages/shared`** — Shared Zod schemas, environment validation, constants, sparse keyword encoder, Pinecone helpers, and Redis stores (`user-store`, `repo-store`, `chat-store`).

---

## Local Development Setup

### 1. Prerequisites
- Node.js `>= 22` and `pnpm@9.15.4`
- Docker (for local Redis) or a Redis 7+ instance with `noeviction`
- A **Pinecone** API key
- A **Google Gemini** API key

### 2. Install Dependencies
```bash
pnpm install
```

### 3. Configure Environment Variables
Copy `.env.example` to `.env` (and optionally `apps/api/.env`, `apps/worker/.env`, `apps/web/.env`):
```bash
cp .env.example .env
```

Fill in at minimum:
- `PINECONE_API_KEY`
- `GEMINI_API_KEY`
- `REDIS_URL` (defaults to `redis://localhost:6381`)
- `AUTH_SECRET` (required in production, min 32 chars)
- Optional: `GITHUB_TOKEN` (avoids GitHub's 60 req/hr unauthenticated API limit)
- Optional: `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` (enables **Continue with GitHub** login)

### 4. Start Redis & Create the Pinecone Index
```bash
docker compose up -d redis
pnpm db:setup-indexes
```

### 5. Run All Apps in Dev Mode
```bash
pnpm dev
```
- Web UI: `http://localhost:5173`
- API Server: `http://localhost:3001`

---

## Authentication & Data Isolation

- **Email / Password:** Passwords are hashed using `crypto.scrypt` with per-user salts. Sessions use opaque SHA-256-hashed tokens stored in Redis with HttpOnly cookies (`askrepo_session`).
- **GitHub OAuth (Optional):** Set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and `GITHUB_CALLBACK_URL` (`<API_PUBLIC_URL>/api/auth/github/callback`) to enable GitHub login.
- **Shared Public Vectors, Private Libraries & Chats:** Public repositories indexed at a given commit SHA share a single Pinecone namespace to avoid redundant cloning/embedding, while each user manages their own repository library and private chat sessions. A Pinecone namespace is deleted only when the last user removes the repository.

---

## Scripts

```bash
pnpm typecheck          # Typecheck all packages and scripts
pnpm test               # Run Vitest unit tests
pnpm build              # Build shared, api, worker, and web
pnpm db:setup-indexes   # Ensure Pinecone dotproduct + sparse index exists
```

---

## Deployment

### Option 1: Full-Stack Docker Compose (Single VPS / Server)
1. Create a production `.env` from `.env.example` with real `PINECONE_API_KEY`, `GEMINI_API_KEY`, `AUTH_SECRET` (32+ chars), `GITHUB_TOKEN`, and your domain URLs (`CORS_ORIGIN`, `APP_PUBLIC_URL`, `API_PUBLIC_URL`, `VITE_API_URL`, and `COOKIE_SECURE=true` if behind HTTPS).
2. Create the Pinecone index once: `pnpm db:setup-indexes`.
3. Build and start all 4 services (`redis`, `api`, `worker`, `web`):
   ```bash
   docker compose up -d --build
   ```

### Option 2: Vercel (`apps/web`) + Koyeb (`Dockerfile.backend`) + Upstash Redis (No Credit Card)
1. **Redis on Upstash:** Create a free Redis database at [upstash.com](https://upstash.com) (no card required) and copy its `rediss://...` connection URL.
2. **Backend (`api` + `worker`) on Koyeb:** Create a free Web Service from this GitHub repository, choose **Docker** as the builder with **Dockerfile location** set to `Dockerfile.backend` and HTTP port `8000` (health check `/api/health`). Set `REDIS_URL`, `PINECONE_API_KEY`, `GEMINI_API_KEY`, `AUTH_SECRET` (32+ chars), `CORS_ORIGIN`, `APP_PUBLIC_URL`, `API_PUBLIC_URL`, `COOKIE_SECURE=true`, and optionally `GITHUB_TOKEN` / GitHub OAuth credentials.
3. **Frontend on Vercel:** Import the repository in Vercel with **Root Directory** set to `apps/web` (uses [`apps/web/vercel.json`](apps/web/vercel.json) for SPA rewrites) and set `VITE_API_URL` to your Koyeb service URL (`https://...koyeb.app`).

### Option 3: Vercel (`apps/web`) + Render (`apps/api`, `apps/worker`, `redis`)
1. **Backend on Render:** Connect this repository using [`render.yaml`](render.yaml). It provisions `askrepo-redis` (`maxmemoryPolicy: noeviction`), `askrepo-api` (with `/api/health` check), and `askrepo-worker`.
2. **Frontend on Vercel:** Import the repository in Vercel with **Root Directory** set to `apps/web` (uses [`apps/web/vercel.json`](apps/web/vercel.json) for SPA rewrites) and set `VITE_API_URL` to your Render API URL (`https://...onrender.com`).
3. **Cross-Origin Cookies:** On `askrepo-api`, set `CORS_ORIGIN`, `APP_PUBLIC_URL` (your Vercel URL), `API_PUBLIC_URL` (your Render API URL), and `COOKIE_SECURE=true`.
