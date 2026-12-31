# AGENTS.md

## 项目

Mint Notes 是一款可自托管、跨平台的端到端加密多用户 Markdown 笔记应用，客户端为轻量 PWA 并支持离线编辑。React／TypeScript 客户端负责编辑、加密与 IndexedDB 持久化；Fastify／SQLite 服务端负责认证、密文同步、历史与附件存储。

## 仓库结构

| 位置 | 职责 |
| --- | --- |
| `src/App.tsx`、`src/features/session/` | 应用入口、认证、设备解锁与会话生命周期 |
| `src/features/vault/` | 保险库工作区、视图、保存队列、同步与历史控制器 |
| `src/features/` | 文件树与排序、附件、导入导出、历史、应用连接等领域逻辑与界面 |
| `src/editor/engine.ts` | 产品访问生成引擎的唯一受限控制器入口 |
| `src/editor/product/` | 编辑器产品集成、只读展示、Front Matter、派生展示与相邻测试 |
| `src/editor/tests/`、`src/editor/types/` | 引擎回归测试与上游类型声明 |
| `src/editor/typora-web/` | 只读原始上游快照、测试与许可（勿修改） |
| `src/editor/patches/` | 按功能归档的补丁、新增模块与 `series.json` 应用清单 |
| `src/crypto/`、`src/storage/`、`src/api.ts` | 加密 Worker 及调用入口、Dexie 存储、HTTP 接口 |
| `src/components/`、`src/i18n/`、`src/styles.css` | 公共控件、三语翻译、全局样式与共享材质 |
| `server/` | 服务组合、领域路由、认证、SQLite、日志、维护与备份 |
| `packages/application-client/` | 通用密文协议、加密与 Node 缓存客户端，供本体与外部适配器复用 |
| `scripts/`、`.github/workflows/` | 集成检查、版本校验与多平台镜像发布 |
| `Dockerfile`、`docker-compose.yml`、`deploy/`、`.env.example`、`.env.en.example` | 容器、反向代理示例与中英文配置模板 |
| `public/` | 随应用发布的静态资源与第三方许可声明 |
| `docs/` | 系统设计、编辑器原则、应用接口适配、部署与开发文档 |

- 上游可运行源码生成于忽略目录 `.generated/typora-web/`，**不要直接修改生成树或原始上游**。原始上游与补丁目录不参与常规 TypeScript 检查与 Mint 测试收集，运行引擎通过生成代码接受类型检查。
- 单元测试与实现相邻（`*.test.ts`／`*.test.tsx`）；编辑器引擎回归测试位于 `src/editor/tests/`，浏览器验收位于 `tests/editor/browser/`。
- `dist/`、`server-dist/` 为构建产物；`data/`、`notes-data/`、`backups/` 为运行数据，不作为源码维护或提交。

## 开发与命令

