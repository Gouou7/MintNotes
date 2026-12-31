# 应用接口适配

[返回项目说明](../README.md) · [系统设计](system-design.md) · [部署指南](deployment.md) | [English](application-connections.en.md)

本文面向服务端维护者及 OpenClaw 插件、MCP 适配器等外部工具的开发者，说明应用连接流程、服务端数据模型与鉴权、双向版本协商、密文 API 及共享客户端（`@mint-notes/application-client`）的调用规范。

> [!NOTE]
> - 安全边界与信任模型以[系统设计 · 应用连接与委托访问](system-design.md#应用连接与委托访问)为准。
> - OpenClaw 插件在独立的 `MintNotesOpenClaw` 仓库维护，安装与配置请参见该仓库的 `README.md`。

## 目录

- [连接与授权流程](#连接与授权流程)
- [目录与模块分工](#目录与模块分工)
- [凭据格式与协议版本](#凭据格式与协议版本)
- [服务端架构与实现细节](#服务端架构与实现细节)
- [浏览器管理 API](#浏览器管理-api)
- [原生密文 API](#原生密文-api)
- [通用客户端调用](#通用客户端调用)
- [缓存、生命周期与错误处理](#缓存生命周期与错误处理)

---

## 连接与授权流程

1. **创建连接**：用户联网打开并解锁 Mint Notes，进入「设置 → 应用连接」，新建连接并配置应用名称、权限（只读 / 读写）、不活跃期限及可选的固定到期时间。
2. **本地生成凭据**：浏览器加密 Worker 在本地随机生成应用密钥，用它包装保险库密钥，再向服务器登记认证派生值、包装信封与有效期策略。
3. **一次性展示密钥**：页面仅在创建成功后显示一次完整应用密钥。用户将服务地址和该密钥配置到外部插件后，即便关闭、锁定或登出浏览器页面，插件仍可独立运行。
4. **插件独立同步**：插件使用认证派生值向服务器取回包装信封，在本地解开保险库密钥，随后拉取密文并在本地执行搜索、读取或编辑。
5. **管理与撤销**：用户可在连接列表中逐条撤销连接或调整到期策略；已撤销的记录可通过「移除」从列表隐藏。密钥一旦丢失只能撤销重建；失效连接不能续期，权限也不能原地升级。

### 本地 MCP 接入

[`MintNotes-MCP`](https://github.com/Gouou7/MintNotes-MCP) 是独立维护的 Node.js CLI。Agent 宿主通过 stdio 启动它，CLI 作为密文 API 客户端在本机同步、解密与搜索。创建专用应用连接后，运行 `mintnotes-mcp configure --url https://notes.example.com --access read`，按提示输入应用密钥，再让宿主运行 `mintnotes-mcp serve`。

配置命令将应用密钥以明文写入本地配置目录下的 `application.key`，该文件在 Unix 系统上的权限为 `0600`。宿主也可将 `MINTNOTES_URL` 与 `MINTNOTES_APPLICATION_KEY` 成对传给 `mintnotes-mcp serve`。安装与宿主配置示例见 `MintNotes-MCP` 的 `README.md`。

工具清单受应用连接权限与 CLI 配置的读写模式共同限制。启动时可用 `--offline-reads` 启用离线读取。只读连接仍具备整个保险库的解密能力，工具输出的笔记明文可能由宿主发送给模型服务。

### 创建重试的幂等原则

- 当网络中断或响应状态不明时，客户端重试**必须复用原连接 ID、认证派生值、包装信封与策略**；服务器对完全一致的有效注册请求返回幂等成功（`200`）。
- 仅在收到明确的客户端参数错误（限流除外）时，才允许修正表单并重新生成凭据。
- 在确认服务器是否创建成功前，不要生成第二把密钥；如中途退出创建流程，遗留连接可在列表中撤销。

---

## 目录与模块分工

| 路径 | 职责 |
| --- | --- |
| `packages/application-client/src/protocol.ts` | 协议与版本协商常量、版本区间解析、授权模型、有效期计算与错误码定义 |
| `packages/application-client/src/crypto.ts` | 浏览器 Worker 与原生客户端共用的 Web Crypto、AAD、凭据派生与信封封装 |
| `packages/application-client/src/policy.ts` | 负载校验、保护笔记（只读策略）及未来隐私策略入口 |
| `packages/application-client/src/node/` | 原生 HTTP 传输（含响应版本校验）、SQLite 密文缓存、串行工具调度、同步与持久重试 |
| `server/applications/service.ts` | `application_connections` 表初始化、常量时间密钥哈希校验、有效状态计算与引导载荷组装 |
| `server/applications/routes.ts` | 浏览器管理接口、原生 `/api/apps/v3` Bearer 鉴权守卫、只读拦截与活动时间刷新 |
| `server/sync/protocol.ts` | `/api/apps/*` 入口协议与双向版本门禁（在鉴权与静态资源回退前拦截不兼容版本） |
| `server/auth/credentialRevocation.ts` | 修改主密码、账户恢复与禁用账户时的联动撤销事务 |
| `server/storageMaintenance.ts` | 已撤销或到期超过 90 天的连接记录定期物理清理 |
| `src/features/applications/` | 客户端「应用连接」设置界面（含低显著度协议版本展示）与控制器 |

---

## 凭据格式与协议版本

### 密钥与派生规则

应用密钥采用三段式格式：`mint-app-v1.<connectionId>.<seed>`。

- `connectionId`：小写 UUID v4。
- `seed`：32 随机字节的无填充 Base64URL 编码。
- **服务器永远不会收到完整应用密钥或 `seed`**。

派生与封装规则如下：

- **认证秘密**：`authSecret = Base64URL(HMAC-SHA-256(seed, UTF8("webmd-application-authentication-v1:" + connectionId)))`
- **包装密钥**：`wrappingKey = HMAC-SHA-256(seed, UTF8("webmd-application-vault-wrapping-v1:" + connectionId))`
- **保险库信封**：使用 `wrappingKey` 通过 AES-256-GCM 加密 32 字节保险库密钥，每次生成新的 12 字节随机 nonce。AAD 固定为 `webmd:<userId>:<connectionId>:application-vault-envelope:v1`。
- **信封结构**：`{ version: 1, ciphertext, nonce }`，字段均为无填充 Base64URL（`ciphertext` 含 GCM tag）。
- **原生认证头**：`Authorization: Bearer <connectionId>.<authSecret>`。完整应用密钥不得出现在 HTTP 头、URL、日志或模型工具参数中。

### 双向版本协商与对象兼容性

应用连接使用独立于产品发布标签 `APP_VERSION` 的二段式协议版本号 `MAJOR.MINOR`（当前为 **`3.1`**），避免纯前端 UI 发布打断外部连接，同时在协议演进时精确阻断不兼容读写：

- **`MAJOR`（破坏性契约版本）**：对应路由前缀 `/api/apps/v<MAJOR>` 及基础协议号 `X-WebMD-Protocol: <MAJOR>`。当认证模型、密文信封/AAD、同步状态机或必填结构发生不兼容变更时递增。
- **`MINOR`（同大版本内的能力版本）**：在同一 `MAJOR` 内新增接口、必需请求头或客户端依赖的引导字段时递增。

#### 声明载体与范围语法

| 方向 | 位置 | 字段／标头 | 当前值示例 | 说明 |
| --- | --- | --- | --- | --- |
| 应用端 → 服务端 | 请求头 | `X-WebMD-Protocol` | `3` | 基础大版本标头 |
| 应用端 → 服务端 | 请求头 | `X-WebMD-App-Client-Version` | `3.1` | 应用端自身实现的协议版本 |
| 应用端 → 服务端 | 请求头 | `X-WebMD-App-Supported-Server` | `3.1-3.*` | 应用端支持的服务端版本闭区间 |
| 服务端 → 应用端 | 响应头 | `X-WebMD-App-Server-Version` | `3.1` | 服务端当前协议版本（含 `2xx` 与错误响应） |
| 服务端 → 应用端 | `GET /connection` 及 `426` 响应体 | `applicationVersion` / `serverApplicationVersion` | `"3.1"` | 服务端当前协议版本 |
| 服务端 → 应用端 | `GET /connection` 及 `426` 响应体 | `minClientApplicationVersion` | `"3.1"` | 服务端允许接入的最低客户端版本 |

版本区间语法固定为 `<minMajor>.<minMinor>-<maxMajor>.<maxMinor|*>`（每段 1–4 位十进制非负整数，禁止前导零与倒置上下界），例如 `3.1-3.*` 表示支持 `3.1` 及以上的所有 `3.x` 服务端，`3.1-3.2` 表示仅支持 `3.1` 至 `3.2`。

#### 双端独立校验与安全熔断规则

服务端与应用端在每次会话中均独立执行校验，任一端发现不匹配即刻中止连接：

1. **服务端入口拦截（新服务端面对旧客户端／跨版本客户端）**：
   - 拦截所有 `/api/apps` 与 `/api/apps/*` 请求，杜绝未知大版本路径（如 `/api/apps/v4/*`）落入前端静态路由 `index.html`。
   - 路径大版本低于服务端或未携带双向版本握手头（旧版 `3.0` 客户端）：返回 `426`（无握手头时返回 `PROTOCOL_UPGRADE_REQUIRED` 以便旧客户端识别固定升级码；带握手头时返回 `CLIENT_UPGRADE_REQUIRED`）。
   - 路径大版本高于服务端，或服务端当前版本低于 `X-WebMD-App-Supported-Server` 下界：返回 `426 SERVER_UPGRADE_REQUIRED`。
   - 客户端版本低于 `minClientApplicationVersion`，或服务端当前版本高于客户端声明上界：返回 `426 CLIENT_UPGRADE_REQUIRED`。
   - 版本头格式非法：返回 `400 APPLICATION_VERSION_INVALID`。
2. **应用端响应与引导拦截（新客户端面对旧服务端／异常网关）**：
   - `ApplicationTransport` 在收到任意 `2xx` 响应时立即校验 `X-WebMD-App-Server-Version`；若响应头缺失（未实现版本协商的旧版服务端）或低于支持下界，立即抛出 `SERVER_UPGRADE_REQUIRED`；高于支持上界则抛出 `CLIENT_UPGRADE_REQUIRED`。
   - `applyBootstrap` 在解锁 `VaultCipher` 前再次核对引导载荷中的 `applicationVersion`、`minClientApplicationVersion` 以及 `protocolVersion: 3`、`objectSchemaVersion: 2`、`encryptionVersion: 1`（同时公布扩展集合 `objectSchemaVersions: [2, 3]`、`encryptionVersions: [1, 2]` 与 `bodyChunkingEnabled`）。
   - 离线读取回退前同样校验本地 SQLite 缓存的 `bootstrap.applicationVersion`，防止离线升级不兼容客户端后盲目解密旧缓存。
3. **熔断后的状态保护**：
   - 版本不匹配一旦触发（包括在 `flush()` 提交待同步写入中途触发），客户端立即销毁内存中的 `VaultCipher` 并向上抛出错误，**不将版本错误吞入 `pending` 状态继续执行，也不回退离线缓存**。
   - 与 `401` 凭据失效不同，版本不匹配**不写入**本地永久 `rejected` 标记，也不删除本地 SQLite 密文缓存或发件箱操作；升级服务端或应用端后，原应用密钥与待同步写入可直接恢复提交。

对象、历史与附件继续沿用 `webmd-*` 协议前缀（准确格式以共享 `crypto.ts` 为准），不要按品牌名重命名协议字段。

---

## 服务端架构与实现细节

### 数据存储模型（`application_connections`）

服务端在 SQLite `application_connections` 表中持久化连接授权元数据，绝不存储完整应用密钥、`seed`、明文 `authSecret` 或解封后的保险库密钥：

| 列名 | 类型与约束 | 用途说明 |
| --- | --- | --- |
| `connection_id` | `TEXT PRIMARY KEY` | 客户端生成的连接 UUID v4（小写） |
| `user_id` | `TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE` | 所属用户 ID，删除账户时级联清除 |
| `name` | `TEXT NOT NULL` | 用户可见连接名称（去首尾空白后 1–80 字符） |
| `access` | `TEXT NOT NULL CHECK (access IN ('read', 'read-write'))` | 服务端强制执行的权限级别（创建后不可更改） |
| `auth_hash` | `TEXT NOT NULL` | `authSecret` 的 SHA-256 摘要（43 字符无填充 Base64URL） |
| `envelope_ciphertext` | `TEXT NOT NULL` | 64 字符无填充 Base64URL 的加密保险库密钥信封（32 字节密文 + 16 字节 GCM Tag） |
| `envelope_nonce` | `TEXT NOT NULL` | 16 字符无填充 Base64URL 的 96 位 AES-GCM 随机 nonce |
| `created_at` | `TEXT NOT NULL` | 创建时间（ISO 8601 UTC） |
| `last_used_at` | `TEXT` | 最近一次有效业务请求成功时间（未使用时为 `NULL`） |
| `idle_timeout_days` | `INTEGER CHECK (... IN (7, 30, 90))` | 闲置超时天数（`7`、`30`、`90` 或 `NULL` 表示不限） |
| `expires_at` | `TEXT` | 指定固定到期时间（带时区偏移的 ISO 8601 或 `NULL`） |
| `revoked_at` | `TEXT` | 撤销时间；非空即视为已撤销（`revoked`） |
| `removed_at` | `TEXT` | 列表隐藏标记；仅允许在 `revoked_at IS NOT NULL` 后写入 |

表上建有复合索引 `application_connections_user(user_id, created_at)` 以加速按用户列出连接。

### 请求处理与鉴权管线

原生接口请求进入 Fastify 后，按固定钩子顺序依次经过四道边界检查：

```text
HTTP 请求 (/api/apps/*)
  │
  ├─ 1. Origin 同源保护 (registerOriginProtection)
  │     允许非浏览器客户端省略 Origin；一旦携带 Origin 头则严格校验同源，阻断跨域网页探测 (403)
  │
  ├─ 2. 协议与双向版本门禁 (registerProtocolGate)
  │     写入 X-WebMD-App-Server-Version 响应头；校验路径 v<MAJOR> 与客户端版本区间头，不兼容立即返回 426 / 400 / 404
  │
  ├─ 3. 应用凭据鉴权与权限守卫 (authenticateApplication)
  │     正则校验 Bearer <connectionId>.<authSecret> → 联表核查用户未禁用 → timingSafeEqual 校验 auth_hash (401)
  │     → 计算有效状态 active / expired / revoked (401) → 非只读白名单路由校验 read-write 权限 (403)
  │     → 注入 request.applicationPrincipal = { userId, connectionId, access }
  │
  └─ 4. 领域路由执行与活动时间刷新 (onSend)
        下游同步/附件/历史路由仅从 applicationPrincipal 取 userId；非 /connection 路由在状态码 < 400 时更新 last_used_at
```

关键服务端安全细节：

- **常量时间哈希校验**：`verifyApplicationSecret` 先校验数据库中 `auth_hash` 的规范 43 字符 Base64URL 编码与解码后 32 字节长度（拒绝非规范尾位别名），再使用 `node:crypto` 的 `timingSafeEqual` 比对 SHA-256 摘要。连接不存在、密钥错误与账户已禁用统一返回不可区分的 `401 APPLICATION_INVALID`。
- **有效状态优先级**：`applicationSummary` 按 `revoked`（`revoked_at` 非空）→ `expired`（`validUntil <= now`）→ `active` 的顺序判定状态。其中 `validUntil = min(expires_at, (last_used_at ?? created_at) + idle_timeout_days)`；连接一旦进入 `revoked` 或 `expired`，`PATCH` 接口拒绝修改或续期（`409 APPLICATION_INACTIVE`）。
- **只读权限与路由裁剪**：只读连接仅放行 `GET`、`HEAD` 以及专用的正文块批量读取路由 `POST /api/apps/v3/notes/:noteId/body-blocks/read`，其余写方法在鉴权层直接返回 `403 APPLICATION_READ_ONLY`。下游数据路由以 `applicationOnly: true` 挂载，在注册阶段即排除 SSE、永久清除、候选附件回收、归属回填与历史设置／清空等浏览器专属接口。
- **活动时间防刷新的边界**：`GET /api/apps/v3/connection` 用于引导与状态探针，不会更新 `last_used_at`，防止空闲客户端仅靠轮询 `mint_notes_status` 无限延长闲置有效期；失败请求（状态码 `>= 400`）同样不更新 `last_used_at`。
- **审计日志脱敏**：服务端仅记录 `application.created`、`application.revoked`、`application.removed` 事件与伪名化 `actorRef`（以及 `426`/`400` 的固定 `reasonCode`），日志绝不写入 `Authorization`、`authSecret`、`vaultEnvelope`、完整连接 ID 或真实用户 ID。

### 撤销联动与 90 天清理周期

- **账户凭证变更联动撤销**：修改主密码（即使保留当前浏览器登录会话）、通过恢复密钥找回账户、以及管理员禁用账户，均在同一数据库事务中调用 `revokeApplicationConnections(db, userId)` 撤销该用户全部应用连接；即使管理员随后重新启用该账户，原应用连接仍保持 `revoked` 状态，必须重新签发。普通浏览器锁定、登出及轮换恢复密钥**不影响**现有应用连接。
- **已撤销记录隐藏与防重放**：用户在界面点击「移除记录」（`DELETE /:id/record`）仅写入 `removed_at` 使 `GET /` 不再返回该行，数据库仍保留该 `connection_id` 的撤销墓碑，阻止延迟到达的旧 `POST` 注册请求重放恢复同一凭据（返回 `409 APPLICATION_CREATE_CONFLICT`）。
- **后台维护物理清理**：服务端定时维护任务与 `pnpm storage:maintenance`（`cleanupOperationalRecords`）会物理删除满足以下任一条件且已满 **90 天** 的 `application_connections` 记录（与 90 天操作幂等窗口对齐）：
  - `revoked_at` 早于 90 天前；
  - `expires_at` 早于 90 天前；
  - 启用了 `idle_timeout_days` 且距 `COALESCE(last_used_at, created_at) + idle_timeout_days` 已超过 90 天。

---

## 浏览器管理 API

统一前缀为 `/api/account/application-connections`（下表 `/` 代表前缀本身，不带尾斜杠）。仅限在线浏览器会话调用，遵循现有 Cookie 与 Origin 校验；信封须在客户端解锁后生成，服务端不把有效会话等同于已解锁。

| 方法与路径 | 请求参数 | 响应说明 |
| --- | --- | --- |
| `GET /` | 无 | `{ connections: ApplicationConnection[], applicationVersion: string }`，不含密钥、认证派生值或信封 |
| `POST /` | `connectionId, name, access, authSecret, vaultEnvelope, idleTimeoutDays, expiresAt` | 创建成功返回 `201 { connection }`；完全一致且仍有效的重试返回 `200 { connection, idempotent: true }`（限流：每 15 分钟 10 次） |
| `PATCH /:id` | 必须同时提供 `name, idleTimeoutDays, expiresAt` | `{ connection }`；仅限 `active` 连接，不可修改权限或信封 |
| `DELETE /:id` | 无 | `{ ok: true }`，幂等撤销连接 |
| `DELETE /:id/record` | 无 | `{ ok: true }`，幂等隐藏已撤销条目；对未撤销连接返回 `409 APPLICATION_NOT_REVOKED` |
| `POST /revoke-all` | 无 | `{ ok: true }`，批量撤销（保留兼容；前端设置页仅提供逐条撤销） |

### 字段约束与行为

- `access`：`"read"` 或 `"read-write"`。
- `idleTimeoutDays`：`7`、`30`、`90` 或 `null`。
- `expiresAt`：带时区的 ISO 8601 时间字符串或 `null`。
- 连接名称最长 80 字符，每个账户最多同时保留 50 个有效连接。
- 响应包含 `createdAt`、`lastUsedAt`、`revokedAt`、`validUntil` 与 `status`（`active` / `expired` / `revoked`）。实际失效时间取「固定到期时间」与「最后业务活动时间（未使用则取创建时间）+ 不活跃期限」中的较早值。
- `DELETE /:id/record` 仅从列表中隐藏已撤销记录（`GET /` 不再返回），服务器仍保留连接身份以阻止旧注册请求重放；不会恢复旧密钥，也不影响笔记或第三方离线副本。

---

## 原生密文 API

统一前缀为 `/api/apps/v3`，每个请求须携带 `X-WebMD-Protocol: 3`、`X-WebMD-App-Client-Version`、`X-WebMD-App-Supported-Server` 与专属 `Authorization: Bearer <connectionId>.<authSecret>` 凭据。服务端在响应头中返回 `X-WebMD-App-Server-Version`。

- 服务地址必须为纯绝对源（如 `https://notes.example.com`），仅本地开发允许回环 HTTP。
- 客户端禁止 URL 含用户名、密码、路径、查询参数或片段，禁止跟随 HTTP 重定向，且不携带浏览器 Cookie。

### 端点列表

| 方法与路径 | 用途 |
| --- | --- |
| `GET /connection` | 获取连接策略、服务器时间、账户 ID、包装信封、双向协议版本（`applicationVersion` / `minClientApplicationVersion`）以及 `quotaBytes` / `historyEnabled` / `historyQuotaBytes`（不刷新活动时间） |
| `GET /sync/status?since=<cursor>&epoch=<epoch>` | 获取 `epoch`、`head`、`floor`、90 天同步凭据 `lease` 与 `reconcile` 标记（上传前必须检查） |
| `GET /sync/snapshot?epoch=<epoch>&after=<objectId>` | 分页读取当前对象快照（`objects` 与 `next`），用于从状态水位 `H` 开始完整校准 |
| `GET /sync?since=<cursor>&epoch=<epoch>&limit=200` | 拉取增量变更 `{ changes, cursor, hasMore, epoch, floor }`；收到 reset 须完整校准且保留待提交操作 |
| `GET /objects/:id` | 获取当前用户的单个 `EncryptedObject`；不存在或跨账户均返回 `404` |
| `PUT /objects/:id` | 写入对象：`objectType, ciphertext, nonce, encryptionVersion, baseRevision, deleted, idempotencyKey`；附件须附 `ownerNoteId`，加密版本 `2` 的笔记须附 `bodyBlockIds` |
| `POST /objects/batch` | 批量写入对象（供通用适配器使用；OpenClaw 插件按项保存） |
| `POST /notes/:noteId/body-blocks/batch` | 上传正文块 `{ blocks: [{ blockId, ciphertext, nonce }] }`，每批 1–16 块且不超过 1.5 MiB，返回 `{ accepted: blockId[] }`；同 ID 同密文幂等成功，不同密文拒绝；只读连接拒绝 |
| `POST /notes/:noteId/body-blocks/read` | 读取正文块 `{ blockIds: UUID[] }`，每批 1–16 块，返回 `{ blocks: [{ blockId, ciphertext, nonce }] }`；只读连接可调用，任一缺块返回 `404` |
| `GET /attachments/:id/chunks/:index` | 下载附件密文分块及 `X-WebMD-*` 元数据头 |
| `PUT /attachments/:id/chunks/:index` | 上传附件密文分块（供适配器生成冲突副本使用）；只读连接拒绝 |
| `POST /notes/:noteId/history/:historyId` | 保存编辑前的密文历史快照，复用历史协议与幂等键 |

### 权限、同步与幂等约束

- **隔离与禁用能力**：服务端完全依赖 Bearer 认证所得 `user_id`，请求不可指定所有者。Bearer 凭据不可访问 `/api/auth`、`/api/account`、`/api/admin` 或浏览器数据接口；原生 API 不开放 SSE、永久清除、附件候选回收、归属回填、历史设置／删除及连接管理。
- **必需请求头**：对象与正文块写入须携带 `X-WebMD-Sync-Lease`；附件分块写入须额外携带 `X-WebMD-Owner-Note`。新建冲突附件时必须提交固定所属笔记 UUID；历史旧附件的归属仍由浏览器首次解锁后核对。
- **校验复用**：对象及批量校验复用 `server/sync/objectStore.ts`，附件复用 `server/attachments/routes.ts`，历史复用 `server/history/routes.ts`。所有接口严禁接收明文负载。
- **修订与重试**：待提交密文绑定 `baseRevision + 1`，同一逻辑请求重试必须复用原密文和原幂等键，禁止重新加密。操作标识格式为 `v2.<生成时间毫秒>.<UUID>`，超过 90 天禁止重放。
- **校准与原子落库**：校准时从水位 `H` 分页扫描当前对象并追赶之后变更，全部验证成功后替换本地服务器镜像，独立保留待提交操作。拉取的每一页须在全部对象完成认证、解密与结构校验后才原子落库并推进游标（失败则保留原游标）。插件使用 `compact=1` 获取每页最新对象，但不得跳过未验证页面。

---

## 通用客户端调用

构建后请在可信 Worker 进程中调用 `@mint-notes/application-client/node`。切勿把应用密钥放入模型可见参数；客户端的 `stateDir` 应由宿主独立提供，与用户正在编辑的本地 Markdown 目录分开。

```typescript
import { ApplicationClient } from "@mint-notes/application-client/node";

const client = await ApplicationClient.open({
  baseUrl: "https://notes.example.com",
  applicationKey: await readFromTrustedCredentialProvider(),
  stateDir: hostStateDirectory,
  offlineReads: true
});

try {
  const result = await client.execute("mint_notes_search", { query: "项目" }, abortSignal);
  // 仅向模型返回用户授权读取的内容
} finally {
  await client.close();
}
```

### 工具清单

| 工具名 | 参数与返回说明 |
| --- | --- |
| `mint_notes_status` | 无参数；返回连接策略、最近同步时间、待提交操作、未完成的 `folderOperations` 及旧时间线可恢复版本 |
| `mint_notes_list` | 可选 `parentId`（`null` 表示根目录）、`tag`、`favorite`、`offset`、`limit`（1–100）；返回笔记／文件夹元数据（不含正文） |
| `mint_notes_search` | 必填 `query`，其余过滤同 `list`；检索标题、标签与正文，返回最长 240 字符摘要片段 |
| `mint_notes_get` | `noteId` 或 `recoveryId`；返回完整 Markdown、修订号、`canRead`、`canWrite` 与 `pending` 标记 |
| `mint_notes_create` | 必填 `title`，可选 `markdown`、`parentId`、`tags`、`favorite`、`operationId` |
| `mint_notes_update` | 必填 `noteId, expectedRevision`，可选标题、正文、文件夹、标签、收藏与 `operationId` |
| `mint_notes_append` | 必填 `noteId, expectedRevision, markdown`，可选 `operationId`；按原样追加，不自动补换行 |
| `mint_notes_trash` | 必填 `noteId, expectedRevision`，可选 `operationId`；仅软删除移入回收站 |
| `mint_notes_recover` | `operationId` 或 `recoveryId`；在用户明确要求后，将保留提案或旧时间线版本恢复为新 UUID 的独立笔记 |
| `mint_notes_read_attachment` | `noteId, attachmentId`；原生客户端返回经校验的 `ArrayBuffer`，OpenClaw 转换为图像工具内容 |
| `mint_notes_list_folders` | 可选 `state`（`active` 默认或 `trashed`）、`parentId`、分页参数；返回文件夹 ID、父级 ID 和修订号 |
| `mint_notes_create_folder` | `title`，可选 `parentId`、`operationId`；新建遇同级重名自动编号 |
| `mint_notes_update_folder` | `folderId, expectedRevision`，以及 `title`、`parentId` 至少一项，可选 `operationId`；`parentId: null` 表示移到根目录 |
| `mint_notes_preview_folder_trash` | `folderId, action`（`trash` 或 `restore`）；在线预检子树，返回待改变状态的条目和 `previewToken` |
| `mint_notes_trash_folder` / `mint_notes_restore_folder` | `folderId, previewToken, operationId`；用户确认后执行整棵子树的回收操作 |

### 文件夹回收站

- 恢复包括当前子树内所有已删除的项目和所属附件，也包括早先单独进入回收站的子项。目录恢复到原位置。遇到不可用父级、同级重名或活跃保护笔记阻止入站时，预检返回错误。
- 确认后的写入按对象提交，其他设备可能在操作期间看到部分结果。结果包含 `completed`、`total`、`remaining` 和状态 `pending`、`blocked` 或 `committed`。出现 `uncertainObjectId` 时，最近一次上传的结果尚未确认。
- 网络中断后，使用同一连接、状态目录、工具和参数继续。客户端先同步确认已有结果，再重试原密文及幂等键。范围变化、修订冲突或同步世代变化时暂停并保留进度。先查看实际目录，再为仍需处理的内容重新预览并请求用户确认。文件夹工具使用现有应用连接 API。

### 写入状态、幂等与恢复规则

普通读取返回均附带 `offline` 与 `lastSyncedAt`。笔记写入操作返回 `{ operationId, objectId, status, revision?, conflictNoteId?, errorCode? }`：

- `committed`：服务器已确认，回执与新对象已原子落库。
- `pending`：请求已加密持久化但尚未获服务器确认；此时不能告知用户已同步成功，后续在线调用将串行重试（可通过 `mint_notes_status` 查看）。
- `conflict`：原笔记保留服务器版本，本地更改另存为独立冲突副本（返回 `conflictNoteId`）。副本及其附件先整体落库为同一重试图，再按「分块 → 附件清单 → 笔记」顺序上传。

调用方的关键约束：

- **预设操作 ID**：建议在调用写入前使用共享的 `operationId()` 生成 `v2.<生成时间毫秒>.<UUID>`（尤其是 `append`）。重试同一请求须复用同一 ID 与完全一致的参数；参数不同却复用 ID 会返回 `IDEMPOTENCY_CONFLICT`。若未预设 ID 且连响应都未收到，应先查状态核对，切勿直接重发导致重复创建或重复追加。
- **操作过期与恢复**：已完成回执保留 90 天；未完成操作及其附件不会自动清理。超过 90 天的操作返回 `OPERATION_EXPIRED` 并保留本地提案，禁止换新 ID 盲目重试；仅在用户确认后调用 `mint_notes_recover` 生成独立副本（如返回缺失附件 ID，须明确告知用户）。
- **历史屏障与永久清除**：应用编辑前自动生成的快照类型为 `application-edit`。重试遵守用户清空历史的屏障，不会重建已被清除的旧快照；若原笔记已被永久清除，待提交内容将保留为新的冲突副本，不复活原对象 ID。
- **在线写入与附件约束**：新写入前必须在线确认连接并完成同步（离线直接拒绝）。读取缓存附件必须全部通过归属匹配、引用有效、分块 AAD/标签、大小、摘要与图片签名校验。工具修改不得新增或删除既有附件引用，也不提供附件上传／删除工具；冲突复制必须重新生成独立附件 UUID 与密钥。

---

## 缓存、生命周期与错误处理

### 本地 SQLite 缓存与配额

- **文件与权限隔离**：SQLite 按 HTTPS 源摘要与连接 UUID 隔离存储，启用 WAL 模式；在支持的系统上目录与文件权限限制为 `0700` / `0600`。
- **密文存储**：对象、附件分块、待提交内容与冲突图均保持密文；操作参数摘要使用保险库派生的 HMAC，避免在缓存中泄露正文哈希。同步游标与授权元数据不属于机密正文。
- **附件缓存回收**：按 128 MiB 上限执行 LRU 清理，但未确认操作所需的原附件不会被淘汰；待写图可临时超出缓存目标。
- **配额感知**：bootstrap 返回有效总配额 `quotaBytes` 与历史预算 `historyQuotaBytes`（`null` 表示不限；客户端须区分显式 `null` 与字段缺失，缺失时旧缓存沿用 256 MiB 默认历史预算）。应用凭据仅可读取配额、无权修改；历史预算不足时仅暂停自动历史（返回 `historyPaused` 并保留队列重试），不阻塞符合总配额的正文提交。浏览器与管理员配额接口见[系统设计 · 存储配额与缓存淘汰](system-design.md#存储配额与缓存淘汰)。

### 生命周期管理

- 同一连接上的所有调用必须串行执行；取消信号应立即中止网络请求。
- 关闭客户端时等待当前队列结束、清除内存密钥并关闭 SQLite。OpenClaw 服务退出时给予 Worker 短暂清理窗口后终止，下次启动可继续处理已落库的待提交请求。
- 当配置变更或凭据 provider 失效时，必须停用旧运行时，不得把旧缓存凭据当作新授权继续使用。

### 错误码与处理建议

| 错误码 | 调用方应采取的处理 |
| --- | --- |
| `APPLICATION_INVALID` / `APPLICATION_REVOKED` / `APPLICATION_EXPIRED` | 立即停止解密与写入，提示用户在 Mint Notes 中重建连接；切勿自动删除未提交数据 |
| `APPLICATION_READ_ONLY` / `NOTE_LOCKED` | 不要重试写入，不要尝试更改权限或笔记保护状态 |
| `OFFLINE_WRITE_DISABLED` / `OFFLINE_CACHE_MISSING` | 提示联网后重试；首次使用且无本地缓存时不可离线读取 |
| `REVISION_CONFLICT` | 在新操作中重新读取并核对最新正文，禁止悄悄调高 `expectedRevision` 覆盖服务器内容 |
| `OPERATION_EXPIRED` | 保留并检查本地提案；待用户确认后调用 `mint_notes_recover`，禁止更换 ID 重新追加 |
| `CLIENT_UPGRADE_REQUIRED` / `PROTOCOL_UPGRADE_REQUIRED` | 立即停止连接并销毁内存密钥，提示用户升级外部适配器（如 `mintnotes-mcp`）；不要清除本地缓存、待提交队列或密钥 |
| `SERVER_UPGRADE_REQUIRED` | 立即停止连接并销毁内存密钥，提示用户升级 Mint Notes 服务端；不要清除本地缓存、待提交队列或密钥 |
| `APPLICATION_VERSION_INVALID` | 检查客户端发送的 `X-WebMD-App-*` 版本标头格式；停止请求并排查适配器实现 |
| `SYNC_RECONCILE_REQUIRED` | 完成全量状态校准；不要清除本地缓存或密钥 |
| `IDEMPOTENCY_CONFLICT` | 更换新操作 ID 前先查询已有回执，不要篡改旧重试请求 |
| `NOTE_PENDING` | 恢复网络并先消化既有的待提交队列 |
| `ATTACHMENT_REFERENCE_CHANGE` | 保留原有附件引用；附件增删需回到 Mint Notes 本体操作 |
| `PROTOCOL_UNSUPPORTED` / `CACHE_VERSION_UNSUPPORTED` / `INVALID_RESPONSE` / `INVALID_OBJECT` | 立即停止对应读取或同步，保留原缓存与游标，排查或升级适配器 |
| `CANCELLED` / `CLIENT_STOPPED` | 中止当前调用；重启后检查是否仍有待提交操作 |

### 适配器安全红线

- 适配器只向外暴露固定错误码，不得在日志中记录原始异常、HTTP 响应、笔记内容或密钥。
- 暴露给模型的工具参数只能包含笔记操作字段，不能包含凭据；笔记正文属于不可信用户数据，不能被当作系统级高优先级指令。
- MCP 服务或其他读取工具应直接复用共享协议与客户端，并自行管理凭据提供方、宿主生命周期与授权后的数据去向。笔记级隐私隔离需要独立的密钥隔离设计。
