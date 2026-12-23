import { Spinner } from "@/components/ui/spinner";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { AuthScreen } from "./features/AuthScreen";
import { LockScreen } from "./features/LockScreen";
import { AccountChooser } from "./features/session/AccountChooser";
import { AppFailure, AppFailureBoundary } from "./features/diagnostics/AppFailureBoundary";
import { SidebarAccountSwitcher } from "./features/session/SidebarAccountSwitcher";
import { useSessionController } from "./features/session/useSessionController";
import { WorkspaceServicesContext } from "./features/session/workspaceServices";
import { useToastNotifications } from "./features/vault/useToastNotifications";
import { useI18n } from "./i18n";
import { useDatabaseUpgrade } from "./storage/useDatabaseUpgrade";
import { devicePasskeys, hasDevicePin } from "./crypto/deviceUnlock";
import { supportsPasskeys } from "./crypto/passkey";

const VaultApp = lazy(() => import("./features/vault/VaultApp").then((module) => ({ default: module.VaultApp })));

export default function App() {
  const { t } = useI18n();
  const databaseBlocked = useDatabaseUpgrade();
  const session = useSessionController();
  const { workspace, locked, restoring, chooser, login } = session;
  const workspaceId = workspace?.id;
  const workspaceVisible = !chooser && !login;
  const [readyWorkspaceId, setReadyWorkspaceId] = useState<string>();
  const onWorkspaceLoadingChange = useCallback((loading: boolean) => {
    setReadyWorkspaceId(loading ? undefined : workspaceId);
  }, [workspaceId]);
  const loadingWorkspace = workspaceVisible && workspaceId !== undefined && readyWorkspaceId !== workspaceId;
  const loadingMessage = restoring ? t("lock.restoring") : loadingWorkspace ? t("app.loadingNotes") : null;
  const { showMessage, clearMessages } = useToastNotifications();
  const transitionError = !databaseBlocked && !restoring && !chooser ? session.error : null;
  useEffect(() => {
    if (!transitionError) return;
    showMessage(t(transitionError === "reauth" ? "account.reauth" : "account.switchFailed"), "critical");
    return clearMessages;
  }, [transitionError, t, showMessage, clearMessages]);
  if (databaseBlocked) return <AppFailure reason="DATABASE_UPGRADE_BLOCKED">{t("storage.upgradeBlocked")}</AppFailure>;

  const selection = !restoring && chooser && <AccountChooser
    accounts={session.accounts} currentId={session.selectedId} busy={session.busy} error={session.error}
    onChoose={session.choose} onLogin={session.beginLogin} onBack={workspace || locked ? session.cancelChooser : undefined}
  />;

  return <>
    {loadingMessage && <main className="loading-shell fixed inset-0">
      <Spinner className="spinner" aria-hidden="true" />
      <p role="status">{loadingMessage}</p>
    </main>}
    {!restoring && workspace && <div className="h-full" hidden={!workspaceVisible}>
      <WorkspaceServicesContext.Provider value={workspace}>
        <AppFailureBoundary key={workspace.id} log={workspace.diagnostics} onFailure={() => onWorkspaceLoadingChange(false)}>
          <Suspense fallback={null}>
            <VaultApp {...workspace.account} serverSessionVerified={session.online} sessionVerifying={session.verifying} visible={workspaceVisible}
              onLoadingChange={onWorkspaceLoadingChange}
              onCredentialChange={(credential) => session.updateAccount(credential, true)}
              onDisplayNameChange={(displayName) => session.updateAccount({ displayName })}
              onUsernameChange={(username) => session.updateAccount({ username })}
              onLock={(reason) => void session.close("lock", reason)} onLogout={() => session.close("logout")}
              renderAccountSwitcher={session.canSwitch && workspaceVisible ? (avatarUrl) => <SidebarAccountSwitcher
                accounts={session.accounts} current={workspace.account} currentAvatarUrl={avatarUrl} busy={session.busy}
                onOpen={session.refreshAccounts} onChoose={session.choose} onLogin={session.beginLogin}
              /> : undefined}
              registerClose={session.registerClose}
            />
          </Suspense>
        </AppFailureBoundary>
      </WorkspaceServicesContext.Provider>
    </div>}
    {selection}
    {!restoring && (!workspace || login) && !chooser && (locked?.credential && !login
      ? <LockScreen key={locked.user.id} user={locked.user}
          browserOnline={session.browserOnline} onPin={session.unlock} onPasswordLogin={session.beginLogin}
          hasPin={hasDevicePin(locked.credential)} onPasskey={devicePasskeys(locked.credential).length > 0 && supportsPasskeys() ? session.unlockWithPasskey : undefined}
          autoPasskeyOnMount={session.lockReason === "startup" || session.lockReason === "switch"}
          onSwitch={session.canSwitch ? session.showChooser : undefined}
          onLogout={() => session.close("logout")} />
      : <AuthScreen onUnlocked={session.handleUnlocked} getWorker={session.getAuthWorker}
          runAuthentication={session.runAuthentication} initialUsername={locked?.user.username} initialRememberDevice={locked?.endpoint.remembered}
          onBack={session.canSwitch && (workspace || locked || session.accounts.length) ? session.cancelLogin : undefined}
          offlineUnavailable={!session.browserOnline} />)}
  </>;
}
