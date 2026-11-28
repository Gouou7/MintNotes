# Mint Notes

<p align="center">
  <img src="public/icon.svg" alt="Mint Notes" width="128" height="128">
</p>

Mint Notes 是一款自托管的轻量 Markdown 笔记应用，支持多用户、PWA 离线编辑和跨设备同步。

## 主要能力

- **Markdown 编辑**：支持实时编辑与源码显示，“显示源码”和“只读”开关可独立切换，并记住当前设备的统一偏好；基于 Typora-web，支持 GFM、代码高亮与复制、脚注、注释、数学公式、Mermaid、WikiLink、Callout、YAML Front Matter 与 HTTPS 外部图片。
- **笔记整理**：文件夹、多关键词搜索、快速切换（`Ctrl/⌘ + K`）、快捷键（按 `?` 或在「设置 → 通用」中查看）、排序、固定、保护笔记、回收站、加密历史（支持保留版本）与图片附件。
- **本地优先**：内容先加密写入浏览器的 IndexedDB，已下载的正文可离线使用，恢复网络后后台同步；点击底栏状态可查看同步详情与手动重试。
- **长文同步**：长笔记复用未变化的加密内容块；并发修改保留冲突副本，设置中可重试或导出保留的恢复原稿。
- **账户与恢复**：支持多用户、PWA 账号切换、恢复密钥和记住设备。各账号可以单独设置本机 PIN。
- **应用连接**：在已解锁客户端创建仅显示一次、可撤销或到期的独立应用密钥，连接 OpenClaw；插件支持离线读取、在线编辑与现有附件读取。
- **数据迁移**：导入、导出 Markdown 与 ZIP，保留目录结构和附件；重名自动编号，缺失图片等问题在导入结果中列出。

新设备优先同步列表和正在打开的正文。笔记同步默认为「仅需要时同步」，也可选择在空闲时同步指定数量的近期笔记或同步全部。存储设置还可管理用量、历史、回收站及笔记迁移。管理员可逐用户设置总配额，用户可自行调整历史预算。服务器配额与浏览器本地存储状态分别展示。

## Docker 快速开始

生产部署需要 Docker Engine、Docker Compose v2、HTTPS 域名和反向代理。

```bash
cp .env.example .env
mkdir -p notes-data
docker compose config
docker compose up --build -d
docker compose ps
```

`.env` 默认值适用于标准 HTTPS 反向代理方案，通常无需修改；Linux 用户应让 `PUID`、`PGID` 与 `notes-data` 目录的所有者一致。Compose 默认只在主机的 `127.0.0.1:8787` 监听，请按[反向代理示例](deploy/nginx.conf.example)配置域名和证书，通过 HTTPS 对外提供服务。

首次打开站点时创建的账户即为管理员，恢复密钥只显示一次，请立即保存；参数含义、升级与恢复流程见[部署指南](docs/deployment.md)。

## 数据安全提示

