<div align="center">
  <img src="public/icon.svg" alt="Mint Notes" width="96" height="96" />
  <h1>Mint Notes</h1>
  <p><strong>Self-hosted, cross-platform, end-to-end encrypted Markdown notes app — lightweight PWA client, offline editing, and multi-user support.</strong></p>

  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-00C387?style=flat-square" alt="License: MIT" /></a>
    <a href="https://hub.docker.com/r/gouou7/mint-notes"><img src="https://img.shields.io/docker/v/gouou7/mint-notes?style=flat-square&logo=docker&logoColor=white&label=Docker&color=2496ED" alt="Docker Hub" /></a>
    <a href=".nvmrc"><img src="https://img.shields.io/badge/Node.js-24%20LTS-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 24 LTS" /></a>
    <a href="docs/system-design.en.md#content-encryption-and-key-management"><img src="https://img.shields.io/badge/Encryption-AES--256--GCM-0F766E?style=flat-square" alt="AES-256-GCM Encryption" /></a>
  </p>

  <p>
    <a href="README.md">简体中文</a> · <strong>English</strong>
  </p>

  <p>
    <a href="#screenshots">Screenshots</a> ·
    <a href="#features">Features</a> ·
    <a href="#quick-start">Quick Start</a> ·
    <a href="#security-notes">Security Notes</a> ·
    <a href="#documentation">Documentation</a> ·
    <a href="https://github.com/Gouou7/MintNotes/issues">Issues</a>
  </p>
</div>

Mint Notes runs as a single-process Node.js server backed by SQLite, with no Redis, object storage, or external search service required. Desktop and mobile devices access and edit notes offline through a browser or lightweight PWA, encrypting everything on the client before syncing to the server.

## Screenshots

<table>
  <thead>
    <tr>
      <th width="50%" align="center">Desktop · Light (Code, Math &amp; History)</th>
      <th width="50%" align="center">Desktop · Dark (Markdown &amp; Outline)</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td width="50%" align="center"><img src="docs/images/desktop-light.png" alt="Desktop light theme" /></td>
      <td width="50%" align="center"><img src="docs/images/desktop-dark.png" alt="Desktop dark theme" /></td>
    </tr>
  </tbody>
</table>

<table>
  <thead>
    <tr>
      <th width="50%" align="center">Mobile · Light (Sidebar &amp; Search)</th>
      <th width="50%" align="center">Mobile · Dark (Code &amp; Math)</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td width="50%" align="center"><img src="docs/images/mobile-light.png" alt="Mobile light theme" width="260" /></td>
      <td width="50%" align="center"><img src="docs/images/mobile-dark.png" alt="Mobile dark theme" width="260" /></td>
    </tr>
  </tbody>
</table>

## Features

