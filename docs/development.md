# 开发指南

[返回项目说明](../README.md) · [部署指南](deployment.md) · [系统设计](system-design.md) · [编辑器架构](editor-architecture.md) | [English](development.en.md)

本文说明 Mint Notes 的本地开发环境准备、常用开发与验证命令、常见排障方式，以及版本发布与多平台镜像构建流程。

## 目录

- [环境要求](#环境要求)
- [快速启动](#快速启动)
- [常用命令](#常用命令)
- [常见排障](#常见排障)
- [发布与镜像构建](#发布与镜像构建)

---

## 环境要求

- **Node.js**：使用 [`.nvmrc`](../.nvmrc) 指定的 Node.js 24 LTS 补丁版本（当前为 `24.22.1`），与 Windows、macOS、CI 和 Docker 保持一致。
- **pnpm**：使用 `package.json#packageManager` 指定的版本（当前为 `11.9.0`），可通过 `corepack enable` 启用。不要改用 npm/yarn 或引入其他锁文件。
- **原生模块工具链**：编译 `better-sqlite3` 时可能需要 Python 3、Make 以及 C/C++ 编译器。

> [!NOTE]
> 不同操作系统和 CPU 架构请分别安装依赖，不要跨环境复制 `node_modules`。切换 Node.js 版本后，请先停止正在运行的开发服务，再重新执行 `pnpm install`。

---

## 快速启动

```bash
pnpm install
pnpm dev
```

启动后：

- **前端（Vite）**：默认运行在 `http://localhost:5173`，并将 `/api` 代理到服务端。
- **服务端（Fastify）**：默认监听 `http://127.0.0.1:8787`，首次启动会自动初始化开发数据库 `data/notes.sqlite`。
- 如需分开启动前后端，可分别运行 `pnpm dev:web` 或 `pnpm dev:server`。
- `pnpm dev` 和 `pnpm dev:server` 从项目根目录 `.env` 读取服务端的 `LOG_LEVEL`、`LOG_FORMAT` 和 `TOTP_ENCRYPTION_KEY`。命令行环境变量优先。修改文件后需重启开发服务。两步验证密钥的格式和备份要求见[部署指南](deployment.md#配置注意事项)。

---

## 常用命令

### 开发与构建

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 同时启动前端 Vite 与服务端 Fastify |
| `pnpm dev:web` / `pnpm dev:server` | 单独启动前端或服务端 |
| `pnpm build` | 构建共享客户端、准备编辑器并编译前端（`dist/`）与服务端（`server-dist/`） |
| `pnpm build:web` / `pnpm build:server` | 分别构建前端或服务端 |
| `pnpm build:client` | 单独构建共享应用客户端（`packages/application-client/`） |
| `pnpm start` | 运行已构建的服务端产物 |

### 类型检查与测试

| 命令 | 说明 |
| --- | --- |
| `pnpm typecheck` | 构建共享客户端、准备编辑器并检查客户端、服务端及浏览器夹具的类型 |
| `pnpm test` | 运行 Mint Vitest 单元测试（默认单工作进程） |
| `pnpm test:crypto-worker` | 构建后验证加密 Worker（需先 `pnpm build`） |
| `pnpm test:smoke` | 构建后运行 API 与 SQLite 冒烟测试（使用临时数据库与端口 `8790`） |
| `pnpm test:storage-browser` | 构建后运行存储、历史与回收站浏览器验收（使用临时数据与端口 `8791`） |
| `pnpm prepare:editor` | 离线校验编辑器上游快照并按清单应用本地补丁 |
| `pnpm test:upstream` / `pnpm test:patched-upstream` | 分别运行原始上游测试与补丁后的上游测试 |
| `pnpm test:editor-browser` | 构建编辑器夹具并运行 Chromium / Firefox / WebKit 浏览器验收 |

> [!TIP]
> - 编辑器运行时源码会自动生成在 `.generated/typora-web/`，无需手动编辑。补丁组织与维护方式见[编辑器补丁维护说明](../src/editor/patches/README.md)。
> - 单独用 `pnpm exec vitest run <测试文件>` 跑编辑器相关测试前，若补丁有变动，请先运行 `pnpm prepare:editor`。

---

## 常见排障

### Windows 检出报 `Original upstream file changed`

仓库通过 `.gitattributes` 强制将编辑器上游快照与补丁文件固定为 LF 换行。如果旧的 Windows 本地检出因 CRLF 换行触发了上游完整性校验失败，请按以下步骤处理：

1. 先确认这两个目录没有未提交的本地修改：

   ```bash
   git status --short -- src/editor/typora-web src/editor/patches
   ```

2. 确认工作区干净后，在 PowerShell 中重新规范化换行并准备编辑器：

   ```powershell
   git -c core.quotepath=false ls-files -- src/editor/typora-web src/editor/patches | ForEach-Object {
     (Get-Item -LiteralPath $_).LastWriteTime = Get-Date
     git checkout-index --force -- $_
   }
   git add --renormalize -- src/editor/typora-web src/editor/patches
   pnpm prepare:editor
   ```

切勿跳过完整性校验或手工修改上游校验清单。

---

## 发布与镜像构建

应用发布版本唯一来源于稳定的 Git 标签 `vMAJOR.MINOR.PATCH`（`package.json` 中的 `0.0.0` 仅作占位，请勿修改）。已公开的标签不得移动，若发布版本存在缺陷，请发布新的补丁标签。

### 发布前检查清单

1. 在 [`CHANGELOG.md`](../CHANGELOG.md) 中为目标版本补充带日期的变更记录。
2. 在精确检出的目标标签上按顺序执行全部校验：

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

### 多平台镜像与构建分层

推送 `v*.*.*` 标签后，GitHub Actions 会自动构建并推送 `linux/amd64` 与 `linux/arm64` 多平台镜像到 Docker Hub（`gouou7/mint-notes:<version>` 与 `latest`）；仓库内的 `docker-compose.yml` 默认拉取 `gouou7/mint-notes:latest`，如需本地构建可切换为注释中的 `build: .`。

镜像构建分为三个阶段：

1. **构建阶段**：安装 Mint 本体与共享客户端（`@mint-notes/application-client`）的完整依赖，编译前端与服务端产物。
2. **生产依赖阶段**：仅通过 `pnpm --filter mint-notes... install --frozen-lockfile --prod` 安装服务端运行所需依赖（仅用于浏览器打包的依赖归入 `devDependencies`；OpenClaw 插件在独立仓库维护，不打入 Mint 镜像）。
3. **运行阶段**：以非 root 用户复制生产依赖、`dist`、`server-dist` 以及共享客户端的清单与构建产物，并在复制时直接设定文件所有者，避免额外的镜像层开销。
