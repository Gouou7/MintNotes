# AGENTS.md

## 项目

Mint Notes 是一款可自托管的多用户 Markdown 笔记 PWA，采用本地优先、端到端加密架构。React／TypeScript 客户端负责编辑、加密和 IndexedDB 持久化；Fastify／SQLite 服务端负责认证、密文同步、历史与附件存储。

## 仓库结构

| 位置 | 职责 |
| --- | --- |
| `src/App.tsx`、`src/features/session/` | 应用入口、认证、设备解锁与会话生命周期 |
| `src/features/vault/` | 保险库工作区、视图、保存队列、同步与历史控制器 |
| `src/features/` | 树与排序、附件、导入导出、历史等领域逻辑及功能界面 |
| `src/editor/engine.ts` | 产品访问生成引擎的受限控制器入口 |
| `src/editor/product/` | 编辑器产品集成、只读展示、Front Matter 与派生展示及相邻测试 |
| `src/editor/tests/`、`src/editor/types/` | 引擎回归测试与上游类型声明 |
| `src/editor/typora-web/` | 不修改的原始上游快照、测试与许可 |
| `src/editor/patches/` | 按功能归档的补丁、新增模块与应用清单 |
| `src/crypto/`、`src/storage/`、`src/api.ts` | 加密 Worker 及调用入口、Dexie 存储、HTTP 接口 |
| `src/components/`、`src/i18n/`、`src/styles.css` | 公共控件、界面翻译、应用样式 |
| `server/` | 服务组合、领域路由、认证、SQLite、日志、维护与备份 |
| `packages/application-client/` | 通用密文协议、加密与 Node 缓存客户端；供本体与外部应用适配器复用 |
| `scripts/`、`.github/workflows/` | 集成检查、版本校验与镜像发布 |
| `Dockerfile`、`docker-compose.yml`、`deploy/`、`.env.example` | 容器、反向代理示例与配置模板 |
| `public/` | 随应用发布的静态资源与第三方许可声明 |
| `docs/` | 系统设计、编辑器原则与自托管文档 |

上游可运行源码生成于忽略的 `.generated/typora-web/`；不要直接修改生成树或原始上游。原始上游和补丁目录是维护素材，从常规 TypeScript 检查和 Mint 测试收集中排除；运行引擎的类型检查通过生成代码完成。测试与实现相邻，命名为 `*.test.ts`／`*.test.tsx`；编辑器引擎回归测试集中于 `src/editor/tests/`，原始上游测试与 specs 位于 `src/editor/typora-web/`，浏览器验收位于 `tests/editor/browser/`。`dist/`、`server-dist/` 是构建产物；`data/`、`notes-data/`、`backups/` 是运行数据，不作为源码维护或提交。

## 开发与命令

`MintNotesOpenClaw` 是独立项目，不属于本仓库的修改或验收范围。本仓库维护本体、共享客户端及应用适配说明；协议变化时更新说明，不将独立适配器的搜索、修改或联调作为本体功能变更的前置条件。

使用 `.nvmrc` 指定的 Node.js 24 LTS 和 `package.json#packageManager` 指定的 pnpm 版本，依赖锁定在 `pnpm-lock.yaml`。升级 Node.js 时同步更新 `.nvmrc`、两个包的 `engines.node` 和 Dockerfile 默认版本；CI 从 `.nvmrc` 读取并传给镜像构建。不要引入其他包管理器的锁文件。

| 命令 | 用途 |
| --- | --- |
| `pnpm install` | 安装开发依赖；CI／发布使用 `pnpm install --frozen-lockfile` |
| `pnpm dev` | 同时启动 Vite 与 Fastify；也可用 `pnpm dev:web`／`pnpm dev:server` 分别启动 |
| `pnpm typecheck` | 检查客户端、服务端与浏览器验收夹具的 TypeScript |
| `pnpm test` | 运行 Mint Vitest 测试，默认单工作进程 |
| `pnpm test:upstream`／`pnpm test:patched-upstream` | 分别验证原始与生成的完整上游测试 |
| `pnpm prepare:editor` | 离线校验上游并应用严格补丁 |
| `pnpm test:editor-browser` | 构建夹具并运行 Chromium／Firefox／WebKit 验收 |
| `pnpm exec vitest run src/editor/tests/engine.test.ts` | 定向运行单个测试文件；按任务替换路径 |
| `pnpm build:client` | 构建共享客户端；OpenClaw 插件在独立的 `MintNotesOpenClaw` 仓库维护 |
| `pnpm build` | 构建客户端与服务端；也可用 `pnpm build:web`／`pnpm build:server` 分别构建 |
| `pnpm start` | 运行已构建的服务端 |
| `pnpm test:storage-browser` | 构建后验证桌面与窄屏的历史、回收和清除流程，使用临时数据与端口 `8791` |
| `pnpm storage:maintenance` | 构建后预览或执行备份轮转、停机恢复、epoch轮换与压缩，参数见部署指南 |
| `pnpm backup` | 对已构建的服务端执行 SQLite 在线备份；构建后运行，输出路径与摘要 |

