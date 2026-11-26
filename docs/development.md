# 开发指南

[返回项目说明](../README.md) · [系统设计](system-design.md) · [编辑器架构](editor-architecture.md)

本文记录本地开发环境的版本要求、常用命令与常见排障方式。

## 环境要求

- Node.js：使用 [`.nvmrc`](../.nvmrc) 指定的 Node.js 24 LTS 补丁版本。Windows、macOS、CI 和 Docker 保持一致。
- 包管理器：使用 `package.json#packageManager` 指定的 pnpm 版本，可通过 `corepack enable` 启用，不要改用其他包管理器或引入其他锁文件。
- 原生依赖：编译 `better-sqlite3` 可能需要 Python 3、Make 和 C/C++ 编译器。

各操作系统与 CPU 架构应分别安装依赖，不要复制或同步 `node_modules`。切换 Node.js 版本后，在停止开发服务的前提下重新运行 `pnpm install`。

## 常用命令

```bash
pnpm install
pnpm dev
```

Vite 默认运行在 `http://localhost:5173`，并将 `/api` 代理到 `http://127.0.0.1:8787` 的 Fastify 服务。开发数据库位于 `data/notes.sqlite`，首次启动自动初始化。

| 命令 | 用途 |
| --- | --- |
| `pnpm typecheck` | 构建共享客户端、准备编辑器并检查客户端、服务端与浏览器测试的 TypeScript |
| `pnpm test` | 运行 Mint Vitest 单元测试（单工作进程） |
| `pnpm build` | 构建客户端与服务端产物 |
| `pnpm test:crypto-worker` | 构建后验证加密 Worker |
| `pnpm test:smoke` | 构建后验证 API 与 SQLite（使用端口 `8790`） |
| `pnpm test:storage-browser` | 构建后验证存储与回收站浏览器流程（使用端口 `8791`） |
| `pnpm test:editor-browser` | 运行编辑器 Playwright 浏览器验收 |

## 常见排障

### Windows 检出报 `Original upstream file changed`

仓库通过 `.gitattributes` 固定编辑器上游快照与补丁文件使用 LF 换行。若旧的 Windows 检出目录触发上游校验失败，先确认这两个目录没有未提交修改：

```bash
git status --short -- src/editor/typora-web src/editor/patches
```

确认无改动后，在 PowerShell 中刷新检出文件并重新准备编辑器：

```powershell
git -c core.quotepath=false ls-files -- src/editor/typora-web src/editor/patches | ForEach-Object {
  (Get-Item -LiteralPath $_).LastWriteTime = Get-Date
  git checkout-index --force -- $_
}
git add --renormalize -- src/editor/typora-web src/editor/patches
pnpm prepare:editor
```

不要跳过校验或修改上游校验清单。
