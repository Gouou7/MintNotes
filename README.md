<div align="center">
  <img src="public/icon.svg" alt="Mint Notes" width="96" height="96" />
  <h1>Mint Notes</h1>
  <p><strong>自托管、跨平台的端到端加密 Markdown 笔记应用，轻量 PWA 客户端，支持离线编辑与多用户。</strong></p>

  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-00C387?style=flat-square" alt="License: MIT" /></a>
    <a href="https://hub.docker.com/r/gouou7/mint-notes"><img src="https://img.shields.io/docker/v/gouou7/mint-notes?style=flat-square&logo=docker&logoColor=white&label=Docker&color=2496ED" alt="Docker Hub" /></a>
    <a href=".nvmrc"><img src="https://img.shields.io/badge/Node.js-24%20LTS-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 24 LTS" /></a>
    <a href="docs/system-design.md#内容加密与密钥管理"><img src="https://img.shields.io/badge/Encryption-AES--256--GCM-0F766E?style=flat-square" alt="AES-256-GCM Encryption" /></a>
  </p>

  <p>
    <strong>简体中文</strong> · <a href="README.en.md">English</a>
  </p>

  <p>
    <a href="#界面预览">界面预览</a> ·
    <a href="#核心特性">核心特性</a> ·
    <a href="#快速开始">快速开始</a> ·
    <a href="#安全须知">安全须知</a> ·
    <a href="#文档导航">文档导航</a> ·
    <a href="https://github.com/Gouou7/MintNotes/issues">反馈问题</a>
  </p>
</div>

Mint Notes 采用单进程 Node.js 服务与 SQLite 存储，无需 Redis、对象存储或外部搜索服务即可自托管部署。桌面与移动设备通过浏览器或轻量 PWA 即可访问并离线编辑，所有内容在客户端加密后再同步至服务器。

## 界面预览

<table>
  <thead>
    <tr>
      <th width="50%" align="center">桌面端 · 浅色主题（代码、公式与历史版本）</th>
      <th width="50%" align="center">桌面端 · 深色主题（Markdown 渲染与大纲）</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td width="50%" align="center"><img src="docs/images/desktop-light.png" alt="桌面端浅色主题" /></td>
      <td width="50%" align="center"><img src="docs/images/desktop-dark.png" alt="桌面端深色主题" /></td>
    </tr>
  </tbody>
</table>

<table>
  <thead>
    <tr>
      <th width="50%" align="center">移动端 · 浅色主题（目录树与搜索）</th>
      <th width="50%" align="center">移动端 · 深色主题（代码与公式阅读）</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td width="50%" align="center"><img src="docs/images/mobile-light.png" alt="移动端浅色主题" width="260" /></td>
      <td width="50%" align="center"><img src="docs/images/mobile-dark.png" alt="移动端深色主题" width="260" /></td>
    </tr>
  </tbody>
</table>

## 核心特性