开发端口默认是 Vite `5173`、API `8787`，Vite 代理 `/api`。开发数据库位于 `data/notes.sqlite`，由服务启动时初始化。当前没有独立的 lint／format 脚本，不要假定 `pnpm lint` 或 `pnpm format` 可用。

发布版本取自稳定 Git 标签 `vMAJOR.MINOR.PATCH`，由 `scripts/release-version.mjs` 校验并通过 `APP_VERSION` 注入构建。不要把 `package.json` 的 `0.0.0` 改成发布版本，也不要移动已公开标签；完整流程见[部署指南](docs/deployment.md#发布镜像)。

## 文档路由

按任务读取相关文档，同一事实只在最合适的文档中完整说明，其他位置用摘要和链接引用：

| 任务 | 文档与维护要求 |
| --- | --- |
| 产品概述、功能摘要、快速开始、开发命令与必要风险提示 | [README.md](README.md)，入口、能力或开发流程变化时更新 |
| 持久化、同步、加密、认证、隔离、内容安全策略（CSP）、元数据边界 | 先读 [docs/system-design.md](docs/system-design.md)，修改须获允许 |
| 编辑器行为、显示、交互与验收 | 先读 [docs/editor-architecture.md](docs/editor-architecture.md)，修改须获允许 |
| Docker、pnpm、配置、代理、备份、恢复、升级、发布 | 更新 [docs/deployment.md](docs/deployment.md)，并检查 `.env.example`、`docker-compose.yml`、`deploy/nginx.conf.example` 等相关配置 |
| 版本新增、调整与修复 | [CHANGELOG.md](CHANGELOG.md)，代码修改时更新未发布记录；发布标签须有对应的带日期版本记录 |

- 每次更改代码后，即时更新 `CHANGELOG.md`，并按上述职责检查相关文档；纯文档整理不单独记录为版本功能变化。
- `docs/system-design.md` 和 `docs/editor-architecture.md` 是指导性文档，记录已采纳的设计及实现必须满足的约束。普通修复遵循现有规范，不逐条追加修复细节；确需改变或补充设计约束时，须先获得用户许可。
- 不再维护独立使用指南。规范按领域归入系统设计或编辑器架构；具体实现参数由代码和测试承载，属于产品承诺或安全边界的参数才写入规范。
- 原则与实现冲突时，暂停，先询问用户。

## 模块边界

- `src/App.tsx`、`src/features/vault/VaultApp.tsx`、`src/features/vault/VaultWorkspace.tsx`、`server/index.ts`、`server/app.ts`、`server/routes.ts` 只负责组合与生命周期，不放领域算法。
- 工作区控制器装配位于 `src/features/vault/useWorkspaceControllers.ts` 并通过 `WorkspaceControllersContext` 提供，生命周期由 `useWorkspaceLifecycle` 统一管理；账户凭据与认证流程分别由 `useAccountCredentials` 与 `useAuthFlow` 承载；服务端认证与账户路由分别位于 `server/auth/routes.ts` 与 `server/account/routes.ts`。
- 视图通过 Hook／控制器访问数据，不直接调用 Dexie、加密 Worker 或同步 API。全局快捷键注册于 `src/features/vault/useWorkspaceShortcuts.ts`。
- 编辑器优先采用上游 FeatureSpec 与插件；ProseMirror 类型及视图访问仅在引擎、补丁和引擎测试内部。业务组件通过 `src/editor/engine.ts` 的 Mint 控制器接入，不另建语法解析或只读渲染链。
- 上游和补丁的维护方式见 `src/editor/patches/README.md`。新功能使用独立的语义目录，将 `upstream.patch` 与新增模块放在一起；在 `series.json` 声明应用顺序、用途、依赖与测试，不依赖目录排序。准备脚本失败时人工核对，不模糊合并。引入或更新第三方代码时核对 `public/THIRD_PARTY_NOTICES.txt`。
- 新增界面文案使用 `src/i18n/index.tsx` 的消息键，补齐英文、简体中文、繁体中文。控件图标显式导入 `lucide-react` 并通过 `AppIcon` 渲染，不用 Emoji、字体或 CDN 图标替代；纯图标按钮提供可翻译的可访问名称。

## 设置列表样式

- 登录设备、应用连接、用户（含待激活账户）和回收站必须使用同一套共享列表样式，不按页面各自维护图标、行布局、文字层级和操作区样式。
- 每个条目使用无背板的单色线条图标，图标顶部与右侧标题顶部对齐。标题突出，时间、容量等辅助信息及状态标签更小、更浅，并随设备字号保持主次关系。
- 统一条目留白、分隔线及操作区对齐，兼容深浅主题、长标题、放大字号和窄屏换行。回收站仅额外保留树形缩进和展开控件，不另设一套条目外观。

## 界面文字选择

- 应用界面文字默认禁选。统一使用全局样式，覆盖工作区、设置说明、列表、状态信息和浮层，保留点击、拖放、焦点和键盘操作。
- 输入框、笔记正文、Markdown 源码、只读及历史预览正文保留原生文本选择和复制。激活码、密钥、导入错误详情等确需复制的内容须支持手动选择，新增同类内容时显式启用选择。

## 应用内文案

- 所有用户可见文字均适用，包括界面标签、设置说明、操作提示、状态、通知、错误信息和确认对话框。用直接的短句表达，每句传达一个主要信息。省略界面中已明确的信息和无实际指向的引导语。
- 使用规范、自然的现代汉语，保持中性、专业、友好的语气。按现代汉语习惯使用标点，短标签和简短提示通常省略句末标点，完整说明按需用句号。避免用连续标点、括号和分隔符串联多层信息。
- 从用户视角说明状态、操作结果和后果。文案必须符合触发条件，区分加载与恢复、本地保存与服务器同步、等待同步与正在同步。不要推断失败原因或承诺未经确认的结果。
- 异常提示应按已知情况说明数据是否已保存、是否会自动重试，以及用户能采取的下一步。使用可理解的产品提示，避免直接显示内部错误。涉及明文、丢失未同步数据或永久删除时，保留必要的风险说明。
- 同一功能、状态和操作使用一致的名称。英文、简体中文和繁体中文保持含义、数据状态和操作建议一致，句式和标点各自遵循相应语言的习惯。

## 不变量

- **正文只有一份**：完整 Markdown 是唯一持久化、历史、同步和导出的正文。实时编辑采用上游模型与序列化，允许等价格式变化；不得丢失内容、链接目标、附件引用或扩展语法。
- **展示不改正文**：显示方式与只读切换、局部语法显隐和异步渲染不触发保存、同步或内容撤销记录；异步插入使用文档身份和可失效的位置书签，具体验收遵守 [编辑器架构原则](docs/editor-architecture.md)。
- **本地保存不等网络**：顺序为内存 → 浏览器加密 → 原子写入 IndexedDB 对象与发件箱 → 后台上传。同一用户、同一对象的持久写入串行；旧异步结果或上传确认不能覆盖新编辑或删掉较新的发件箱条目。
- **同步可重试**：沿用服务器修订、持久游标、`baseRevision` 与幂等键。拉取页全部通过认证、解密并原子落库后才推进游标；Service Worker 与 SSE 只改善可用性，不承担正确性。
- **冲突与清理不丢数据**：不按设备时间决定冲突胜者；保留服务器版本，将本地版本连同附件保存为独立冲突副本。冲突、删除和清理不得静默移除唯一剩余修订；永久清除必须检查墓碑、目标待同步数据与附件归属。历史保护只限制单独清理历史，不阻止所属笔记整体永久清除。
- **附件先于引用**：附件密文持久化后才插入 Markdown 引用；同步先分块，再清单和所属笔记。一份附件只属于一篇笔记，复制、冲突或恢复为副本时生成新 UUID 与密钥。

## 安全与兼容

- **明文边界**：服务器不得收到明文标题、Markdown、标签、文件夹结构、笔记锁定状态、历史名称／内容、头像、附件名称／MIME／字节、主密码或解密密钥。允许的元数据以系统设计为准，不要把端到端加密描述为隐藏全部元数据。
- **认证与隔离**：所有用户对象、修订、变更、历史和附件查询从认证会话取得 `user_id`，不能接受请求指定所有者。生产使用 `Secure`、`HttpOnly`、`SameSite=Strict` Cookie 及 Origin 校验；服务器只存认证与会话凭据的哈希，端点标识不能单独认证。
- **加密与设备密钥**：沿用现有 Worker 与 Web Crypto，不实现新密码学原语。AES-GCM 每次使用全新随机 96 位 nonce，AAD 绑定用户、对象／附件、领域、版本及修订或分块位置。主密码、PIN 派生密钥、恢复密钥、已解锁密钥、笔记明文与 Blob URL 不进入应用持久存储、日志、URL 或服务器；本机解锁所需的不可导出设备 `CryptoKey` 与加密凭据按现有协议保存，不扩大此例外。应用连接允许用户将独立应用密钥交给可信软件的凭据 provider，但应用 SQLite 缓存不得持久化原密钥或明文；遵循系统设计的应用连接边界。
- **锁定与离线**：锁定清除解密内存与 Blob URL，保留密文和发件箱；登出还删除当前用户本地密文、发件箱及设备凭据。离线身份快照只允许本地路由，同一已记住端点经 `/api/auth/me` 验证前，禁用同步、SSE、远程附件、账户和管理请求。
- **内容安全**：禁用原始 HTML、可执行嵌入、运行时 CDN 脚本与远程字体。新增网络源、分析或嵌入前，审查系统设计中的数据边界与 CSP。图片附件按签名验证栅格格式，拒绝 SVG；内置客户端上限为 25 MiB。
- **日志**：复用 `server/logging.ts` 的结构化事件、安全错误与脱敏引用。不要直接记录请求／响应、原始 URL／查询、IP、用户名、完整 ID、标头、正文、凭据、密文、nonce 或附件字节。
- **兼容与数据维护**：`webmd-*` 存储、Cookie、标头、AAD、附件 URL 与导出标识符都是兼容协议，不随品牌名调整；更改须有保留数据的迁移。`webmd-notes-v2` 名称与 Dexie 内部版本号不是一回事，不得自动删除 v2 前数据库。SQLite 保持 WAL；在线备份使用 `server/backup.ts`（构建后 `pnpm backup`），不要直接复制运行中的数据库。

## 验证

按行为影响与风险选择最小充分检查，不因改动涉及 TypeScript 就默认运行全量测试。所有改动均运行 `git diff --check`；涉及多类改动时合并相应检查并去重。下表的全量检查指 `pnpm typecheck` 与 `pnpm test`。

| 改动范围 | 必须完成的检查 |
| --- | --- |
| 仅文档 | 核对命令、路径、链接和事实；无需运行类型检查、应用测试或构建 |
| 仅文案、翻译值或样式，未改变行为、类型、消息键或布局结构 | 核对三语文案或受影响样式；无需运行类型检查、应用测试或构建 |
| 局部 TypeScript 修复，影响范围明确且未触及下列关键路径 | `pnpm typecheck` 与受影响的测试文件；无需运行全量测试或构建 |
| 跨模块行为、公共类型、共享协议、依赖或构建／测试配置 | 全量检查；影响构建产物时再运行 `pnpm build` |
| 持久化、同步、冲突、历史恢复、附件归属／引用、编辑器解析／序列化 | 全量检查 |
| 加密、Worker、附件加密 | 全量检查外，先 `pnpm build`，再 `pnpm test:crypto-worker` |
| 认证、API、SQLite、账户、配额、清除 | 全量检查外，先 `pnpm build`，再 `pnpm test:smoke` |
| 部署配置 | `docker compose config`，并核对自托管文档与配置示例 |
| 重大编辑器、PWA、窗格、拖放、响应式 | 全量检查与 `pnpm build`，并检查受影响的桌面／平板／移动流程 |

- 定向测试使用 `pnpm exec vitest run <测试文件路径...>`，覆盖修改行为及直接受影响的调用方，不仅按修改文件名挑选。行为修复补充或更新能复现问题的回归用例；纯文案或样式调整不新增无意义测试。缺少相关用例时补充必要测试，影响范围无法确定时升级为全量检查。
- 编辑器定向测试前确保生成树已更新；`pnpm typecheck` 已包含 `prepare:editor`，无需紧接着重复准备。修改补丁时结合 `series.json` 的测试声明选择检查；上游升级遵循[补丁维护说明](src/editor/patches/README.md)的完整验证流程。
- 修改过程中优先运行定向检查，代码稳定后再执行本次范围要求的检查。同一份代码已通过的检查不重复运行；后续修改、失败或新的未解决风险影响该检查时才重跑。不自动追加完整上游测试或全部浏览器矩阵。
- 测试、构建与浏览器验收顺序执行，保留单工作进程设置；结束后关闭本轮启动的浏览器与临时服务，不终止用户已有进程。发布仍遵循[部署指南](docs/deployment.md#发布镜像)的完整检查。

集成检查使用构建产物，修改后不能复用旧构建。API smoke 脚本自行启动服务，使用临时数据库与固定端口 `8790`，运行前确保端口空闲。Vitest 默认使用 `happy-dom`；其结果不能代替真实浏览器中的选区、布局、输入法、触摸与 PWA 验证。交付时说明实际通过的检查，以及尚未完成的人工验证。

## 其他要求

- 各文档主要使用中文。
- 除非重大改动，一般修复性改动无须使用“电脑操作”进行检查，按上表完成对应范围的检查，具体功能检查交由用户。
