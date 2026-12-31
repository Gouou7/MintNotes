# 部署指南

[返回项目说明](../README.md) · [开发指南](development.md) · [系统设计](system-design.md) | [English](deployment.en.md)

本文涵盖 Mint Notes 当前支持的 **Docker Compose** 与 **pnpm 主机部署**方案，以及生产配置、HTTPS 反向代理、日志排障、备份、恢复与版本升级流程。版本发布与多平台镜像构建见[开发指南 · 发布与镜像构建](development.md#发布与镜像构建)。

> [!IMPORTANT]
> 无论采用哪种部署方式，生产环境都必须通过 **HTTPS 反向代理**对外提供服务，并让应用进程仅监听回环地址（`127.0.0.1`）或受保护的内部网络。

## 目录

- [Docker Compose 部署](#docker-compose-部署)
- [pnpm 部署](#pnpm-部署)
- [生产配置](#生产配置)
- [反向代理与日志](#反向代理与日志)
- [备份](#备份)
- [恢复与升级](#恢复与升级)

---

## Docker Compose 部署

Docker Compose 会以单个非 root 容器运行 Mint Notes，将 SQLite 数据库持久化到宿主机的 `./notes-data` 目录（容器内挂载路径固定为 `/data`）。

### 部署步骤

1. **准备环境变量文件**

   ```bash
   cp .env.example .env
   ```

   也可将[英文模板](../.env.en.example)复制为 `.env`。模板默认启用 `TRUST_PROXY`，`APP_ORIGIN` 留空，可直接配合标准 HTTPS 反向代理使用。

   > [!NOTE]
   > 在 Linux 主机上，请将 `.env` 中的 `PUID` 和 `PGID` 设为 `./notes-data` 目录的所有者 UID/GID（不可为 `0`），同时避免将数据目录设为全局可写（如 `777`）。

2. **创建数据目录并启动容器**

   ```bash
   mkdir -p notes-data
   docker compose config
   ```

   `docker-compose.yml` 默认拉取 Docker Hub 多平台镜像 `gouou7/mint-notes:latest`（支持 `linux/amd64`、`linux/arm64`，也可按需固定为具体版本标签，镜像构建流程见[开发指南 · 发布与镜像构建](development.md#发布与镜像构建)）：

   ```bash
   docker compose up -d
   docker compose ps
   ```

3. **验证服务状态**

   Compose 默认将容器端口映射到宿主机的 `127.0.0.1:8787`。如需更换宿主机端口，在 `.env` 中设置 `HOST_PORT`，并同步修改 [Nginx 示例](../deploy/nginx.conf.example) 中两处 `proxy_pass` 和下方健康检查命令的端口：

   ```bash
   curl http://127.0.0.1:8787/api/health
   ```

   预期返回 `{"ok":true}`。注意：该 HTTP 地址仅用于健康检查，不应直接作为生产访问入口。

4. **配置反向代理并初始化账户**

   按[反向代理与日志](#反向代理与日志)配置 HTTPS 域名与证书。首次打开站点时注册的账户将自动成为管理员。

   注册完成后可按引导选择开启两步验证（TOTP）并添加通行密钥（均可跳过）。账户恢复密钥默认未启用，建议登录后在「设置 → 账户与安全」按需添加并离线妥善保管。默认关闭公开注册，其他用户可通过管理员生成的 72 小时一次性激活码加入。

### 从源码本地构建镜像

如需直接基于当前源码在本地构建镜像，请编辑 `docker-compose.yml`，注释 `image: gouou7/mint-notes:latest` 并取消 `# build: .` 的注释，然后执行：

```bash
docker compose up --build -d
```

---

## pnpm 部署

如果不使用容器，可以直接在宿主机构建并运行 Node.js 服务。

### 环境前提

- **Node.js**：使用 [`.nvmrc`](../.nvmrc) 指定的 Node.js 24 LTS 补丁版本，安装前可通过 `node --version` 确认。
- **pnpm**：使用 `package.json#packageManager` 指定的版本（`corepack enable`），保留 `pnpm-lock.yaml`。
- **原生构建工具**：编译 `better-sqlite3` 可能需要 Python 3、Make 与 C/C++ 编译器。
- **运行账户**：使用独立的非 root 服务账户并固定部署目录。

跨平台依赖安装、版本切换及 Windows 检出换行排障见[开发指南](development.md#环境要求)。

### 构建与启动

1. **检出稳定版本标签、安装依赖并构建**

   ```bash
   corepack enable
   pnpm --filter mint-notes... install --frozen-lockfile
   APP_VERSION="$(node scripts/release-version.mjs "$(git describe --tags --exact-match)")" pnpm build
   pnpm prune --prod
   ```

2. **准备数据目录**

   创建 `/data` 目录，并仅授予运行 Mint Notes 的服务账户读写权限。在 `NODE_ENV=production` 下，SQLite 数据库固定保存在 `/data/notes.sqlite`。

3. **在项目根目录启动服务**

   确保当前工作目录为项目根目录（使相对路径 `dist` 与 `server-dist` 指向本次构建产物）：

   ```bash
   NODE_ENV=production \
   HOST=127.0.0.1 \
   PORT=8787 \
   TRUST_PROXY=true \
   pnpm start
   ```

4. **接入进程管理与健康检查**

   直接运行 Node.js 时不会自动加载 `.env`。生产环境请使用 `systemd`、`Supervisor` 等进程管理器注入环境变量、固定工作目录、配置异常重启，并禁止以 root 身份运行。健康检查地址同样为 `http://127.0.0.1:8787/api/health`（返回 `{"ok":true}`）。

---

## 生产配置

### 环境变量一览

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `NODE_ENV` | 无 | pnpm 部署必须设为 `production`；Docker 镜像已内置。 |
| `PUID` / `PGID` | `1000` | 仅用于 Docker Compose，指定容器内运行的非 root 用户与组 ID。 |
| `HOST_PORT` | `8787` | 仅用于 Docker Compose，指定宿主机回环地址 `127.0.0.1` 上的映射端口。容器内固定监听 `0.0.0.0:8787`。 |
| `HOST` / `PORT` | `127.0.0.1` / `8787` | 直接运行服务时的监听地址与端口。项目的 Compose 配置忽略旧版 `.env` 中的这两项。 |
| `APP_ORIGIN` | 留空 | 可选的固定访问来源。留空时按请求协议和 Host（含端口）自动校验同源；显式填写时须为精确匹配公开访问地址的 HTTPS URL（不含路径与末尾斜杠）。 |
| `ALLOW_REGISTRATION` | `false` | 首个管理员账户创建后，是否允许公开自行注册。 |
| `MAX_ATTACHMENT_SIZE_MB` | `25` | 服务端允许的最大单附件大小（MiB）；浏览器内置客户端上限固定为 25 MiB。 |
| `USER_STORAGE_QUOTA_MB` | `2048` | 每用户默认总配额（MiB），计入正文、附件、全部历史、头像与加密元数据；管理员可按用户覆盖或设为不限。 |
| `USER_HISTORY_QUOTA_MB` | `256` | 每用户默认历史预算（MiB）；用户可自行调整或取消单独上限，但始终受总配额约束。 |
| `SESSION_TTL_HOURS` | `168` | 普通登录会话有效期（小时）。 |
| `TOTP_ENCRYPTION_KEY` | 无 | 64 个十六进制字符。启用验证器绑定并加密保存 TOTP 密钥。 |
| `NOTE_CATALOG_SYNC` | `true` | 是否启用浏览器加密目录与按需拉取正文；关闭后浏览器将在下次在线同步时重新校准完整镜像。 |
| `NOTE_BODY_CHUNKING` | `true` | 是否允许旧正文在编辑后转换为分块格式；关闭后已分块笔记仍可正常读写。 |
| `TRUST_PROXY` | 标准部署为 `true` | 是否信任反向代理转交的协议与客户端 IP。Compose、`.env.example` 与上述 pnpm 命令均已开启；直接运行且留空时默认为 `false`。 |
| `BACKUP_DIR` | `/data/backups` | 备份命令的输出目录，须对运行账户可写。Compose 未透传此变量，如需在容器外更改请运行备份命令时显式传入。 |
| `LOG_LEVEL` | `info` | 日志级别：`trace`、`debug`、`info`、`warn`、`error`、`fatal`、`silent`（`silent` 下致命错误仍会输出）。 |
| `LOG_FORMAT` | `pretty` | `pretty` 便于在终端阅读，`json` 适用于日志采集器。 |

### 配置注意事项

- **严格启动校验**：服务启动时会校验端口、容量、会话时长与布尔开关，发现无效值会直接中止启动，避免悄悄回退到意外配置。`APP_ORIGIN` 留空时允许启动并自动启用同源检查（依然拒绝无 Origin、非 HTTPS 或跨源的写入请求）；若显式填入了格式错误的 `APP_ORIGIN`，启动会被拒绝。
- **关于 `TRUST_PROXY`**：该开关影响自动来源校验、登录限流与设备 IP 记录。开启的前提是后端端口不暴露到公网，且反向代理会强制覆盖转发头；直接本地开发时保持关闭即可。
- **通行密钥**：在生产环境将 `APP_ORIGIN` 设为用户访问的固定 HTTPS 源，例如 `https://notes.example.com`。凭据绑定该源的主机名，更换主机名后须用主密码登录并在新地址重新绑定。开发环境可使用 `http://localhost:5173`。浏览器、系统和凭据提供方须支持 WebAuthn PRF，主屏幕应用的离线解锁也依赖提供方可在离线状态返回 PRF。参见[系统设计](system-design.md#账户设备与密钥)。
- **切勿存入敏感密钥**：不要在 `.env` 或任何环境文件中保存主密码、恢复密钥或保险库密钥。
- **两步验证**：用 `openssl rand -hex 32` 生成独立的 `TOTP_ENCRYPTION_KEY`。通过部署环境传给服务进程，Compose 部署可通过受保护的 `.env` 提供。将该密钥与数据库备份分开保存在安全位置，迁移时恢复原值。键值为空时用户无法新建绑定，已启用用户仍须通过第二步。导入数据库时需要原部署密钥才能校验验证器验证码。
- **原生应用连接（`/api/apps/v3`）**：应用凭据复用同一个 HTTPS 源，无需额外端口或环境变量，但反向代理必须完整转发 `Authorization` 与 `X-WebMD-*` 请求头。认证边界见[系统设计](system-design.md#应用连接与委托访问)。

---

## 反向代理与日志

### 反向代理配置要点

以 [`deploy/nginx.conf.example`](../deploy/nginx.conf.example) 为模板，将所有 `notes.example.com`（包括 Host 校验）与 TLS 证书路径替换为你的实际配置。无论使用 Nginx、Caddy 还是其他代理，都需满足以下条件：

- **域名与请求头安全**：拒绝未知域名；使用 `$http_host` 保留原始域名及非默认端口；强制覆盖 `X-Forwarded-Proto` 与 `X-Forwarded-For`，并清空客户端传入的 `X-Forwarded-Host`。如前方还有 CDN 或多层代理，请先配置可信代理的真实 IP 解析，不要盲信客户端传入的转发链。
- **保留应用缓存头**：服务端会自动协商压缩文本，对带内容哈希的静态资源设置一年不可变缓存，并对应用入口和 Service Worker 要求重新验证，代理层不应覆盖这些响应头。
- **SSE 长连接**：`/api/sync/events` 是服务器发送事件（SSE）通道，请在该路径关闭代理缓冲与缓存，并设置较长的读写超时（例如 1 小时）。连接偶发中断只影响实时性，不影响数据一致性。

### 结构化日志

- **统一格式**：覆盖启动、请求、后台任务和退出。默认 `pretty` 按「时间 级别 [模块] #请求号 消息 字段」显示，TTY 自动着色；`NO_COLOR` 可关闭颜色，`FORCE_COLOR=1` 可在非 TTY 下启用颜色。`json` 每行输出一个对象，`time` 为 ISO 时间戳，`level` 为字符串；已有采集器依赖 JSON 时请显式设置 `LOG_FORMAT=json`。
- **启动与退出**：默认级别会记录 `server.starting`、各启动阶段和 `server.started`。启动失败时，`server.fatal` 事件中的 `phase`、`code` 和 `hint` 会指出失败阶段、原因和处理建议。
- **请求追踪**：用 `bootId` 区分重启循环。运维人员可以用「设置 → 诊断日志」或响应头中的 `X-Request-ID` 检索单次请求，并查看状态码、耗时、`reasonCode` 和同步结果。浏览器超时且未收到响应时可能没有请求号，也无法仅凭超时断定写入结果。
- **默认过滤**：普通 API 请求最多产生一条 HTTP 结果摘要。独立的安全和管理事件仍可通过同一请求号查询。成功的例行会话复核、容量查询和空轮询默认不显示，慢请求、有效同步和异常仍可查。开启调试级别只会影响此后发生的请求。
- **本地开发输出**：使用 `pnpm dev` 时，并行启动器会给后端输出加 `[api]` 前缀。采集时可直接读取运行 `server-dist/index.js` 的服务进程标准输出。日志配置的开发用法见[开发指南](development.md#快速启动)。
- **日志轮转**：Compose 默认按单文件 10 MiB、保留 3 份进行轮转；pnpm 部署请由进程管理器或系统日志服务负责轮转。日志脱敏规则与运维边界见[系统设计](system-design.md#日志与运维责任)。
- **维护命令输出**：备份与存储维护的成功结果以 JSON 写入标准输出，便于脚本读取；失败诊断按 `LOG_FORMAT` 写入标准错误，并以非零状态退出。

### Docker 日志为空或启动失败

如果容器启动异常或看不到预期日志，按以下步骤排查：

1. **检查容器是否存在**

   在 Compose 目录执行：

   ```bash
   docker compose ps -a notes
   ```

   如果没有列出容器，先检查当前目录的 Compose 项目名、Docker context 以及启动命令的错误输出。

2. **拉取历史日志**

   ```bash
   docker compose logs --timestamps --tail=100 notes
   ```

   追加 `-f` 可持续跟踪新日志（注意：健康检查成功时不会额外写日志）。

3. **检查容器状态与健康探针**

   将第一步查到的容器名称替换下面的 `notes-1`：

   ```bash
   docker inspect --format 'state={{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}} restarts={{.RestartCount}} driver={{.HostConfig.LogConfig.Type}} health={{json .State.Health}}' notes-1
   ```

   核对退出码、是否 OOM、重启次数、日志驱动以及健康探针输出。探针在容器内访问 `PORT`；若探针显示健康但宿主机无法访问，请检查端口映射与反向代理。

4. **临时开启调试日志**

   在 `.env` 中取消注释 `LOG_LEVEL` 并设为 `debug`，运行 `docker compose up -d --no-deps notes` 使其生效。排查完成后恢复原配置并重复该命令。

> [!WARNING]
> `.mint-notes.lock/` 是新版存放数据目录锁的固定目录。进程退出后系统会释放锁，目录和其中的文件应保留。出现 `STORAGE_IN_USE_STOP_SERVICE_FIRST` 时，停止正在使用同一数据目录的其他服务或维护任务后重试。
>
> 从旧版升级时，如果 `STORAGE_LOCK_INVALID` 对应数据目录里的旧版 `.mint-notes.lock` 普通文件，先停止旧容器，并确认其他容器、宿主机进程和维护任务已停止，再将该普通文件改名归档并启动新版。数据库、WAL 和备份应保留。

---

## 备份

完整的容灾备份应同时覆盖两层：

1. **服务端密文数据库**：用于完整恢复多用户账户、同步状态、历史与附件。
2. **用户侧明文导出（Markdown / ZIP）**：作为独立于系统之外的可移植备份。恢复密钥需单独妥善保管。

> [!CAUTION]
> SQLite 运行在预写日志（WAL）模式下，**严禁直接复制正在运行的 `notes.sqlite` 文件**，否则可能得到损坏的备份。请务必使用内置在线备份命令。

### 执行在线备份

**Docker 部署：**

```bash
docker compose exec notes node server-dist/backup.js
docker compose cp notes:/data/backups/mint-notes-YYYY-MM-DDTHH-MM-SS-sssZ.sqlite ./backups/
```

**pnpm 部署（在项目根目录以服务账户运行）：**

```bash
NODE_ENV=production pnpm backup
```

默认输出到 `/data/backups`（可通过 `BACKUP_DIR` 覆盖）。备份命令完成后会打印文件路径和 SHA-256 摘要；将备份拷贝到异地后请重新校验摘要，并确保应用数据目录之外至少保留一份加密副本。

### 自动轮转与旧备份纳管

每次备份通过完整性校验并生成摘要清单后，系统会自动按以下策略保留各时间桶内的最新一份：

- **每日**：保留 7 份
- **每周**：保留 4 份
- **每月**：保留 12 份

自动轮转仅清理带有有效程序清单且摘要匹配的备份；升级前生成的无清单备份和 `pre-*` 迁移／维护备份不会被自动删除。异地备份的生命周期需由运维方自行管理。

如需将早期无清单的旧备份纳入轮转，先预览结果，确认无误后再执行写入（不加 `--apply` 不会修改或删除任何文件）：

```bash
# 预览当前备份目录状态
pnpm storage:maintenance backup-retention --backup-dir /data/backups

# 预览将旧备份纳管后的轮转计划
pnpm storage:maintenance backup-retention --backup-dir /data/backups --adopt

# 正式执行纳管与轮转
pnpm storage:maintenance backup-retention --backup-dir /data/backups --adopt --apply
```

---

## 恢复与升级

### 从备份恢复数据

1. **先在隔离环境演练**：将已校验的备份放入空目录作为 `/data/notes.sqlite`，启动测试实例后，逐项验证健康检查、多账户登录、恢复密钥重置、同步、附件、历史版本、管理员隔离以及重新备份。仅能打开库或通过健康检查不足以证明数据完整可恢复。
2. **保护现场并停机**：替换生产库前，先做一次最终在线备份，然后停止应用服务，并在验证完成前保留原数据文件。
3. **使用维护工具恢复（先预览、后执行）**：

   ```bash
   # 预览恢复计划
   pnpm storage:maintenance restore --data-dir /data --source /data/backups/mint-notes-YYYY-MM-DDTHH-MM-SS-sssZ.sqlite

   # 正式执行恢复
   pnpm storage:maintenance restore --data-dir /data --source /data/backups/mint-notes-YYYY-MM-DDTHH-MM-SS-sssZ.sqlite --apply
   ```

   该工具会自动校验备份完整性、在暂存库中轮换同步世代（epoch）、保留旧库副本并完成原子替换。

   - **Docker 环境**：先执行 `docker compose stop notes`，再运行 `docker compose run --rm --no-deps notes node server-dist/storageCli.js restore --data-dir /data --source /data/backups/<备份文件名>.sqlite --apply`。
   - **手动恢复注意**：如果未用上述工具而是手动在停机后复制了备份文件，**启动服务前必须执行** `rotate-epoch --data-dir /data --apply`，否则客户端的旧同步状态会与恢复后的数据库冲突。
   - **恢复后检查应用连接**：备份包含当时的应用连接记录；恢复旧备份可能让此前撤销的应用连接重新生效，恢复后请及时在客户端检查并撤销不再需要的旧连接。

> [!WARNING]
> 应用进程与维护工具共用数据目录锁，服务运行期间会拒绝停机维护操作。请勿手工修改 `PRAGMA user_version`，也不要删除仍有活动连接的 WAL 文件。

### 常规升级步骤

- **Docker 部署**：先执行在线备份 → 如固定了版本标签则更新 `docker-compose.yml` 中的标签 → 执行 `docker compose pull && docker compose up -d` 拉取并重启容器（若采用源码本地构建，则更新源码后执行 `docker compose up --build -d`）。
- **pnpm 部署**：先执行在线备份 → 在独立目录检出新版本标签，依次执行 `pnpm --filter mint-notes... install --frozen-lockfile`、`pnpm build`（带 `APP_VERSION`）与 `pnpm prune --prod` → 停止旧服务、切换工作目录并启动新版本 → 确认业务正常后再清理旧构建目录。
- **回退至使用 PID 锁的旧版**：确认服务、维护任务全部停止后，将新版 `.mint-notes.lock/` 目录改名归档，旧版会在原路径创建自己的锁文件。涉及数据库版本回退时，按[备份恢复流程](#从备份恢复数据)恢复旧版支持的数据库。

> [!TIP]
> **iOS 主屏幕应用提示**：iOS 的 PWA 主屏幕图标可能会缓存安装时的状态栏配置，单纯刷新页面或更新 Service Worker 不一定生效。如需重新添加到主屏幕，请先确认所有编辑与附件已同步并导出备份，再从 Safari 打开更新后的站点重新添加；切勿在仍有未同步内容时移除应用或清除站点数据。

### 版本升级说明

升级到当前版本时，请注意以下数据结构与协议变更：

- **数据库自动迁移（schema v2–v9 → v10）**：
  - 服务端在执行结构变更前，会自动创建并校验 `backups/pre-schema10.sqlite` 及其摘要，再于同一事务内完成迁移，不批量重加密既有密文、历史、密钥或待同步记录。
  - 若校验或迁移失败，服务会中止启动并完整保留原库与备份。该固定备份不会被覆盖，重试前请先妥善保全。
  - 浏览器数据库继续沿用 `webmd-notes-v2`（内部版本 `10`），通用应用缓存版本为 `v4`。更早期的 v2 前数据库不自动删除，请按旧版本导出迁移。
- **同步协议升级（v3）与会话更新**：
  - 请同步升级服务端与前端。旧版浏览器及 v1/v2 应用接口会收到 HTTP `426` 升级提示，不会清除本地缓存或凭据。
  - 独立的 `MintNotesOpenClaw` 插件按[应用接口适配](application-connections.md)自行升级，不作为本体发布前置条件。既有应用密钥、对象 AAD、操作 ID 与附件 URL 保持兼容，首次解锁仍需核对旧附件归属。
  - 从 schema v2–v5 升级会结束旧版在线会话。已验证的本机缓存仍支持离线解锁，联网后可用主密码登录并勾选「记住设备」重新授权。
- **长文分块同步与存储配额**：
  - 升级后，长笔记会在实际编辑正文时自动转换为分块格式；旧笔记可读且历史快照格式不变。
  - 由于自动历史和应用编辑前快照仍上传完整正文，编辑单次总流量不一定总是减少。首版暂不自动回收无引用的旧正文块，其空间仍计入总配额；若需紧急停止新笔记的格式转换，可设 `NOTE_BODY_CHUNKING=false`（已分块笔记仍可正常读写）。
- **回收磁盘物理空间（停机压缩）**：
  - 清理数据释放的是逻辑配额，SQLite 通常会复用空闲页而不立即缩小文件体积。如需收缩物理文件，请停机后使用压缩命令（执行前会自动创建维护前备份并做完整性检查），不要在定时任务中频繁执行全库 `VACUUM`：

    ```bash
    pnpm storage:maintenance compact --data-dir /data
    pnpm storage:maintenance compact --data-dir /data --apply
    ```

- **版本回退要求**：
  - 如需回退到不支持当前数据库结构或 v3 同步的旧版本，**切勿只回退程序文件**。必须先保全升级后的数据库与客户端待同步内容，再整体恢复升级前备份并执行 `rotate-epoch`；来自新时间线的本地内容将由客户端以独立恢复副本保留。