- **Markdown 格式**：基于 [typora-web](https://github.com/Yuyz0112/typora-web)，提供实时渲染、源码视图与只读模式，支持代码高亮、KaTeX 公式、Mermaid 图表、Callout、脚注、WikiLink、YAML Front Matter 与 HTTPS 外部图片。
- **端到端加密**：笔记、目录、标签、历史版本与图片附件均在浏览器本地使用 AES-256-GCM 加密后同步，服务器仅存密文与必要元数据。
- **通行密钥与 TOTP 两步验证**：支持通行密钥（Passkey）与主密码＋TOTP 两步验证登录，配合可选账户恢复密钥与本机锁定（通行密钥 / PIN）保障账户安全。
- **多用户支持**：支持多用户独立加密空间与可配置存储配额，提供管理员激活码邀请、记住设备与多账号快速切换。
- **导入导出**：支持 Markdown 与 ZIP 格式完整导入导出，保留多级目录结构与图片附件，方便备份与迁移。
- **应用连接**：可在客户端签发一次性独立应用密钥，按只读／读写权限与有效期接入 [MintNotes-MCP](https://github.com/Gouou7/MintNotes-MCP) 等外部工具，详见[应用接口适配](docs/application-connections.md)。

## 快速开始

生产环境建议使用 **Docker Engine + Docker Compose v2**，并在前置配置 **HTTPS 反向代理**（如 Nginx、Caddy）。

### 1. 启动服务

`docker-compose.yml` 默认拉取 Docker Hub 多平台镜像 `gouou7/mint-notes:latest`（支持 `linux/amd64` / `linux/arm64`，也可按需固定为具体版本标签）：

```bash
cp .env.example .env
mkdir -p notes-data
docker compose up -d
curl http://127.0.0.1:8787/api/health
```

健康检查预期返回 `{"ok":true}`。

> [!NOTE]
> - `.env` 默认值已适配标准 HTTPS 反向代理，通常无需修改。
> - Linux 主机请确保 `.env` 中的 `PUID` 和 `PGID` 与 `./notes-data` 目录所有者一致（不要设为 `0`）。
> - 容器默认仅绑定在 `127.0.0.1:8787`，请勿将 HTTP 端口直接暴露到公网。

### 2. 配置 HTTPS 反向代理

参考 [`deploy/nginx.conf.example`](deploy/nginx.conf.example) 为域名配置 TLS 证书并将流量转发至 `127.0.0.1:8787`。请确保为 `/api/sync/events` 关闭代理缓冲以支持实时同步推送。

### 3. 初始化管理员账户

通过 HTTPS 域名首次访问站点，创建的第一个账户将自动成为管理员。注册后可按引导开启两步验证（TOTP）并添加通行密钥（均可跳过）；账户恢复密钥默认未启用，建议登录后在「设置 → 账户与安全」中主动添加并离线保管。

如需从源码本地构建镜像、使用 `pnpm` 主机部署、查看环境变量说明、备份恢复或升级步骤，请阅读[部署指南](docs/deployment.md)；本地开发请参阅[开发指南](docs/development.md)。

## 安全须知

- **保管恢复密钥与登录凭据**：服务器无法解密你的笔记。若丢失全部日常登录方式且未配置恢复密钥，已加密数据将无法找回。启用通行密钥与两步验证的部署要求见[配置注意事项](docs/deployment.md#配置注意事项)。
- **导出文件为明文**：导出的 Markdown / ZIP 不再受端到端加密保护，请存放在可信设备或另行加密；服务器密文备份方法见[备份说明](docs/deployment.md#备份)。
- **区分「锁定」与「登出」**：「锁定」仅清除内存密钥与明文，保留本地密文和待同步队列；「登出」或清除站点数据会删除本地尚未同步的内容。
- **谨慎授权应用连接**：应用密钥具备整个保险库的解密能力，请仅授权给可信工具；撤销连接不会删除对方已保存的本地副本。

## 技术栈

| 层级 | 核心技术 |
| --- | --- |
| 客户端 | React、TypeScript、Vite、ProseMirror、Dexie（IndexedDB）、PWA |
| 服务端 | Fastify、SQLite（`better-sqlite3`，WAL 模式） |
| 编辑器与渲染 | typora-web / MarkdownIt、KaTeX、Mermaid、highlight.js |
| 运行环境 | 单容器非 root 运行（Node.js 24 LTS）；现代浏览器（Web Crypto + IndexedDB） |

## 文档导航

| 文档 | 说明 |
| --- | --- |
| [部署指南](docs/deployment.md) | Docker Compose 与 pnpm 部署、环境变量、反向代理、日志、备份与升级 |
| [开发指南](docs/development.md) | 本地开发环境、常用命令、排障与版本镜像发布 |
| [应用接口适配](docs/application-connections.md) | 应用连接流程、密文 API、双向版本协商与客户端调用规范 |
| [系统设计](docs/system-design.md) | 架构划分、端到端加密边界、同步机制、配额与安全约束 |
| [编辑器架构](docs/editor-architecture.md) | 上游集成方式、功能补丁、交互规则与验收要求 |
| [变更日志](CHANGELOG.md) | 各版本的新增功能、调整与问题修复记录 |

## 常见问题

<details>
<summary>如何切换账户？</summary>

点击侧栏底部的「切换用户」，即可选择已记住的账号或登录其他账号。如果当前账号启用了本机锁定，请先点击「锁定」，再从锁屏页切换。

</details>

<details>
<summary>忘记主密码或恢复密钥怎么办？</summary>

忘记主密码时可通过恢复密钥重置账户；若仍能用已绑定的通行密钥或已记住的设备解锁笔记，请先将内容导出备份。

</details>

<details>
<summary>状态栏一直显示「同步中」或出现异常怎么办？</summary>

本地编辑会优先保存在浏览器中，不会因网络阻塞。请先确认网络连接正常、`/api/health` 返回正常且反向代理已关闭 `/api/sync/events` 的缓冲。如需排查详情，可在「设置 → 诊断日志」查看或导出记录，并凭请求号核对[结构化日志](docs/deployment.md#结构化日志)。

</details>

<details>
<summary>附件上传有什么限制？外部图片如何显示？</summary>

客户端限制单张图片不超过 25 MiB（服务端上限由 `MAX_ATTACHMENT_SIZE_MB` 控制），仅支持常见栅格图片格式并拒绝 SVG。外部 HTTPS 图片（`![说明](https://example.com/image.png)`）由浏览器直连加载，不经过服务器代理，也不受端到端加密与离线缓存保护，详见[外部图片显示](docs/system-design.md#外部图片显示)。

</details>

<details>
<summary>离线时为什么无法登录？版本更新后显示异常怎么办？</summary>

只有在当前设备勾选过「记住设备」的账号才能离线打开本地保险库（启用了 PIN 时需先输入 PIN）。更新后若界面异常，请先确认最新编辑已在本地保存，再刷新页面；iOS 主屏幕应用如需重新添加，操作前请先完成同步与备份。

</details>

## 贡献

欢迎任何形式的贡献！

- 发现 Bug 或新功能建议：提交 [Issue](https://github.com/gouou7/MintNotes/issues)。
- 贡献代码：Fork 本仓库，修改后提交 PR（非常需要大佬带飞）。

## 开源许可与致谢

Mint Notes 基于 [MIT 许可证](LICENSE) 开源。完整第三方许可文本见 [`public/THIRD_PARTY_NOTICES.txt`](public/THIRD_PARTY_NOTICES.txt)。

本项目使用了以下开源项目，特此致谢：
- [typora-web](https://github.com/Yuyz0112/typora-web)（MIT）
- [KaTeX](https://katex.org/)（MIT）
- [Mermaid](https://mermaid.js.org/)（MIT）
- [highlight.js](https://highlightjs.org/)（BSD 3-Clause）
- [shadcn/ui](https://ui.shadcn.com/)（MIT）
- [Lucide React](https://lucide.dev/)（ISC）。
