import cookie from "@fastify/cookie";
import compress from "@fastify/compress";
import rateLimit from "@fastify/rate-limit";
import Fastify, { LogController, type FastifyInstance } from "fastify";
import { registerEndpointRoutes } from "./account/endpoints.js";
import { registerProfileAssetRoutes } from "./account/profileAssets.js";
import { registerRecoveryKeyRoutes } from "./account/recoveryKeyRoutes.js";
import { registerAccountRoutes } from "./account/routes.js";
import { registerAdminRoutes } from "./admin/routes.js";
import { registerApplicationRoutes } from "./applications/routes.js";
import { registerAttachmentRoutes } from "./attachments/routes.js";
import { registerBrowserSessionRoutes } from "./auth/browserRoutes.js";
import { registerOriginProtection } from "./auth/originProtection.js";
import { registerPasskeyRoutes } from "./auth/passkeyRoutes.js";
import { registerReauthRoutes } from "./auth/reauthRoutes.js";
import { registerRecoveryRoutes } from "./auth/recoveryRoutes.js";
import { registerAuthRoutes } from "./auth/routes.js";
import { createSessionService } from "./auth/sessionService.js";
import { createTotpService } from "./auth/totpService.js";
import { loadServerConfig, type ServerConfig } from "./config.js";
import { openDatabase, type AppDatabase } from "./database.js";
import { registerHistoryRoutes } from "./history/routes.js";
import {
  createLoggerOptions,
  type LogDestination,
  type ReportStartup,
  LogReferenceFactory,
  registerHttpLogging,
  serverRequestId
} from "./logging.js";
import { startMaintenanceJobs } from "./maintenance.js";
import { registerSecurityHeaders } from "./securityHeaders.js";
import { acquireStorageLock } from "./storageLock.js";
import { registerProtocolGate } from "./sync/protocol.js";
import { registerSyncRoutes } from "./sync/routes.js";
import { SyncEventHub } from "./syncEvents.js";
import { registerWebRoutes } from "./web.js";

export interface RouteApplicationOptions {
  config?: ServerConfig;
  db?: AppDatabase;
  syncEvents?: SyncEventHub;
  maintenance?: boolean;
  logDestination?: LogDestination;
  bootId?: string;
  reportStartup?: ReportStartup;
}

export async function createRouteApplication(options: RouteApplicationOptions = {}) {
  const config = options.config ?? loadServerConfig();
  const app = Fastify({
    logger: createLoggerOptions({ ...config, bootId: options.bootId }, options.logDestination),
    logController: new LogController({
      disableRequestLogging: true,
      requestIdLogLabel: "requestId"
    }),
    requestIdHeader: false,
    genReqId: serverRequestId,
    trustProxy: config.trustProxy,
    bodyLimit: 2 * 1024 * 1024
  });
  if (!options.db) options.reportStartup?.({ phase: "storage_lock" });
  const releaseStorageLock = options.db ? null : acquireStorageLock(config.dataDirectory);
  let db: AppDatabase | undefined;
  function closeStorage() {
    if (releaseStorageLock) {
      db?.close();
      releaseStorageLock();
    }
  }
  try {
    db = options.db ?? openDatabase(config.dataDirectory, options.reportStartup);
    await configureRoutes(app, db, config, options);
  } catch (error) {
    closeStorage();
    throw error;
  }
  app.addHook("onClose", async () => { closeStorage(); });
  return app;
}

async function configureRoutes(
  app: FastifyInstance,
  db: AppDatabase,
  config: ServerConfig,
  options: RouteApplicationOptions
) {
  options.reportStartup?.({ phase: "app_setup" });
  const syncEvents = options.syncEvents ?? new SyncEventHub();
  const logRefs = new LogReferenceFactory();
  const sessionService = createSessionService(db, config, syncEvents);
  const { authenticate, requireAdmin } = sessionService;

  await app.register(cookie);
  await app.register(compress, { global: true, globalDecompression: false, threshold: 1024 });
  registerHttpLogging(app);
  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer" }, (_request, body, done) => done(null, body));
  await app.register(rateLimit, { global: false });
  await registerSecurityHeaders(app);

  app.decorateRequest("sessionUser", null);
  app.decorateRequest("sessionContext", null);
  app.decorateRequest("applicationPrincipal", null);

  registerOriginProtection(app, config);
  registerProtocolGate(app);
  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?")[0];
    if (request.method === "POST"
      && (["/api/auth/login", "/api/auth/register", "/api/auth/activate", "/api/auth/session/resume", "/api/auth/totp"].includes(path)
        || path.startsWith("/api/auth/passkey/")
        || path.startsWith("/api/auth/recovery/")
        || path === "/api/auth/totp/cancel")
      && request.headers["x-webmd-browser"] !== "1") {
      return reply.code(426).send({ error: "Client upgrade required", code: "BROWSER_UPGRADE_REQUIRED" });
    }
  });

  app.get("/api/health", async () => ({ ok: true }));

  const totpService = createTotpService({ db, config });
  const reauthService = registerReauthRoutes(app, { db, config, sessionService, totpService });
  registerAuthRoutes(app, { db, config, syncEvents, sessionService, totpService, reauthService, logRefs });
  registerBrowserSessionRoutes(app, sessionService, logRefs);
  registerPasskeyRoutes(app, { db, config, sessionService, syncEvents, reauthService });
  registerRecoveryRoutes(app, { db, sessionService, totpService, syncEvents, logRefs });
  registerRecoveryKeyRoutes(app, { db, sessionService, reauthService, logRefs });
  registerAccountRoutes(app, { db, syncEvents, sessionService, reauthService, logRefs });
  registerProfileAssetRoutes(app, { db, config, authenticate });
  registerApplicationRoutes(app, { db, syncEvents, authenticate, config, logRefs });
  registerEndpointRoutes(app, { db, syncEvents, authenticate, logRefs });
  registerSyncRoutes(app, { db, syncEvents, authenticate, config, logRefs });
  registerAttachmentRoutes(app, { db, config, authenticate, logRefs });
  registerAdminRoutes(app, { db, config, syncEvents, requireAdmin, logRefs });
  registerHistoryRoutes(app, { db, config, authenticate, logRefs });

  await registerWebRoutes(app);

  const maintenance = options.maintenance === false
    ? null
    : startMaintenanceJobs(db, syncEvents, app.log);

  app.addHook("preClose", async () => {
    maintenance?.stop();
    syncEvents.shutdown();
  });
}
