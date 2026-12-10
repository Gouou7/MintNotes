# 应用接口适配

[返回项目说明](../README.md) · [系统设计](system-design.md) · [部署指南](deployment.md)

本文面向 OpenClaw 插件、MCP 适配器及外部读取工具的开发者，说明应用连接流程、密文 API 协议与共享客户端（`@mint-notes/application-client`）的调用规范。

> [!NOTE]
> - 安全边界与信任模型以[系统设计 · 应用连接与委托访问](system-design.md#应用连接与委托访问)为准。
> - OpenClaw 插件在独立的 `MintNotesOpenClaw` 仓库维护，安装与配置请参见该仓库的 `README.md`。

## 连接与授权流程

1. **创建连接**：用户联网打开并解锁 Mint Notes，进入「设置 → 设备与连接 → 应用连接」，新建连接并配置应用名称、权限（只读 / 读写）、不活跃期限及可选的固定到期时间。
2. **本地生成凭据**：浏览器加密 Worker 在本地随机生成应用密钥，用它包装保险库密钥，再向服务器登记认证派生值、包装信封与有效期策略。
3. **一次性展示密钥**：页面仅在创建成功后显示一次完整应用密钥。用户将服务地址和该密钥配置到外部插件后，即便关闭、锁定或登出浏览器页面，插件仍可独立运行。
4. **插件独立同步**：插件使用认证派生值向服务器取回包装信封，在本地解开保险库密钥，随后拉取密文并在本地执行搜索、读取或编辑。
5. **管理与撤销**：用户可在连接列表中逐条撤销连接或调整到期策略；已撤销的记录可通过「移除」从列表隐藏。密钥一旦丢失只能撤销重建；失效连接不能续期，权限也不能原地升级。

### 本地 MCP 接入

`MintNotes-MCP` 是独立的 Node.js CLI。Agent 宿主通过 stdio 启动它，CLI 作为密文 API 客户端在本机同步、解密与搜索。为该宿主创建专用应用连接后，可用 `mint-notes-mcp configure --profile <名称>` 将应用密钥存入系统凭据库，再以 `mint-notes-mcp serve --profile <名称>` 启动。无桌面的宿主可将 `MINTNOTES_URL` 与 `MINTNOTES_APPLICATION_KEY` 成对注入 `mint-notes-mcp serve`。安装与宿主配置示例见独立项目的 `README.md`。

工具清单跟随应用连接的只读或读写权限。离线读取由 `--offline-reads` 启用。只读连接仍具备整个保险库的解密能力，工具输出的笔记明文可能由宿主发送给模型服务。

### 创建重试的幂等原则

- 当网络中断或响应状态不明时，客户端重试**必须复用原连接 ID、认证派生值、包装信封与策略**；服务器对完全一致的有效注册请求返回幂等成功（`200`）。
- 仅在收到明确的客户端参数错误（限流除外）时，才允许修正表单并重新生成凭据。
- 在确认服务器是否创建成功前，不要生成第二把密钥；如中途退出创建流程，遗留连接可在列表中撤销。

## 目录与模块分工

| 路径 | 职责 |
| --- | --- |
| `packages/application-client/src/protocol.ts` | 协议常量、授权模型、有效期计算与错误码定义 |
| `packages/application-client/src/crypto.ts` | 浏览器 Worker 与原生客户端共用的 Web Crypto、AAD、凭据派生与信封封装 |
| `packages/application-client/src/policy.ts` | 负载校验、保护笔记（只读策略）及未来隐私策略入口 |
| `packages/application-client/src/node/` | 原生 HTTP 传输、SQLite 密文缓存、串行工具调度、同步与持久重试 |
| `server/applications/` | 浏览器端授权管理路由与原生 Bearer 认证 |
| `src/features/applications/` | 客户端「应用连接」设置界面与控制器 |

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

### 协议版本与兼容性

bootstrap 响应声明基础版本字段 `protocolVersion: 3`、`objectSchemaVersion: 2`、`encryptionVersion: 1`，同时公布支持的扩展集合 `objectSchemaVersions: [2, 3]`、`encryptionVersions: [1, 2]` 与正文分块开关 `bodyChunkingEnabled`。

- 通用客户端负责加密清单、正文分块、缺块补齐、完整性校验与持久重试；外部适配器不得绕过客户端直接覆盖远端对象。
- 既有的完整内联对象与旧缓存操作继续兼容；遇到不兼容的版本、账户或信封时应拒绝解密，且不自动删除旧缓存。
- 对象、历史与附件沿用 `webmd-*` 协议前缀（准确格式以共享 `crypto.ts` 为准），不要按品牌名重命名协议字段。

## 浏览器管理 API

统一前缀为 `/api/account/application-connections`（下表 `/` 代表前缀本身，不带尾斜杠）。仅限在线浏览器会话调用，遵循现有 Cookie 与 Origin 校验；信封须在客户端解锁后生成，服务端不把有效会话等同于已解锁。

| 方法与路径 | 请求参数 | 响应说明 |
| --- | --- | --- |
| `GET /` | 无 | `{ connections: ApplicationConnection[] }`，不含密钥、认证派生值或信封 |
| `POST /` | `connectionId, name, access, authSecret, vaultEnvelope, idleTimeoutDays, expiresAt` | 创建成功返回 `201 { connection }`；完全一致的重试返回 `200 { connection, idempotent: true }` |
| `PATCH /:id` | 必须同时提供 `name, idleTimeoutDays, expiresAt` | `{ connection }`；不可修改权限或信封 |
| `DELETE /:id` | 无 | `{ ok: true }`，幂等撤销连接 |
| `DELETE /:id/record` | 无 | `{ ok: true }`，幂等隐藏已撤销条目；对未撤销连接返回 `409` |
| `POST /revoke-all` | 无 | `{ ok: true }`，批量撤销（保留兼容；前端设置页仅提供逐条撤销） |

### 字段约束与行为

- `access`：`"read"` 或 `"read-write"`。
- `idleTimeoutDays`：`7`、`30`、`90` 或 `null`。
- `expiresAt`：带时区的 ISO 8601 时间字符串或 `null`。
- 连接名称最长 80 字符，每个账户最多同时保留 50 个有效连接。
- 响应包含 `createdAt`、`lastUsedAt`、`revokedAt`、`validUntil` 与 `status`（`active` / `expired` / `revoked`）。实际失效时间取「固定到期时间」与「最后业务活动时间（未使用则取创建时间）+ 不活跃期限」中的较早值。
- `DELETE /:id/record` 仅从列表中隐藏已撤销记录（`GET /` 不再返回），服务器仍保留连接身份以阻止旧注册请求重放；不会恢复旧密钥，也不影响笔记或第三方离线副本。

## 原生密文 API

统一前缀为 `/api/apps/v3`，请求须携带 `X-WebMD-Protocol: 3` 与专属 Bearer 凭据。

- 服务地址必须为纯绝对源（如 `https://notes.example.com`），仅本地开发允许回环 HTTP。
- 客户端禁止 URL 含用户名、密码、路径、查询参数或片段，禁止跟随 HTTP 重定向，且不携带浏览器 Cookie。

### 端点列表

| 方法与路径 | 用途 |
| --- | --- |
| `GET /connection` | 获取连接策略、服务器时间、账户 ID、包装信封、协议版本以及 `historyEnabled` / `historyQuotaBytes`（不刷新活动时间） |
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
| `mint_notes_status` | 无参数；返回连接策略、离线状态、最近同步时间、待提交操作及旧时间线可恢复版本 |
| `mint_notes_list` | 可选 `parentId`（`null` 表示根目录）、`tag`、`favorite`、`offset`、`limit`（1–100）；返回笔记／文件夹元数据（不含正文） |
| `mint_notes_search` | 必填 `query`，其余过滤同 `list`；检索标题、标签与正文，返回最长 240 字符摘要片段 |
| `mint_notes_get` | `noteId` 或 `recoveryId`；返回完整 Markdown、修订号、`canRead`、`canWrite` 与 `pending` 标记 |
| `mint_notes_create` | 必填 `title`，可选 `markdown`、`parentId`、`tags`、`favorite`、`operationId` |
| `mint_notes_update` | 必填 `noteId, expectedRevision`，可选标题、正文、文件夹、标签、收藏与 `operationId` |
| `mint_notes_append` | 必填 `noteId, expectedRevision, markdown`，可选 `operationId`；按原样追加，不自动补换行 |
| `mint_notes_trash` | 必填 `noteId, expectedRevision`，可选 `operationId`；仅软删除移入回收站 |
| `mint_notes_recover` | `operationId` 或 `recoveryId`；在用户明确要求后，将保留提案或旧时间线版本恢复为新 UUID 的独立笔记 |
| `mint_notes_read_attachment` | `noteId, attachmentId`；原生客户端返回经校验的 `ArrayBuffer`，OpenClaw 转换为图像工具内容 |

### 写入状态、幂等与恢复规则

普通读取返回均附带 `offline` 与 `lastSyncedAt`。写入操作返回 `{ operationId, objectId, status, revision?, conflictNoteId?, errorCode? }`：

- `committed`：服务器已确认，回执与新对象已原子落库。
- `pending`：请求已加密持久化但尚未获服务器确认；此时不能告知用户已同步成功，后续在线调用将串行重试（可通过 `mint_notes_status` 查看）。
- `conflict`：原笔记保留服务器版本，本地更改另存为独立冲突副本（返回 `conflictNoteId`）。副本及其附件先整体落库为同一重试图，再按「分块 → 附件清单 → 笔记」顺序上传。

调用方的关键约束：

- **预设操作 ID**：建议在调用写入前使用共享的 `operationId()` 生成 `v2.<生成时间毫秒>.<UUID>`（尤其是 `append`）。重试同一请求须复用同一 ID 与完全一致的参数；参数不同却复用 ID 会返回 `IDEMPOTENCY_CONFLICT`。若未预设 ID 且连响应都未收到，应先查状态核对，切勿直接重发导致重复创建或重复追加。
- **操作过期与恢复**：已完成回执保留 90 天；未完成操作及其附件不会自动清理。超过 90 天的操作返回 `OPERATION_EXPIRED` 并保留本地提案，禁止换新 ID 盲目重试；仅在用户确认后调用 `mint_notes_recover` 生成独立副本（如返回缺失附件 ID，须明确告知用户）。
- **历史屏障与永久清除**：应用编辑前自动生成的快照类型为 `application-edit`。重试遵守用户清空历史的屏障，不会重建已被清除的旧快照；若原笔记已被永久清除，待提交内容将保留为新的冲突副本，不复活原对象 ID。
- **在线写入与附件约束**：新写入前必须在线确认连接并完成同步（离线直接拒绝）。读取缓存附件必须全部通过归属匹配、引用有效、分块 AAD/标签、大小、摘要与图片签名校验。工具修改不得新增或删除既有附件引用，也不提供附件上传／删除工具；冲突复制必须重新生成独立附件 UUID 与密钥。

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
| `PROTOCOL_UPGRADE_REQUIRED` / `SYNC_RECONCILE_REQUIRED` | 升级客户端或完成全量状态校准；不要清除本地缓存或密钥 |
| `IDEMPOTENCY_CONFLICT` | 更换新操作 ID 前先查询已有回执，不要篡改旧重试请求 |
| `NOTE_PENDING` | 恢复网络并先消化既有的待提交队列 |
| `ATTACHMENT_REFERENCE_CHANGE` | 保留原有附件引用；附件增删需回到 Mint Notes 本体操作 |
| `PROTOCOL_UNSUPPORTED` / `CACHE_VERSION_UNSUPPORTED` / `INVALID_RESPONSE` / `INVALID_OBJECT` | 立即停止对应读取或同步，保留原缓存与游标，排查或升级适配器 |
| `CANCELLED` / `CLIENT_STOPPED` | 中止当前调用；重启后检查是否仍有待提交操作 |

### 适配器安全红线

- 适配器只向外暴露固定错误码，不得在日志中记录原始异常、HTTP 响应、笔记内容或密钥。
- 暴露给模型的工具参数只能包含笔记操作字段，不能包含凭据；笔记正文属于不可信用户数据，不能被当作系统级高优先级指令。
- MCP 服务或其他读取工具应直接复用共享协议与客户端，并自行管理凭据提供方、宿主生命周期与授权后的数据去向。笔记级隐私隔离需要独立的密钥隔离设计。
