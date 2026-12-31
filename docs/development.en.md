# Development Guide

[Back to README](../README.en.md) · [Deployment Guide](deployment.en.md) · [System Design](system-design.en.md) · [Editor Architecture](editor-architecture.en.md) | [简体中文](development.md)

This guide covers local development prerequisites, common commands, troubleshooting tips, and the release and multi-platform Docker image build workflow for Mint Notes.

## Table of Contents

- [Requirements](#requirements)
- [Quick Start](#quick-start)
- [Common Commands](#common-commands)
- [Troubleshooting](#troubleshooting)
- [Releases and Image Builds](#releases-and-image-builds)

---

## Requirements

- **Node.js**: Use the Node.js 24 LTS patch version pinned in [`.nvmrc`](../.nvmrc) (currently `24.22.1`), matching Windows, macOS, CI, and Docker.
- **pnpm**: Use the version specified in `package.json#packageManager` (currently `11.9.0`), enabled via `corepack enable`. Do not switch to npm/yarn or add other lockfiles.
- **Native module toolchain**: Compiling `better-sqlite3` may require Python 3, Make, and a C/C++ compiler.

> [!NOTE]
> Install dependencies separately for each OS and CPU architecture—do not copy `node_modules` across environments. After switching Node.js versions, stop any running dev servers before re-running `pnpm install`.

---

## Quick Start

```bash
pnpm install
pnpm dev
```

Once started:

- **Frontend (Vite)**: Listens on `http://localhost:5173` and proxies `/api` requests to the server.
- **Server (Fastify)**: Listens on `http://127.0.0.1:8787` and initializes the development database at `data/notes.sqlite` on first launch.
- To run them separately, use `pnpm dev:web` or `pnpm dev:server`.
- `pnpm dev` and `pnpm dev:server` load `LOG_LEVEL`, `LOG_FORMAT`, and `TOTP_ENCRYPTION_KEY` from `.env` in the repository root. Shell environment variables take precedence. Restart the dev server after editing `.env`. See [Deployment Guide · Configuration Notes](deployment.en.md#configuration-notes) for TOTP key formatting and backup rules.

---

## Common Commands

### Development and Build

| Command | Description |
| --- | --- |
| `pnpm dev` | Start both Vite frontend and Fastify server |
| `pnpm dev:web` / `pnpm dev:server` | Start frontend or server individually |
| `pnpm build` | Build shared client, prepare editor, and compile frontend (`dist/`) and server (`server-dist/`) |
| `pnpm build:web` / `pnpm build:server` | Build frontend or server individually |
| `pnpm build:client` | Build shared application client (`packages/application-client/`) |
| `pnpm start` | Run the built production server |

### Type Checking and Tests

| Command | Description |
| --- | --- |
| `pnpm typecheck` | Build shared client, prepare editor, and type-check client, server, and browser fixtures |
| `pnpm test` | Run Mint Vitest unit tests (single worker by default) |
| `pnpm test:crypto-worker` | Verify crypto Worker after building (requires `pnpm build`) |
| `pnpm test:smoke` | Run API and SQLite smoke tests after building (temp DB, port `8790`) |
| `pnpm test:storage-browser` | Run storage, history, and trash browser tests after building (temp data, port `8791`) |
| `pnpm prepare:editor` | Verify upstream editor snapshot offline and apply local patches strictly |
| `pnpm test:upstream` / `pnpm test:patched-upstream` | Run unmodified upstream tests or patched upstream tests |
| `pnpm test:editor-browser` | Build editor fixture and run Chromium / Firefox / WebKit browser verification |

> [!TIP]
> - Generated editor runtime sources live in `.generated/typora-web/` and must not be edited directly. See the [patch maintenance guide](../src/editor/patches/README.md) (Chinese).
> - When running a single editor test via `pnpm exec vitest run <file>`, run `pnpm prepare:editor` first if any patch has changed.

---

## Troubleshooting

### Windows Checkout Reports `Original upstream file changed`

`.gitattributes` pins the upstream editor snapshot and patch files to LF line endings. If an older Windows checkout triggers an integrity error due to CRLF endings:

1. Confirm there are no uncommitted local edits in either directory:

   ```bash
   git status --short -- src/editor/typora-web src/editor/patches
   ```

2. With a clean working tree, renormalize line endings in PowerShell and re-prepare the editor:

   ```powershell
   git -c core.quotepath=false ls-files -- src/editor/typora-web src/editor/patches | ForEach-Object {
     (Get-Item -LiteralPath $_).LastWriteTime = Get-Date
     git checkout-index --force -- $_
   }
   git add --renormalize -- src/editor/typora-web src/editor/patches
   pnpm prepare:editor
   ```

Never bypass integrity checks or hand-edit the upstream checksum manifest.

---

## Releases and Image Builds

Release versions come solely from stable Git tags `vMAJOR.MINOR.PATCH` (`0.0.0` in `package.json` is a placeholder—do not edit it). Never move published tags; publish a new patch tag to fix issues in a release.

### Pre-Release Checklist

1. Add a dated entry for the target version in [`CHANGELOG.md`](../CHANGELOG.md).
2. Run the full verification sequence on the exact tagged commit:

   ```bash
   pnpm --filter mint-notes... install --frozen-lockfile
   pnpm typecheck
   pnpm test
   APP_VERSION="$(node scripts/release-version.mjs "$(git describe --tags --exact-match)")" pnpm build
   pnpm test:crypto-worker
   pnpm test:smoke
   pnpm test:storage-browser
   docker compose config
   ```

### Multi-Platform Images and Build Stages

Pushing a `v*.*.*` tag triggers GitHub Actions to build and publish `linux/amd64` and `linux/arm64` images to Docker Hub (`gouou7/mint-notes:<version>` and `latest`). `docker-compose.yml` pulls `gouou7/mint-notes:latest` by default; switch to the commented `build: .` entry for local builds.

The Docker build uses three stages:

1. **Build stage**: Installs full dependencies for Mint Notes and `@mint-notes/application-client`, then compiles frontend and server artifacts.
2. **Production dependencies stage**: Installs only server runtime dependencies via `pnpm --filter mint-notes... install --frozen-lockfile --prod` (browser-only build dependencies stay in `devDependencies`; the OpenClaw plugin lives in a separate repository and is excluded from the Mint image).
3. **Runtime stage**: Copies production dependencies, `dist`, `server-dist`, and the shared client manifest/build output as a non-root user with ownership set during copy to avoid extra layers.