- **恢复密钥**：保存到密码管理器或受保护的离线位置；忘记主密码且没有恢复密钥时，无法恢复保险库。
- **导出与备份**：导出结果是明文，应保存到可信或另行加密的位置；服务器备份方法见[部署指南](docs/deployment.md#备份)。
- **本地数据**：锁定保留本地密文与待同步更改；登出会删除当前账户的浏览器数据，清除站点数据也可能丢失尚未同步的唯一副本。出现本地保存失败警告时，不要关闭保险库或清除数据。
- **应用密钥**：连接软件获得整个保险库的解密能力，请仅授权可信软件；撤销不能清除软件已保存的数据。
- **历史与空间**：自动历史轮转，手动快照默认保留；整篇笔记永久清除会删除包括保留版本在内的全部历史与附件。正文旧块暂不自动回收，继续计入配额。旧同步客户端须升级至 v3，部署前请阅读[升级说明](docs/deployment.md#恢复与升级)。
- **应用更新**：激活 PWA 新版本前，先确认最新编辑已保存到本地。

## 技术概览

- 客户端：React、TypeScript、Vite、ProseMirror、Dexie／IndexedDB
- 服务端：Fastify、SQLite
- 内容处理：Typora-web／MarkdownIt、KaTeX、Mermaid、highlight.js
- 部署与浏览器：Docker Compose 单容器、非 root 运行；需支持 Web Crypto 与 IndexedDB，提供移动布局与 PWA 安装支持；iPhone／iPad 的输入法、软键盘、安全区域与触摸交互按[编辑器验收要求](docs/editor-architecture.md#验收)进行实机验证

## 本地开发

需要 [`.nvmrc`](.nvmrc) 指定的 Node.js 24 LTS，以及 `package.json#packageManager` 指定的 pnpm 版本（当前为 11.9.0）。Windows、macOS 和 CI 使用同一 Node.js 补丁版本。环境切换与依赖安装要求见[部署指南](docs/deployment.md#pnpm-部署)。

```bash
pnpm install
pnpm dev
```

编辑器开发和构建会自动校验上游快照并应用本地补丁，生成目录无需手动维护；维护方式见[补丁说明](src/editor/patches/README.md)，行为约束见[编辑器架构](docs/editor-architecture.md)。实时编辑遵循上游的 Markdown 序列化行为，编辑后可能发生等价格式变化，跨源码／渲染界面不共享撤销历史。

Vite 默认运行在 `http://localhost:5173`，并将 `/api` 转发到 `http://127.0.0.1:8787` 的 Fastify 服务。常用检查命令为 `pnpm typecheck`、`pnpm test` 与 `pnpm build`；`pnpm test:crypto-worker`、`pnpm test:smoke` 分别检查加密 Worker 与 API，运行前需重新构建。

## 文档

| 文档 | 内容 |
| --- | --- |
| [开发指南](docs/development.md) | 本地开发环境、常用命令与常见排障 |
| [部署指南](docs/deployment.md) | 部署、配置、备份、恢复、升级与发布 |
| [系统设计](docs/system-design.md) | 已采纳的系统架构、数据流、安全边界与设计约束 |
| [应用接口适配](docs/application-connections.md) | 应用连接流程、密文 API、通用客户端与 OpenClaw 插件接入 |
| [编辑器架构](docs/editor-architecture.md) | Markdown 编辑器的设计原则与验收要求 |
| [变更日志](CHANGELOG.md) | 未发布与已发布版本的新增、调整和修复 |

问题与建议请提交到 [GitHub Issues](https://github.com/Gouou7/MintNotes/issues)。

## 常见问题

- **切换账户**：点击侧栏底部的「切换用户」，可在列表中选择已记住的账号或登录其他账号。如果已启用本机 PIN，先点击侧栏的「锁定」，再从锁屏切换。记住设备后，下次启动可恢复该账号。

- **忘记主密码或恢复密钥**：可在已解锁的客户端重新设置恢复密钥，主密码可使用恢复密钥进行找回。若恢复密钥也丢失，则数据无法恢复。
- **一直显示同步中**：本地保存不等待网络；先确认设备在线，再检查服务器健康检查与反向代理的服务器发送事件（SSE）配置。
- **更新后界面异常**：先确认编辑已保存，再刷新页面；iOS 主屏幕应用可能需要重新添加，操作前先同步并导出。
- **附件上传被拒绝**：客户端单图上限为 25 MiB，服务端上限由 `MAX_ATTACHMENT_SIZE_MB` 决定；图片格式与用户配额同样受限。
- **显示外部图片**：在正文中写入 `![图片说明](https://example.com/image.png)`，渲染界面会显示图片，包括只读状态；需要图片站点允许外部加载，离线可用性与隐私边界见[系统设计](docs/system-design.md#外部图片显示)。
- **离线无法登录**：已记住设备可离线打开本地保险库（有 PIN 时先解锁），未记住的设备必须联网验证。

## 许可证

Mint Notes 采用 [MIT 许可证](LICENSE)。

## 致谢

- [typora-web](https://github.com/Yuyz0112/typora-web)：编辑器核心的上游项目，采用 MIT 许可证。
- [KaTeX](https://katex.org/)：用于渲染数学公式，采用 MIT 许可证。
- [Mermaid](https://mermaid.js.org/)：用于渲染图表，采用 MIT 许可证。
- [highlight.js](https://highlightjs.org/)：用于本地代码语法高亮，采用 BSD 3-Clause 许可证。
- [shadcn/ui](https://ui.shadcn.com/) 提供界面组件，采用 MIT 许可证。
- [Lucide React](https://lucide.dev/)：用于界面图标，采用 ISC 许可证；其中部分源自 Feather 的图标采用 MIT 许可证。

完整的许可文本见[第三方许可声明](public/THIRD_PARTY_NOTICES.txt)，并随发布包一同提供。
