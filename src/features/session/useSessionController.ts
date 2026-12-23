import { useEffect, useRef, useState } from "react";
import { ApiError, createApiClient } from "../../api";
import { createCryptoClient, type CryptoClient } from "../../crypto/client";
import {
  clearPinRefreshGrant, clearPendingEndpointRevocation, devicePasskeys, dropRevokedDevicePasskeys,
  flushPendingEndpointRevocations, getDeviceUnlock, getRememberedOfflineDevice, grantPinRefresh,
  rememberDeviceUnlock, requiresDeviceUnlock, restoreDeviceUnlock, syncDevicePasskeys,
  unlockDeviceWithPasskey, unlockDeviceWithPin, updateVerifiedDeviceSession, verifiedSessionForCredential
} from "../../crypto/deviceUnlock";
import { requestAnyLocalPasskey, type PasskeyDirectory } from "../../crypto/passkey";
import { deleteLocalUserData, localDb, type DeviceUnlockCredential } from "../../storage/database";
import { createDiagnosticStorage } from "../../storage/diagnostics";
import type { AuthEndpoint, BrowserSession, User } from "../../types";
import { awaitClosedWorkspaces, browserAction, readSelection, requestSessionContext, retainWorkspace, shareSessionContext, subscribeToSelection, supportsAccountSwitching, writeSelection } from "./browserCoordinator";
import { enrollDevice, requestSession } from "./deviceSession";
import type { WorkspaceServices } from "./workspaceServices";
import { diagnosticAlreadyReported, DiagnosticLog } from "../diagnostics/log";

type Account = { user: User; endpoint: AuthEndpoint; credential: DeviceUnlockCredential | null };
export type LockReason = "startup" | "switch" | "manual" | "idle";
type CloseWorkspace = (discard: boolean) => Promise<boolean>;
interface Runtime extends WorkspaceServices {
  id: string;
  generation: string;
  account: Account;
  online: BrowserSession | null;
  release(): void;
  abort: AbortController;
}
const linkKey = "webmd-active-browser-session-v1";
type SessionLink = { userId: string; endpointId: string; generation: string; sessionId: string };

function readSessionLink(): SessionLink | null {
  try { return JSON.parse(sessionStorage.getItem(linkKey) ?? "null") as SessionLink | null; }
  catch { return null; }
}

function linkFor(account: Account, generation?: string) {
  const link = readSessionLink();
  return link?.userId === account.user.id && link.endpointId === account.endpoint.id && link.generation === generation
    ? link : null;
}