- **Markdown Format**: Built on [typora-web](https://github.com/Yuyz0112/typora-web), offering live rendering, source view, and read-only mode with syntax highlighting, KaTeX math, Mermaid diagrams, Callouts, footnotes, WikiLinks, YAML Front Matter, and external HTTPS images.
- **End-to-End Encryption**: Notes, folders, tags, history snapshots, and image attachments are encrypted locally with AES-256-GCM before syncing. The server only stores ciphertext and required metadata.
- **Passkeys & TOTP 2FA**: Supports sign-in with passkeys or master password + optional TOTP two-step verification, paired with optional account recovery keys and local lock (passkey / PIN).
- **Multi-User Support**: Isolated encrypted spaces with configurable storage quotas per user, one-time administrator activation codes, remembered devices, and fast account switching.
- **Import & Export**: Full Markdown and ZIP import/export that preserves nested folder structures and image attachments for easy backup and migration.
- **Application Connections**: Issue one-time scoped application keys from an unlocked client to connect trusted tools such as [MintNotes-MCP](https://github.com/Gouou7/MintNotes-MCP) with configurable permissions and expiry. See [Application Connections](docs/application-connections.en.md).

## Quick Start

For production deployments, **Docker Engine + Docker Compose v2** behind an **HTTPS reverse proxy** (such as Nginx or Caddy) is recommended.

### 1. Start the Service

`docker-compose.yml` pulls the multi-platform Docker Hub image `gouou7/mint-notes:latest` by default (`linux/amd64` and `linux/arm64`; you can pin a specific release tag if preferred):

```bash
cp .env.en.example .env
mkdir -p notes-data
docker compose up -d
curl http://127.0.0.1:8787/api/health
```

The health check should return `{"ok":true}`.

> [!NOTE]
> - Default values in `.env` work out of the box with a standard HTTPS reverse proxy (a Chinese-commented template is available in [`.env.example`](.env.example)).
> - On Linux hosts, set `PUID` and `PGID` in `.env` to match the owner of `./notes-data` (do not use `0`).
> - The container binds only to `127.0.0.1:8787`. Never expose the plain HTTP port directly to the public internet.

### 2. Configure an HTTPS Reverse Proxy

Use [`deploy/nginx.conf.example`](deploy/nginx.conf.example) as a reference to configure TLS certificates and forward traffic to `127.0.0.1:8787`. Make sure proxy buffering is disabled for `/api/sync/events` so real-time sync updates stream properly.

### 3. Initialize the Administrator Account

Visit the site over HTTPS for the first time; the first account created automatically becomes the administrator. After sign-up, you may optionally enable TOTP two-step verification and add a passkey (both skippable). Recovery keys are disabled by default—consider enabling one under **Settings → Account & Security** and storing it offline.

For building the image locally from source, deploying with `pnpm`, environment variable details, backups, recovery, and upgrades, see the [Deployment Guide](docs/deployment.en.md). For local development, see the [Development Guide](docs/development.en.md).

## Security Notes

- **Protect your recovery key and credentials**: The server cannot decrypt your notes. If you lose all everyday sign-in methods without a recovery key configured, encrypted data cannot be recovered. See [Configuration Notes](docs/deployment.en.md#configuration-notes) for passkey and TOTP requirements.
- **Exports are plaintext**: Exported Markdown and ZIP files are no longer end-to-end encrypted—store them on trusted devices or encrypt them separately. Server ciphertext backup instructions are in [Backups](docs/deployment.en.md#backups).
- **Lock vs. sign out**: **Lock** only clears in-memory keys and plaintext while keeping local ciphertext and queued edits; **Sign out** or clearing site data removes unsynced local changes.
- **Grant application keys carefully**: An application key can decrypt the entire vault. Only authorize trusted tools; revoking a connection does not erase copies already stored locally by that tool.

## Tech Stack

| Layer | Technologies |
| --- | --- |
| Client | React, TypeScript, Vite, ProseMirror, Dexie (IndexedDB), PWA |
| Server | Fastify, SQLite (`better-sqlite3`, WAL mode) |
| Editor & Rendering | typora-web / MarkdownIt, KaTeX, Mermaid, highlight.js |
| Runtime | Single non-root container (Node.js 24 LTS); modern browser (Web Crypto + IndexedDB) |

## Documentation

| Document | Description |
| --- | --- |
| [Deployment Guide](docs/deployment.en.md) | Docker Compose and pnpm deployment, environment variables, reverse proxy, logging, backups, and upgrades |
| [Development Guide](docs/development.en.md) | Local development setup, common commands, troubleshooting, and release image builds |
| [Application Connections](docs/application-connections.en.md) | Connection flow, ciphertext API, bidirectional version negotiation, and client SDK usage |
| [System Design](docs/system-design.en.md) | Architecture, encryption boundaries, sync protocol, quotas, and security constraints |
| [Editor Architecture](docs/editor-architecture.en.md) | Upstream integration, feature patches, interaction rules, and acceptance criteria |
| [Changelog](CHANGELOG.md) | Release history (Chinese) |

## FAQ

<details>
<summary>How do I switch accounts?</summary>

Click **Switch account** at the bottom of the sidebar to choose a remembered account or sign in to another one. If the current account has local lock enabled, click **Lock** first and switch from the lock screen.

</details>

<details>
<summary>What if I forget my master password or recovery key?</summary>

You can reset your account with a recovery key if you forget your master password. If you can still unlock the vault via a bound passkey or a remembered device, export a backup first.

</details>

<details>
<summary>Why is the status bar stuck on "Syncing" or showing an error?</summary>

Edits are saved locally in the browser first and never blocked by the network. Verify your connection, check `/api/health`, and confirm your reverse proxy disables buffering on `/api/sync/events`. For details, inspect or export logs under **Settings → Diagnostics** and match the request ID in [Structured Logging](docs/deployment.en.md#structured-logging).

</details>

<details>
<summary>What are the attachment limits and how do external images work?</summary>

The browser client limits each image to 25 MiB (server limit is controlled by `MAX_ATTACHMENT_SIZE_MB`) and accepts common raster formats only (SVG is rejected). External HTTPS images (`![caption](https://example.com/image.png)`) are loaded directly by the browser—they are neither proxied by the server nor covered by end-to-end encryption or offline caching. See [External Image Display](docs/system-design.en.md#external-image-display).

</details>

<details>
<summary>Why can't I sign in offline? What if the UI looks broken after an update?</summary>

Only accounts signed in with **Remember this device** enabled on the current device can open the local vault offline (requiring your PIN if configured). After an update, confirm your latest edits are saved locally before refreshing; on iOS, re-adding the Home Screen PWA should only be done after syncing and backing up.

</details>

## Contributing

Contributions of any kind are welcome!

- Bug reports & feature requests: open an [Issue](https://github.com/gouou7/MintNotes/issues).
- Code contributions: fork the repo, make your changes, and submit a PR.

## License & Acknowledgments

Mint Notes is open-source under the [MIT License](LICENSE). Full third-party license texts are included in [`public/THIRD_PARTY_NOTICES.txt`](public/THIRD_PARTY_NOTICES.txt).

This project uses the following open-source projects. Special thanks to:

- [typora-web](https://github.com/Yuyz0112/typora-web) (MIT)
- [KaTeX](https://katex.org/) (MIT)
- [Mermaid](https://mermaid.js.org/) (MIT)
- [highlight.js](https://highlightjs.org/) (BSD 3-Clause)
- [shadcn/ui](https://ui.shadcn.com/) (MIT)
- [Lucide React](https://lucide.dev/) (ISC)