- **仓库边界**：`MintNotes-MCP` 与 `MintNotesOpenClaw` 均为独立仓库，不属于本仓库修改或验收范围。协议变更时更新 [docs/application-connections.md](docs/application-connections.md)，不将独立适配器的联调作为本体变更前置条件。
- **工具链版本**：使用 `.nvmrc` 指定的 Node.js 24 LTS 与 `package.json#packageManager` 指定的 pnpm，锁文件仅保留 `pnpm-lock.yaml`。升级 Node.js 时同步更新 `.nvmrc`、两个包的 `engines.node` 及 `Dockerfile` 默认版本。
- **本地约定**：开发端口默认 Vite `5173`、API `8787`（Vite 代理 `/api`），开发库位于 `data/notes.sqlite`。`pnpm dev`／`pnpm dev:server` 会经 `scripts/dev-log-env.mjs` 从 `.env` 读取 `LOG_LEVEL`、`LOG_FORMAT` 与 `TOTP_ENCRYPTION_KEY`（命令行环境变量优先）。当前**没有**独立的 `pnpm lint` 或 `pnpm format` 脚本。
- **发布版本**：取自稳定 Git 标签 `vMAJOR.MINOR.PATCH`（经 `pnpm release:version` / `scripts/release-version.mjs` 注入 `APP_VERSION`）。不要改动 `package.json` 的 `0.0.0`，也不要移动已公开标签；流程见[开发指南](docs/development.md#发布与镜像构建)。

| 命令 | 用途 |
| --- | --- |
| `pnpm install` | 安装依赖；CI／发布使用 `pnpm --filter mint-notes... install --frozen-lockfile` |
| `pnpm dev` | 同时启动 Vite 与 Fastify（可拆用 `pnpm dev:web`／`pnpm dev:server`） |
| `pnpm typecheck` | 构建共享客户端、准备编辑器并检查客户端、服务端与浏览器夹具类型 |
| `pnpm test` | 运行 Mint Vitest 单元测试（默认单工作进程） |
| `pnpm exec vitest run <路径...>` | 定向运行单个或多个测试文件 |
| `pnpm build` | 构建共享客户端、前端与服务端（可拆用 `pnpm build:client`／`build:web`／`build:server`） |
| `pnpm start` | 运行已构建的服务端 |
| `pnpm test:crypto-worker` | 构建后验证加密 Worker |
| `pnpm test:smoke` | 构建后验证 API 与 SQLite（临时库、端口 `8790`） |
| `pnpm test:storage-browser` | 构建后验证存储、历史与回收站浏览器流程（临时数据、端口 `8791`） |
| `pnpm prepare:editor` | 离线校验上游快照并严格应用本地补丁 |
| `pnpm test:upstream`／`pnpm test:patched-upstream` | 分别运行原始与补丁后的完整上游测试 |
| `pnpm test:editor-browser` | 构建夹具并运行 Chromium／Firefox／WebKit 编辑器验收 |
| `pnpm storage:maintenance` | 构建后执行备份轮转、停机恢复、epoch 轮换与压缩（参数见部署指南） |
| `pnpm backup` | 构建后对 SQLite 执行在线备份 |

## 文档路由

按任务先读对应文档；同一事实只在一处详述，其他文档用摘要和链接引用：

| 任务 | 文档与维护要求 |
| --- | --- |
| 产品概述、功能摘要、快速开始与风险提示 | [README.md](README.md)，入口或能力变化时更新 |
| 持久化、同步、加密、认证、隔离、CSP、元数据边界、界面布局／材质／列表样式／文字选择与文案规范 | 先读 [docs/system-design.md](docs/system-design.md)，修改设计约束须先获用户许可 |
| 编辑器行为、显示、交互、补丁边界与验收 | 先读 [docs/editor-architecture.md](docs/editor-architecture.md)，修改设计约束须先获用户许可；补丁操作见 [src/editor/patches/README.md](src/editor/patches/README.md) |
| 应用连接协议、密文 API 与共享客户端 | 更新 [docs/application-connections.md](docs/application-connections.md) |
| Docker、pnpm 部署、配置、反代、日志、备份、恢复与升级 | 更新 [docs/deployment.md](docs/deployment.md)，并核对中英文配置模板、`docker-compose.yml`、`deploy/nginx.conf.example` |
| 本地开发、常用命令、环境排障与版本镜像发布 | 更新 [docs/development.md](docs/development.md) |
| 版本新增、调整与修复 | [CHANGELOG.md](CHANGELOG.md)，代码改动即时更新「未发布」；发布标签须补齐带日期记录 |

- **中英文文档同步**：修改 `README.md` 或 `docs/` 下任意文档时，必须同步更新对应的英文版（`README.en.md` / `docs/*.en.md`），保持结构、事实、命令、链接与锚点语义一致；新增 `docs/` 文档时须同时提供中英文版本并在两侧导航补全。`AGENTS.md` 与 `CHANGELOG.md` 仅维护中文版本。
- 每次更新环境变量示例时，同时维护中文 [`.env.example`](.env.example) 与英文 [`.env.en.example`](.env.en.example)。两份模板的变量名、顺序、示例值和注释状态须一致，说明须语义等同。
- 纯文档整理不记入 `CHANGELOG.md`；普通修复遵循现有规范，不向指导性文档逐条追加修复流水。
- 原则与现有实现冲突时，暂停并先询问用户。

## 模块边界

- **组合与领域分离**：`src/App.tsx`、`src/features/vault/VaultApp.tsx`、`src/features/vault/VaultWorkspace.tsx`、`server/index.ts`、`server/app.ts`、`server/routes.ts` 仅负责组合与生命周期，不放领域算法。
- **数据访问与路由位置**：工作区控制器在 `src/features/vault/useWorkspaceControllers.ts` 装配并通过 `WorkspaceControllersContext` 提供，生命周期由 `useWorkspaceLifecycle` 管理；视图只通过 Hook／控制器访问数据，不直接调用 Dexie、加密 Worker 或同步 API。全局快捷键注册于 `src/features/vault/useWorkspaceShortcuts.ts`；账户凭据与认证流程分别位于 `useAccountCredentials`、`useAuthFlow`；服务端认证与账户路由分别位于 `server/auth/routes.ts`、`server/account/routes.ts`。
- **编辑器隔离**：优先使用上游 `FeatureSpec` 与插件；ProseMirror 类型与视图访问仅限引擎、补丁和引擎测试内部，业务组件通过 `src/editor/engine.ts` 接入，不另建解析或只读渲染链。补丁按功能建语义目录并在 `series.json` 显式声明顺序，准备脚本失败时人工核对、不模糊合并；引入或更新第三方代码时同步核对 `public/THIRD_PARTY_NOTICES.txt`。
- **国际化与图标**：新增用户可见文案使用 `src/i18n/index.tsx` 的消息键并补齐英文、简体中文、繁体中文（文案与样式规范见 [docs/system-design.md](docs/system-design.md#工作区与界面)）。图标显式导入 `lucide-react` 并通过 `AppIcon` 渲染，不用 Emoji、字体或 CDN 图标，纯图标按钮提供可翻译的可访问名称。

## 红线与隐式约束

以下为极易踩坑的核心约束，完整规范见 [docs/system-design.md](docs/system-design.md) 与 [docs/editor-architecture.md](docs/editor-architecture.md)：

- **正文与展示分离**：完整 Markdown 是唯一逻辑正文；视图／只读切换、局部语法显隐与异步渲染不得触发保存、同步或内容撤销记录；异步附件插入必须绑定文档身份与可失效位置书签。
- **本地保存不等网络**：写入严格按「内存 → 加密 → 原子落库（IndexedDB 对象 + 发件箱）→ 后台上传」执行，同用户同对象串行；旧异步结果或上传回执不得覆盖新编辑或删掉较新发件箱条目。
- **同步、冲突与清除不丢数据**：不按设备时钟裁决冲突（保留服务器版本，本地版本连同附件另存新 UUID 冲突副本）；拉取页须全部认证解密落库后才推进游标；附件先落库再插引用，上传先分块、再清单、后笔记，副本必须重新生成附件 UUID 与密钥；历史「保留版本」仅限单独清理历史，不阻止整篇笔记永久清除。
- **明文、认证与加密边界**：服务端与日志绝不接触明文正文、标题、标签、目录、保护笔记状态、历史内容、附件字节、主密码、密钥、Cookie 或完整 ID（复用 `server/logging.ts`）。所有数据查询必须从认证会话／应用凭据取 `user_id`。加密沿用现有 Worker 与 Web Crypto AES-GCM（全新随机 96 位 nonce + 完整 AAD），不自制原语；锁定清内存与 Blob URL，登出再删本地密文与设备凭据。
- **内容安全**：禁用原始 HTML、可执行嵌入、运行时 CDN 脚本、远程字体与 `unsafe-eval`；图片附件按文件签名校验栅格格式并拒绝 SVG（内置客户端上限 25 MiB）。
- **兼容协议不可随意改名**：`webmd-*` 存储、Cookie、标头、AAD、附件 URL 与导出标识属于兼容协议，无保留数据迁移不得随品牌名更名。`webmd-notes-v2` 数据库名与 Dexie 内部版本号不是一回事，不得自动删除 v2 前数据库。SQLite 保持 WAL，在线备份使用 `pnpm backup`，不得直接复制运行中数据库。
- **锁目录与部署配置约定**：数据目录锁 `.mint-notes.lock/` 为目录锁（服务进程与维护命令共用，见 `server/storageLock.ts`），不要按旧版普通文件方式删改。`docker-compose.yml` 默认拉取 `gouou7/mint-notes:latest`（源码本地构建为注释可选项），宿主机端口由 `HOST_PORT` 控制，不读取 `.env` 中的 `HOST`/`PORT`。

## 验证

按改动范围选择最小充分检查，不因改动涉及 TypeScript 默认跑全量测试。所有改动均须运行 `git diff --check`；涉及多类改动时合并去重。下表「全量检查」指 `pnpm typecheck` 与 `pnpm test`。

| 改动范围 | 必须完成的检查 |
| --- | --- |
| 仅文档 | 核对命令、路径、链接与事实；无需类型检查、测试或构建 |
| 仅文案、翻译值或样式（不改行为、类型、消息键或布局结构） | 核对三语文案或受影响样式；无需类型检查、测试或构建 |
| 局部 TypeScript 修复，影响明确且未触及下列关键路径 | `pnpm typecheck` 与受影响测试文件 |
| 跨模块行为、公共类型、共享协议、依赖或构建／测试配置 | 全量检查；影响构建产物时再运行 `pnpm build` |
| 持久化、同步、冲突、历史恢复、附件归属／引用、编辑器解析／序列化 | 全量检查 |
| 加密、Worker、附件加密 | 全量检查 → `pnpm build` → `pnpm test:crypto-worker` |
| 认证、API、SQLite、账户、配额、清除 | 全量检查 → `pnpm build` → `pnpm test:smoke` |
| 部署配置 | `docker compose config`，并核对部署文档与配置示例 |
| 重大编辑器、PWA、窗格、拖放、响应式 | 全量检查与 `pnpm build`，并检查受影响的桌面／平板／移动流程 |

- 定向测试覆盖修改行为及直接调用方，行为修复需补回归用例，影响不明时升级为全量检查。
- 编辑器定向测试前确保生成树已更新（`pnpm typecheck` 已含 `prepare:editor`）；改补丁时结合 `series.json` 选测，上游升级遵循 [src/editor/patches/README.md](src/editor/patches/README.md)。
- 同一代码已通过的检查不重复跑；不自动追加完整上游测试或全部浏览器矩阵。
- 测试、构建与浏览器验收顺序执行并保持单工作进程；结束后关闭本轮启动的浏览器与临时服务，不终止用户已有进程。发布遵循[开发指南](docs/development.md#发布与镜像构建)完整检查。
- 集成检查必须基于最新 `pnpm build` 产物；`test:smoke` 占用端口 `8790`，运行前确认空闲。Vitest 使用 `happy-dom`，无法替代真实浏览器中的选区、布局、输入法、触摸与 PWA 验证；交付时写明实际通过检查与剩余人工验证。

## 其他要求

- 每次对代码进行实质性改动后，在 `CHANGELOG.md` 的 Unreleased（或“未发布”）区记录变更：
  1. **只记录用户可感知的变化**：保留新功能、行为变更、问题修复、破坏性变更与重要性能优化；删除构建配置、CI/CD、日志/调试、重构、测试或纯内部实现细节。
  2. **合并同一功能的多次调整**：若 Unreleased 区已存在同一功能或同一问题的记录，直接更新或合并为最终效果，不追加重复或中间过程的条目。
  3. **保持简洁与去重**：按变化类型（如 `Added`、`Changed`、`Fixed`、`Removed`，或相应中文）归类，用面向用户/调用方的语言描述最终结果，不贴提交哈希或中间试错过程。
- `README.md` 与 `docs/*.md` 使用中文，对应 `README.en.md` 与 `docs/*.en.md` 使用英文并保持同步维护；`AGENTS.md`、`CHANGELOG.md` 与 `src/editor/patches/README.md` 仅维护中文版本。`public/THIRD_PARTY_NOTICES.txt` 的标题和说明必须使用英文，版权与许可文本保留上游原文，不得汉化。
- 除非重大改动，一般修复性改动无须使用“电脑操作”进行检查，按上表完成对应范围的检查，具体功能检查交由用户。
