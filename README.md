# Mint Notes

<p align="center">
  <img src="public/icon.svg" alt="Mint Notes" width="128" height="128">
</p>

<p align="center">
  <strong>一款本地优先、端到端加密的自托管多用户 Markdown 笔记应用</strong>
</p>

<p align="center">
  <a href="#核心特性">核心特性</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#文档导航">文档导航</a> ·
  <a href="#常见问题">常见问题</a> ·
  <a href="https://github.com/Gouou7/MintNotes/issues">反馈问题</a>
</p>

Mint Notes 采用单进程 Node.js 服务与 SQLite 存储，无需配置 Redis、对象存储或外部搜索服务即可自托管部署。所有笔记、标签、目录、历史版本与图片附件均在浏览器本地加密后再同步至服务器，支持 PWA 安装与离线编辑。

## 核心特性

- **所见即所得与源码双视图**：基于 [typora-web](https://github.com/Yuyz0112/typora-web)，提供实时渲染与 Markdown 源码两种界面，并可独立切换「只读」模式。支持 GFM、代码高亮与一键复制、数学公式（KaTeX）、Mermaid 图表、Callout、脚注、注释、WikiLink、YAML Front Matter 以及外部 HTTPS 图片。
- **端到端加密与多用户隔离**：内容在客户端使用 AES-256-GCM 加密，服务器仅保存密文与必要的同步元数据。支持多用户独立空间、主密码（含可选两步验证）与通行密钥同权登录、可选账户恢复密钥、记住设备、账号切换以及按账号配置的本机锁定（支持任意可用通行密钥与可选 PIN）。
- **本地优先与离线可用**：编辑结果先加密写入浏览器 IndexedDB，不依赖网络即可查看和编辑已缓存笔记，恢复联网后后台自动同步。新设备优先拉取目录和当前打开的笔记，正文同步策略支持「仅需要时同步」「同步近期笔记」和「同步全部」。
- **长文分块同步与版本保护**：长笔记自动复用未变化的内容块；并发修改时保留服务器版本并将本地更改另存为冲突副本，避免直接覆盖。内置自动历史轮转、手动「保留版本」快照与回收站，并支持按用户配置总存储配额与历史预算。
- **高效整理与完整迁移**：支持文件夹层级、多关键词搜索、快速切换（`Ctrl/⌘ + K`）、快捷键帮助（`?`）、固定、保护笔记与加密图片附件。支持 Markdown 与 ZIP 格式的导入和导出，完整保留目录结构与附件。
- **受控应用连接**：在已解锁客户端签发仅显示一次的独立应用密钥，为 OpenClaw、本地 stdio MCP 等受信任工具配置权限和有效期。见[应用接口适配](docs/application-connections.md)。

## 快速开始

生产部署建议使用 **Docker Engine + Docker Compose v2**，并在前置配置 **HTTPS 反向代理**（如 Nginx、Caddy）。

### 1. 使用 Docker Compose 启动服务

```bash
cp .env.example .env
mkdir -p notes-data
docker compose config
```

使用 Docker Hub 预构建多平台镜像（推荐）：

```bash
docker compose pull
docker compose up -d
docker compose ps
```

如需直接从当前源码本地构建镜像：

```bash
docker compose up --build -d
docker compose ps
```

> [!NOTE]
> - `.env` 的默认值已适配标准 HTTPS 反向代理，通常无需修改。
> - Linux 主机请确保 `.env` 中的 `PUID` 和 `PGID` 与 `notes-data` 目录所有者一致（可通过 `id -u` 和 `id -g` 查看），且不要设为 `0`。
> - 容器默认仅绑定在主机的 `127.0.0.1:8787`，可通过 `curl http://127.0.0.1:8787/api/health` 检查服务是否就绪（预期返回 `{"ok":true}`）。

### 2. 配置 HTTPS 反向代理

参考 [`deploy/nginx.conf.example`](deploy/nginx.conf.example) 为域名配置 TLS 证书和反向代理，将流量转发至 `127.0.0.1:8787`（注意为 `/api/sync/events` 关闭代理缓冲以支持实时同步推送）。

### 3. 初始化管理员账户

通过 HTTPS 域名首次访问站点，创建的第一个账户将自动成为管理员。

> [!IMPORTANT]
> 注册完成后可按引导选择开启两步验证（TOTP）并添加通行密钥（均可跳过）。账户恢复密钥默认未启用，建议登录后在「设置 → 账户与安全」中主动添加并离线妥善保管；若丢失全部日常登录方式且未配置恢复密钥，已加密的数据将无法找回。

配置[两步验证部署密钥](docs/deployment.md#配置注意事项)后，用户可在注册时或「账户与安全」中绑定验证器。启用后，新主密码登录需要验证码或一次性备用码。

更多部署方式（含主机 pnpm 部署）、环境变量说明、备份、恢复与版本升级，请阅读[部署指南](docs/deployment.md)。

## 数据安全须知

- **妥善保管恢复密钥**：端到端加密意味着服务器无法解密你的笔记。日常可使用主密码（含可选两步验证）与通行密钥互助恢复；如已主动启用账户恢复密钥，持有该密钥即可通过登录页「恢复账户」重设主密码与两步验证（并作废旧凭据与设备授权），请务必离线安全保存。[通行密钥部署要求](docs/deployment.md#配置注意事项)
- **导出文件为明文**：导出的 Markdown 和 ZIP 不再受端到端加密保护，请存放在可信设备或另行加密。服务器密文备份方法见[备份说明](docs/deployment.md#备份)。
- **理解本地数据生命周期**：「锁定」仅清除内存中的密钥和明文，保留本地密文与待同步更改；「登出」或清除浏览器站点数据会删除本地尚未同步的内容。如底部出现本地保存失败警告，请先导出备份，切勿关闭或清理数据。
- **谨慎授权应用密钥**：应用连接授予目标软件整个保险库的解密能力，请仅授权给可信工具；撤销连接会阻止后续同步，但无法删除对方已经保存的本地副本。
- **历史与空间管理**：自动历史会按策略轮转，手动标记的「保留版本」不参与自动清理；永久清除整篇笔记会一并删除其全部历史与附件。
- **升级提示**：激活 PWA 新版本前，请先确认最新编辑已保存到本地；旧版本同步客户端升级前请先查看[恢复与升级](docs/deployment.md#恢复与升级)。

## 本地开发

需要 [`.nvmrc`](.nvmrc) 指定的 Node.js 24 LTS（当前为 `24.22.1`）以及 `package.json#packageManager` 指定的 pnpm（当前为 `11.9.0`）。

```bash
pnpm install
pnpm dev
```

启动后，Vite 前端默认监听 `http://localhost:5173`，并将 `/api` 请求转发至 `http://127.0.0.1:8787` 的 Fastify 服务端；开发数据库自动初始化在 `data/notes.sqlite`。

常用检查与构建命令、编辑器补丁说明及 Windows 常见问题排障，请参阅[开发指南](docs/development.md)。

## 技术栈

- **客户端**：React、TypeScript、Vite、ProseMirror、Dexie（IndexedDB）、PWA
- **服务端**：Fastify、SQLite（`better-sqlite3`，WAL 模式）
- **内容渲染**：typora-web / MarkdownIt、KaTeX、Mermaid、highlight.js
- **部署与运行环境**：单容器非 root 运行；客户端需使用支持 Web Crypto 与 IndexedDB 的现代浏览器

## 文档导航

| 文档 | 说明 |
| --- | --- |
| [部署指南](docs/deployment.md) | Docker Compose 与 pnpm 部署、环境变量、反向代理、备份、恢复与升级 |
| [开发指南](docs/development.md) | 本地开发环境、常用命令、排障与版本镜像发布 |
| [应用接口适配](docs/application-connections.md) | 应用连接流程、密文 API、通用客户端与外部插件接入说明 |
| [系统设计](docs/system-design.md) | 架构划分、端到端加密边界、同步机制、配额与安全约束 |
| [编辑器架构](docs/editor-architecture.md) | 上游集成方式、功能补丁、交互规则与验收要求 |
| [变更日志](CHANGELOG.md) | 各版本的新增功能、调整与问题修复记录 |

## 常见问题

- **如何切换账户？**
  点击侧栏底部的「切换用户」，即可选择已记住的账号或登录其他账号。如果当前账号启用了本机锁定，请先点击「锁定」，再从锁屏页切换。
- **忘记主密码或恢复密钥怎么办？**
  忘记主密码时可通过恢复密钥重置。若仍能用已绑定的通行密钥或已记住的设备解锁笔记，可以先将内容导出备份。
- **状态栏一直显示「同步中」怎么办？**
  本地编辑会优先保存在浏览器中，不会因网络阻塞。请先确认网络连接正常，再检查服务端 `/api/health` 状态以及反向代理是否正确关闭了 `/api/sync/events` 的缓冲。
- **如何查看保存和同步错误的详情？**
  在「设置 → 诊断日志」查看本机记录。需要协助时，可复制单条诊断信息或导出日志。有请求号时，运维人员可以在服务端核对对应请求。见[结构化日志](docs/deployment.md#结构化日志)。
- **附件上传被拒绝怎么办？**
  客户端限制单张图片不超过 25 MiB，服务端上限由 `MAX_ATTACHMENT_SIZE_MB` 控制。同时仅支持常见栅格图片格式（拒绝 SVG），且受用户存储配额限制。
- **如何在笔记中显示外部图片？**
  直接在 Markdown 中使用 HTTPS 链接（如 `![说明](https://example.com/image.png)`）即可在渲染界面和只读视图中加载。外部图片由浏览器直连获取，不经过服务器代理，也不受端到端加密和离线缓存保护，详情见[外部图片显示](docs/system-design.md#外部图片显示)。
- **离线时为什么无法登录？**
  只有在当前设备勾选过「记住设备」的账号才能离线打开本地保险库（启用了 PIN 时需先输入 PIN）；未记住的设备必须联网验证身份。
- **版本更新后界面显示异常怎么办？**
  先确认最新编辑已在本地保存，然后刷新页面；iOS 主屏幕安装的应用有时需要重新添加到主屏幕，操作前请先完成同步并做好备份。

## 许可证与致谢

Mint Notes 基于 [MIT 许可证](LICENSE) 开源。

本项目使用并感谢以下开源项目（完整许可文本见 [`public/THIRD_PARTY_NOTICES.txt`](public/THIRD_PARTY_NOTICES.txt)）：

- [typora-web](https://github.com/Yuyz0112/typora-web) — Markdown 编辑器核心（MIT）
- [KaTeX](https://katex.org/) — 本地数学公式渲染（MIT）
- [Mermaid](https://mermaid.js.org/) — 本地流程图与图表渲染（MIT）
- [highlight.js](https://highlightjs.org/) — 本地代码语法高亮（BSD 3-Clause）
- [shadcn/ui](https://ui.shadcn.com/) — 界面基础组件（MIT）
- [Lucide React](https://lucide.dev/) — 界面图标（ISC，部分源自 Feather 为 MIT）