function isReload() {
  return (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload";
}

async function listAccounts(): Promise<Account[]> {
  return (await localDb.deviceCredentials.toArray()).flatMap((credential) => {
    const verified = verifiedSessionForCredential(credential);
    return verified ? [{ user: verified.user, endpoint: verified.endpoint, credential }] : [];
  });
}

export function useSessionController() {
  const [workspace, setWorkspace] = useState<Runtime | null>(null);
  const [locked, setLocked] = useState<Account | null>(null);
  const [lockReason, setLockReason] = useState<LockReason>("startup");
  const lockAccount = (account: Account | null, reason: LockReason = "manual") => {
    setLocked(account);
    if (account) setLockReason(reason);
  };
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [chooser, setChooser] = useState(false);
  const [login, setLogin] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"switchFailed" | "reauth" | null>(null);
  const [online, setOnline] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [browserOnline, setBrowserOnline] = useState(navigator.onLine);
  const current = useRef<Runtime | null>(null);
  const closeHandler = useRef<CloseWorkspace | null>(null);
  const closeFlight = useRef<Promise<boolean> | null>(null);
  const authWorker = useRef<CryptoClient | null>(null);
  const verifyFlight = useRef(false);
  const verifyPending = useRef(false);
  const changing = useRef(false);
  const lastPasskeyUnlockId = useRef<string | undefined>(undefined);
  const workspaceVisible = useRef(false);
  workspaceVisible.current = !chooser && !login && !restoring;

  useEffect(() => {
    const report = (error: unknown) => {
      if (workspaceVisible.current && !diagnosticAlreadyReported(error)) {
        current.current?.diagnostics?.fail("app", { phase: "app", reason: "UNEXPECTED_ERROR" }, 1, error);
      }
    };
    const onError = (event: ErrorEvent) => { if (event instanceof ErrorEvent) report(event.error); };
    const onRejection = (event: PromiseRejectionEvent) => report(event.reason);
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
      const instance = current.current;
      current.current = null;
      instance?.abort.abort();
      instance?.diagnostics?.dispose();
      instance?.cryptoClient.dispose();
      instance?.release();
      authWorker.current?.dispose();
      authWorker.current = null;
    };
  }, []);

  const refreshAccounts = async () => {
    const entries = await listAccounts();
    setAccounts(entries);
    return entries;
  };

  function leaveWorkspace(discard = false) {
    if (closeFlight.current) return closeFlight.current;
    const instance = current.current;
    if (!instance) return Promise.resolve(true);
    const task = (async () => {
      if (closeHandler.current && !await closeHandler.current(discard)) return false;
      current.current = null;
      instance.abort.abort();
      instance.diagnostics?.dispose();
      instance.cryptoClient.dispose();
      clearPinRefreshGrant();
      sessionStorage.removeItem(linkKey);
      setWorkspace(null);
      setOnline(false);
      setVerifying(false);
      lockAccount(requiresDeviceUnlock(instance.account.credential) ? instance.account : null, "manual");
      instance.release();
      return true;
    })().finally(() => { closeFlight.current = null; });
    closeFlight.current = task;
    return task;
  }

  async function closeForChange(discard = false, retainTabSession = false) {
    const selection = await readSelection();
    if (!selection?.userId) return;
    const link = readSessionLink();
    const sessionId = current.current?.online?.sessionId ?? link?.sessionId;
    changing.current = true;
    try {
      await writeSelection({ ...selection, closing: true });
      if (!await leaveWorkspace(discard)) throw new Error("Local save failed");
      await awaitClosedWorkspaces(selection.generation);
    } catch (reason) {
      await writeSelection({ ...selection, closing: false });
      throw reason;
    } finally { changing.current = false; }
    if (!retainTabSession && sessionId && navigator.onLine) {
      const transport = createApiClient();
      transport.bindSession(sessionId);
      await transport.api("/api/auth/session/close", {
        method: "POST", signal: AbortSignal.timeout(2500)
      }).catch(() => undefined);
    }
    const next = { userId: selection.userId, generation: crypto.randomUUID() };
    await writeSelection(next);
    sessionStorage.removeItem(linkKey);
    if (retainTabSession && link?.userId === next.userId) {
      sessionStorage.setItem(linkKey, JSON.stringify({ ...link, generation: next.generation }));
    }
  }

  async function mountWorkspace(account: Account, worker: CryptoClient, session: BrowserSession | null, allowPinRefresh = true) {
    let selection = await readSelection();
    if (!selection || selection.userId !== account.user.id || selection.closing) {
      selection = { userId: account.user.id, generation: crypto.randomUUID() };
      await writeSelection(selection);
    }
    if (session) {
      const credential = await updateVerifiedDeviceSession(session.user, session.endpoint).catch(() => undefined);
      account = { user: session.user, endpoint: session.endpoint, credential: credential ?? account.credential };
    }
    const release = await retainWorkspace(selection.generation);
    const abort = new AbortController();
    const instance: Runtime = {
      id: crypto.randomUUID(), generation: selection.generation, account, online: session, release, abort,
      cryptoClient: worker,
      transport: createApiClient({ requireSession: true, signal: abort.signal, onInvalid: () => {
        if (current.current !== instance) return;
        instance.online = null;
        instance.transport.bindSession(undefined);
        sessionStorage.removeItem(linkKey);
        setOnline(false);
        void reverify();
      } })
    };
    instance.transport.bindSession(session?.sessionId);
    if (session) storeSessionLink(instance, session);
    if (allowPinRefresh && account.credential && requiresDeviceUnlock(account.credential)) {
      await grantPinRefresh(account.credential, worker, selection.generation);
    }
    instance.diagnostics = new DiagnosticLog(createDiagnosticStorage(account.user.id, worker));
    current.current = instance;
    setSelectedId(account.user.id);
    setLocked(null);
    setChooser(false);
    setLogin(false);
    setError(null);
    setOnline(Boolean(session));
    setVerifying(!session && account.credential?.mode === "remembered" && navigator.onLine && document.visibilityState !== "hidden");
    setWorkspace(instance);
  }

  function storeSessionLink(instance: Runtime, session: BrowserSession) {
    sessionStorage.setItem(linkKey, JSON.stringify({
      userId: session.user.id, endpointId: session.endpoint.id,
      sessionId: session.sessionId, generation: instance.generation
    } satisfies SessionLink));
  }

  async function connect(account: Account, worker: CryptoClient) {
    if (!navigator.onLine) return null;
    const selection = await readSelection();
    const previous = linkFor(account, selection?.generation)?.sessionId;
    try {
      await flushPendingEndpointRevocations();
      return await requestSession(account, worker, previous);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status < 500 && reason.status !== 429) throw reason;
      return null;
    }
  }

  async function checkDeviceTrust(account: Account, session: BrowserSession, usedPasskeyId?: string, signal?: AbortSignal) {
    const passkeys = devicePasskeys(account.credential);
    const passkeyIds = passkeys.map((entry) => entry.credentialId);
    const grant = session.endpoint.remembered ? await localDb.deviceGrants.get(account.user.id) : undefined;
    const grantId = grant?.passkeyId && grant.endpointId === account.endpoint.id ? grant.id : undefined;
    if (!usedPasskeyId && !passkeyIds.length && !grantId) return { usedRevoked: false, revokedIds: [] as string[] };
    const transport = createApiClient({ requireSession: true, signal });
    transport.bindSession(session.sessionId);
    const result = await transport.api<{ passkeyValid: boolean; grantValid: boolean; validPasskeyIds?: string[] }>("/api/auth/device/status", {
      method: "POST",
      body: JSON.stringify({
        passkeyId: usedPasskeyId,
        passkeyIds: passkeyIds.length ? passkeyIds : undefined,
        grantId
      })
    });
    if (!result.grantValid) throw new ApiError("Device verification required", 401, { code: "DEVICE_REAUTH_REQUIRED" });
    const validSet = result.validPasskeyIds ? new Set(result.validPasskeyIds) : null;
    const revokedIds = validSet ? passkeyIds.filter((id) => !validSet.has(id)) : [];
    const usedRevoked = Boolean(usedPasskeyId && !result.passkeyValid);
    if (usedRevoked && !revokedIds.includes(usedPasskeyId!)) revokedIds.push(usedPasskeyId!);
    return { usedRevoked, revokedIds };
  }

  async function syncAccountPasskeys(
    account: Account,
    session: BrowserSession,
    worker: CryptoClient,
    generation?: string,
    signal?: AbortSignal
  ): Promise<DeviceUnlockCredential | null> {
    try {
      const transport = createApiClient({ requireSession: true, signal });
      transport.bindSession(session.sessionId);
      const directory = await transport.api<PasskeyDirectory>("/api/account/passkeys");
      return await syncDevicePasskeys(account.user.id, account.endpoint.id, directory, worker, generation) ?? account.credential;
    } catch {
      return account.credential;
    }
  }

  async function removeRevokedLocalMethods(account: Account, revokedIds: string[]) {
    if (!revokedIds.length) return account.credential;
    return await dropRevokedDevicePasskeys(account.user.id, account.endpoint.id, revokedIds) ?? null;
  }

  async function reverify() {
    const instance = current.current;
    if (!navigator.onLine || document.visibilityState === "hidden") {
      if (current.current === instance) setVerifying(false);
      return;
    }
    if (verifyFlight.current) {
      if (instance && !instance.online) verifyPending.current = true;
      return;
    }
    verifyFlight.current = true;
    verifyPending.current = false;
    if (instance && !instance.online) setVerifying(true);
    try {
      if (current.current !== instance) return;
      if (!instance) {
        await flushPendingEndpointRevocations();
        return;
      }
      const selection = await readSelection();
      if (current.current !== instance || instance.abort.signal.aborted || selection?.closing || selection?.generation !== instance.generation) return;
      try {
        await flushPendingEndpointRevocations(instance.abort.signal);
        if (current.current !== instance || instance.abort.signal.aborted) return;
        const expiresAt = instance.online?.expiresAt;
        const renew = instance.online?.endpoint.remembered && !!expiresAt && Date.parse(expiresAt) - Date.now() < 30 * 86_400_000;
        const previous = instance.online?.sessionId ?? linkFor(instance.account, instance.generation)?.sessionId;
        const session = await requestSession(instance.account, instance.cryptoClient, previous, renew, instance.abort.signal);
        if (current.current !== instance || instance.abort.signal.aborted) return;
        if (!session) {
          if (!await getDeviceUnlock(instance.account.user.id, instance.account.endpoint.id)) {
            await browserAction(async () => {
              if (current.current === instance && !instance.abort.signal.aborted) await invalidateTrust(instance.account);
            });
          } else if (instance.account.credential?.mode === "session") {
            await browserAction(async () => {
              if (current.current === instance && !instance.abort.signal.aborted && await leaveWorkspace()) setLogin(true);
            });
          } else if (!await localDb.deviceGrants.get(instance.account.user.id)) {
            setError("reauth");
          }
          return;
        }
        const trust = await checkDeviceTrust(instance.account, session, lastPasskeyUnlockId.current, instance.abort.signal);
        if (current.current !== instance || instance.abort.signal.aborted) return;
        if (trust.usedRevoked) {
          await browserAction(async () => {
            if (current.current !== instance || instance.abort.signal.aborted) return;
            const credential = await removeRevokedLocalMethods(instance.account, trust.revokedIds);
            lastPasskeyUnlockId.current = undefined;
            instance.account = { ...instance.account, credential };
            instance.online = null;
            instance.transport.bindSession(undefined);
            setOnline(false);
            if (!await leaveWorkspace()) return;
            if (credential && requiresDeviceUnlock(credential)) lockAccount(instance.account, "manual");
            else setLogin(true);
            setError("reauth");
          });
          return;
        }
        if (trust.revokedIds.length) {
          const credential = await removeRevokedLocalMethods(instance.account, trust.revokedIds);
          if (current.current !== instance || instance.abort.signal.aborted) return;
          instance.account = { ...instance.account, credential };
          if (!credential) {
            await browserAction(async () => {
              if (current.current !== instance || instance.abort.signal.aborted) return;
              instance.online = null;
              instance.transport.bindSession(undefined);
              setOnline(false);
              if (!await leaveWorkspace()) return;
              setLogin(true);
              setError("reauth");
            });
            return;
          }
        }
        const syncedCredential = await syncAccountPasskeys(instance.account, session, instance.cryptoClient, instance.generation, instance.abort.signal);
        if (current.current !== instance || instance.abort.signal.aborted) return;
        if (syncedCredential !== instance.account.credential) {
          instance.account = { ...instance.account, credential: syncedCredential };
          setWorkspace({ ...instance });
        }
        instance.online = session;
        if (JSON.stringify(instance.account.user) !== JSON.stringify(session.user)) {
          const credential = await updateVerifiedDeviceSession(session.user, session.endpoint).catch(() => undefined);
          if (current.current !== instance || instance.abort.signal.aborted) return;
          instance.account = { user: session.user, endpoint: session.endpoint, credential: credential ?? instance.account.credential };
          setWorkspace({ ...instance });
        }
        instance.transport.bindSession(session.sessionId);
        storeSessionLink(instance, session);
        setOnline(true);
      } catch (reason) {
        if (current.current !== instance || instance.abort.signal.aborted) return;
        if (reason instanceof ApiError && reason.data.code === "DEVICE_REAUTH_REQUIRED") {
          await browserAction(async () => {
            if (current.current === instance && !instance.abort.signal.aborted) await invalidateTrust(instance.account);
          });
        }
      }
    } catch {
      // The local workspace remains available when coordination is temporarily unavailable.
    } finally {
      verifyFlight.current = false;
      if (verifyPending.current) {
        verifyPending.current = false;
        void reverify();
      } else if (current.current === instance) {
        setVerifying(false);
      }
    }
  }

  async function forgetTrust(account: Account) {
    await localDb.transaction("rw", localDb.deviceCredentials, localDb.deviceGrants, localDb.pendingDeviceGrants, async () => {
      await localDb.deviceCredentials.delete(account.user.id);
      await localDb.deviceGrants.delete(account.user.id);
      await localDb.pendingDeviceGrants.delete(account.user.id);
    });
  }

  async function invalidateTrust(account: Account) {
    await forgetTrust(account);
    const instance = current.current;
    if (instance?.account.user.id === account.user.id) {
      instance.online = null;
      instance.transport.bindSession(undefined);
      setOnline(false);
    }
    setError("reauth");
    if ((await readSelection())?.userId === account.user.id) {
      try { await closeForChange(); }
      catch { return; } // Keep unsaved content accessible until the workspace can close safely.
    }
    setLocked(null);
    setChooser((await refreshAccounts()).length > 0);
  }

  async function openAccount(
    account: Account,
    pin?: string,
    allowReload = false,
    passkeyUnlock?: { credentialId: string; rpId: string; prf: ArrayBuffer }
  ) {
    const credential = account.credential;
    if (!credential) return;
    const worker = createCryptoClient();
    try {
      const selection = await readSelection();
      if (passkeyUnlock) {
        if (!await unlockDeviceWithPasskey(
          credential,
          passkeyUnlock.credentialId,
          passkeyUnlock.rpId,
          passkeyUnlock.prf,
          worker,
          selection?.generation
        )) return "invalid";
        lastPasskeyUnlockId.current = passkeyUnlock.credentialId;
      } else if (pin !== undefined) {
        const link = linkFor(account, selection?.generation);
        const result = await unlockDeviceWithPin(account.user.id, account.endpoint.id, pin, worker, link?.sessionId);
        if (result === "invalid") return "invalid";
        if (result === "exhausted") {
          if (navigator.onLine) void flushPendingEndpointRevocations();
          await invalidateTrust(account);
          return "exhausted";
        }
        lastPasskeyUnlockId.current = undefined;
      } else if (!await restoreDeviceUnlock(account.user.id, account.endpoint.id, allowReload, worker, selection?.generation)) {
        if (requiresDeviceUnlock(credential)) lockAccount(account, "startup");
        else { setLogin(true); setError("reauth"); }
        return;
      }
      if (credential.mode === "remembered") {
        await mountWorkspace(account, worker, null, true);
        void reverify();
        return "ok";
      }
      let session: BrowserSession | null;
      try {
        session = await connect(account, worker);
        if (session) {
          const trust = await checkDeviceTrust(account, session, passkeyUnlock?.credentialId);
          if (trust.usedRevoked) {
            const updated = await removeRevokedLocalMethods(account, trust.revokedIds);
            lastPasskeyUnlockId.current = undefined;
            account = { ...account, credential: updated };
            lockAccount(updated && requiresDeviceUnlock(updated) ? account : null, "manual");
            if (!updated || !requiresDeviceUnlock(updated)) setLogin(true);
            setError("reauth");
            return;
          }
          if (trust.revokedIds.length) {
            const updated = await removeRevokedLocalMethods(account, trust.revokedIds);
            account = { ...account, credential: updated };
            if (!updated) {
              setLocked(null);
              setLogin(true);
              setError("reauth");
              return;
            }
          }
          const synced = await syncAccountPasskeys(account, session, worker, selection?.generation);
          account = { ...account, credential: synced };
        }
      } catch (reason) {
        if (!(reason instanceof ApiError) || reason.data.code !== "DEVICE_REAUTH_REQUIRED") throw reason;
        await invalidateTrust(account);
        return;
      }
      if (!session) {
        setLogin(true);
        return;
      }
      await mountWorkspace(account, worker, session, true);
      return "ok";
    } finally {
      if (current.current?.cryptoClient !== worker) worker.dispose();
    }
  }

  useEffect(() => {
    let active = true;
    void browserAction(async () => {
      if (!active) return;
      let selection = await readSelection();
      if (selection?.closing) {
        selection = { userId: selection.userId, generation: crypto.randomUUID() };
        await writeSelection(selection);
      }
      const entries = await refreshAccounts();
      if (!active) return;
      const remembered = selection ? entries.find((entry) => entry.user.id === selection?.userId)
        : (await getRememberedOfflineDevice())?.session;
      let account: Account | undefined = remembered && {
        user: remembered.user, endpoint: remembered.endpoint,
        credential: await getDeviceUnlock(remembered.user.id, remembered.endpoint.id) ?? null
      };
      if (!account && selection?.userId) {
        const stored = await getDeviceUnlock(selection.userId);
        if (stored?.verifiedSession && stored.mode === "session" && navigator.onLine) {
          const previous = readSessionLink();
          const sessionId = previous?.generation === selection.generation && previous.userId === selection.userId
            ? previous.sessionId : await requestSessionContext(selection.generation);
          if (sessionId) {
            sessionStorage.setItem(linkKey, JSON.stringify({
              userId: stored.userId, endpointId: stored.endpointId, generation: selection.generation, sessionId
            } satisfies SessionLink));
            account = { user: stored.verifiedSession.user, endpoint: stored.verifiedSession.endpoint, credential: stored };
          }
        }
      }
      setSelectedId(selection?.userId ?? account?.user.id ?? null);
      if (account?.credential && active) await openAccount(account, undefined, isReload());
      else setChooser(entries.length > 0);
    }).catch(() => { if (active) setError("switchFailed"); })
      .finally(() => { if (active) setRestoring(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const check = async () => {
      if (changing.current) return;
      const instance = current.current;
      const selection = await readSelection();
      if (instance && (selection?.closing || selection?.generation !== instance.generation)) {
        if (await leaveWorkspace()) {
          setSelectedId(selection?.userId ?? null);
          setChooser(true);
          await refreshAccounts();
        }
      }
    };
    const wake = () => {
      setBrowserOnline(navigator.onLine);
      void check().then(reverify).catch(() => undefined);
    };
    const stopSharing = shareSessionContext((generation) => {
      const instance = current.current;
      if (!changing.current && instance?.generation === generation) return instance.online?.sessionId;
    });
    const unsubscribe = subscribeToSelection(() => { void check().catch(() => undefined); });
    const interval = window.setInterval(wake, 30_000);
    window.addEventListener("online", wake);
    window.addEventListener("offline", wake);
    window.addEventListener("pageshow", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      unsubscribe();
      stopSharing();
      window.clearInterval(interval);
      window.removeEventListener("online", wake);
      window.removeEventListener("offline", wake);
      window.removeEventListener("pageshow", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, []);

  async function action<T>(task: () => Promise<T>) {
    setBusy(true);
    setError(null);
    try { return await browserAction(task); }
    finally { setBusy(false); }
  }

  const showChooser = () => {
    setError(null);
    setLogin(false);
    setChooser(true);
    void refreshAccounts().catch(() => setError("switchFailed"));
  };

  const choose = (account: Account) => action(async () => {
    if (current.current?.account.user.id === account.user.id) {
      setChooser(false);
      return;
    }
    const selection = await readSelection();
    if (selection?.userId !== account.user.id) await closeForChange();
    const credential = await getDeviceUnlock(account.user.id, account.endpoint.id);
    if (!credential) { await refreshAccounts(); return; }
    const target = { ...account, credential };
    setChooser(false);
    if (requiresDeviceUnlock(credential)) lockAccount(target, "switch");
    else { setLocked(null); await openAccount(target); }
  }).catch(() => setError("switchFailed"));

  async function runAuthentication<T>(task: () => Promise<T>, expectedGeneration?: string | null): Promise<T> {
    return action(async () => {
      if (expectedGeneration !== undefined && ((await readSelection())?.generation ?? null) !== expectedGeneration) {
        throw new Error("Browser account changed");
      }
      try { await closeForChange(); }
      catch { throw new Error("Browser account change blocked"); }
      if (navigator.onLine) await flushPendingEndpointRevocations();
      return task();
    });
  }

  async function handleUnlocked(session: BrowserSession, worker: CryptoClient, authSecret?: string, source?: "passkey") {
    if (!session.sessionId) throw new Error("Browser session unavailable");
    const verified = await requestSession(session, worker, session.sessionId);
    if (!verified) throw new Error("Browser session unavailable");
    lastPasskeyUnlockId.current = undefined;
    let credential: DeviceUnlockCredential | null = await rememberDeviceUnlock(
      session.user, session.endpoint, session.endpoint.remembered ? "remembered" : "session", worker, true
    );
    await clearPendingEndpointRevocation(session.endpoint.id);
    if (session.endpoint.remembered && authSecret) await enrollDevice(session, worker, authSecret);
    if (!session.endpoint.remembered) await localDb.deviceGrants.delete(session.user.id);
    let account: Account = { user: session.user, endpoint: session.endpoint, credential };
    const trust = await checkDeviceTrust(account, verified);
    if (trust.revokedIds.length) {
      credential = await removeRevokedLocalMethods(account, trust.revokedIds);
      account = { ...account, credential };
    }
    credential = await syncAccountPasskeys(account, verified, worker);
    await mountWorkspace({ ...account, credential }, worker, verified, true);
    authWorker.current = null;
    await refreshAccounts();
  }

  const beginLogin = () => {
    setChooser(false);
    setLogin(true);
    setError(null);
  };

  const getAuthWorker = () => authWorker.current ??= createCryptoClient();

  const close = (reason: "lock" | "logout", lockSource: "manual" | "idle" = "manual") => action(async () => {
    const account = current.current?.account ?? locked;
    if (!account) return;
    const selection = await readSelection();
    const sessionId = current.current?.online?.sessionId ?? linkFor(account, selection?.generation)?.sessionId;
    if (selection?.userId === account.user.id) await closeForChange(reason === "logout", reason === "lock" && account.credential?.mode === "session");
    if (reason === "logout") {
      const grant = await localDb.deviceGrants.get(account.user.id);
      await deleteLocalUserData(account.user.id, {
        userId: account.user.id, endpointId: account.endpoint.id,
        grantId: grant?.endpointId === account.endpoint.id ? grant.id : undefined, sessionId, createdAt: new Date().toISOString()
      });
      if (selection?.userId === account.user.id) {
        await writeSelection({ userId: null, generation: crypto.randomUUID() });
      }
      if (navigator.onLine) void flushPendingEndpointRevocations();
      setLocked(null);
      setChooser((await refreshAccounts()).length > 0);
      setSelectedId(null);
      return;
    }
    lockAccount(account, lockSource);
  }).catch(() => setError("switchFailed"));

  const unlock = (pin: string) => action(async () => {
    if (!locked) return;
    const selection = await readSelection();
    if (selection?.userId !== locked.user.id) await closeForChange();
    return openAccount(locked, pin);
  });

  const unlockWithPasskey = async (signal?: AbortSignal) => {
    const account = locked;
    const passkeys = devicePasskeys(account?.credential);
    if (!account || !passkeys.length) return;
    const selection = await readSelection();
    const result = await requestAnyLocalPasskey(passkeys, signal);
    try {
      return await action(async () => {
        const selected = await readSelection();
        if (current.current || selected?.closing || selected?.generation !== selection?.generation) return;
        return openAccount(account, undefined, false, result);
      });
    } finally {
      if (result.prf.byteLength) new Uint8Array(result.prf).fill(0);
    }
  };

  const updateAccount = (update: Partial<User> | DeviceUnlockCredential | null, isCredential = false) => {
    const instance = current.current;
    if (!instance) return;
    if (isCredential) {
      instance.account = { ...instance.account, credential: update as DeviceUnlockCredential | null };
    } else {
      instance.account = { ...instance.account, user: { ...instance.account.user, ...update } };
      if (instance.online) void updateVerifiedDeviceSession(instance.account.user, instance.account.endpoint).catch(() => undefined);
    }
    setWorkspace({ ...instance });
  };

  return {
    workspace, locked, lockReason, accounts, selectedId, chooser, login, restoring, busy, error, online, verifying, browserOnline,
    canSwitch: supportsAccountSwitching(), refreshAccounts, showChooser, choose, beginLogin, getAuthWorker, runAuthentication, handleUnlocked,
    close, unlock, unlockWithPasskey, updateAccount, registerClose: (handler: CloseWorkspace | null) => { closeHandler.current = handler; },
    cancelChooser: () => { setChooser(false); setError(null); },
    cancelLogin: () => {
      authWorker.current?.dispose();
      authWorker.current = null;
      setLogin(false);
      if (!current.current) showChooser();
    }
  };
}
