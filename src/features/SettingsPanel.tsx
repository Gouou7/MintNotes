import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Item, ItemContent, ItemMedia } from "@/components/ui/item";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select } from "@/components/ui/select";
import { Sidebar, SidebarFooter, SidebarHeader } from "@/components/ui/sidebar";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  ArrowLeftRight,
  ArrowUpRight,
  ClipboardList,
  Database,
  ExternalLink,
  Check,
  Copy,
  Download,
  History as HistoryIcon,
  Info,
  KeyRound,
  Keyboard,
  Laptop,
  LogOut,
  Minus,
  Plug,
  Pencil,
  Plus,
  RotateCcw,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Upload,
  UserRound,
  UserRoundCog,
  X
} from "lucide-react";
import { type CSSProperties, type FormEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AppDialog } from "../components/AppDialog";
import { DialogPresence } from "../components/ui/dialog-presence";
import { AppIcon } from "../components/AppIcon";
import { Confirmation, ConfirmationDialog, useConfirmation } from "../components/Confirmation";
import { SettingsButton } from "../components/SettingsButton";
import { SettingsItem } from "../components/SettingsItem";
import { SettingsSection } from "../components/SettingsSection";
import type { ToastTone } from "../components/Toast";
import { DialogCloseButton, DialogTitle } from "../components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import { devicePasskey, hasDevicePin } from "../crypto/deviceUnlock";
import { LANGUAGE_OPTIONS, translateError, useI18n } from "../i18n";
import type { DeviceUnlockCredential } from "../storage/database";
import type { AuthEndpoint, HistorySettings, NoteDownloadMode, OpenDocument, TrustedEndpointsResponse, UiPreferences, User } from "../types";
import { APP_VERSION } from "../version";
import { AdminPanel } from "./AdminPanel";
import { DEFAULT_FONT_SIZE, MAX_FONT_SIZE, MIN_FONT_SIZE, normalizeFontSize } from "./appearance";
import { ApplicationConnectionsSection } from "./applications/ApplicationConnectionsSection";
import { submitFormOnEnter } from "./formKeyboard";
import { normalizeNoteDownloadMode } from "./noteSyncPreferences";
import { downloadRecoveryKey } from "./recoveryKey";
import { useWorkspaceServices } from "./session/workspaceServices";
import { ShortcutsHelpDialog } from "./WorkspaceShortcutList";
import { HistoryStorageSection } from "./storage/HistoryStorageSection";
import { MigrationStorageSection } from "./storage/MigrationStorageSection";
import { RecoveryStorageSection } from "./storage/RecoveryStorageSection";
import { SettingsBackButton, SettingsHeading } from "./SettingsPage";
import { TrashManagerContent, TrashManagerDialog } from "./storage/TrashStorageSection";
import type { StorageStatus } from "./storage/useStorageStatus";
import { LocalStorageSettings, PendingStorage, StorageUsage, SyncStatusSection } from "./storageUsage";
import { type PendingUsernameRecoveryReset, useAccountCredentials } from "./useAccountCredentials";
import { useMediaQuery } from "./useMediaQuery";
import { DiagnosticSection } from "./diagnostics/DiagnosticSection";
import { PasskeySettings } from "./PasskeySettings";
import { PasskeyPasswordRecovery } from "./PasskeyPasswordRecovery";
import { TotpSettings } from "./TotpSettings";

const settingsGroups = [
  { label: "settings.navPreferences", tabs: [
    { id: "general", label: "settings.general", icon: SlidersHorizontal },
    { id: "account", label: "settings.account", icon: UserRoundCog },
    { id: "applications", label: "applications.title", icon: Plug }
  ] },
  { label: "settings.navData", tabs: [
    { id: "storage", label: "settings.syncAndStorage", icon: Database },
    { id: "historyTrash", label: "settings.historyAndTrash", icon: HistoryIcon },
    { id: "migration", label: "settings.importExport", icon: ArrowLeftRight }
  ] },
  { label: "settings.navSystem", tabs: [
    { id: "users", label: "settings.admin", icon: ShieldCheck },
    { id: "diagnostics", label: "diagnostics.title", icon: ClipboardList },
    { id: "about", label: "settings.about", icon: Info }
  ] }
] as const;

type SettingsPage = (typeof settingsGroups)[number]["tabs"][number];
const settingsTabs = settingsGroups.flatMap<SettingsPage>((group) => group.tabs);
export type SettingsTab = SettingsPage["id"];
export type SettingsEntry = SettingsTab | "trash";
type PinDialogMode = "save" | "remove";
type AccountCredentialDialogMode = "password" | "recovery";

function restoreSettingsActionFocus(action: HTMLButtonElement | null) {
  // The parent dialog restores focus to its popup on the first frame after a child closes.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (!action?.isConnected) return;
    const { activeElement, body } = action.ownerDocument;
    if (activeElement === body || activeElement === action.closest(".settings-modal")) {
      action.focus({ preventScroll: true });
    }
  }));
}

export interface SettingsPanelProps {
  initialTab?: SettingsEntry;
  diagnosticFocusId?: string;
  onOpenTrashPage?: () => void;
  confirmationDialog?: ReactNode;
  storageStatus: StorageStatus;
  noteBodies?: { ready: number; total: number; catalogLoading: boolean };
  user: User;
  endpoint: AuthEndpoint;
  credential: DeviceUnlockCredential | null;
  serverSessionVerified: boolean;
  onCredentialChange: (credential: DeviceUnlockCredential | null) => void;
  preferences: UiPreferences;
  onPreferences: (preferences: UiPreferences) => void;
  onLogout: () => Promise<void>;
  onImport: (files: File[]) => Promise<void>;
  onExport: () => Promise<void>;
  onDisplayName: (displayName: string) => void;
  onUsername: (username: string) => void;
  avatarUrl: string | null;
  onAvatarChange: (avatar: { mime: string; data: ArrayBuffer } | null) => void;
  trashItems: OpenDocument[];
  purging: boolean;
  onRestoreTrash: (objectId: string) => Promise<void>;
  onPurgeTrash: (objectId: string) => void;
  onClearTrash: () => void;
  historySettings: HistorySettings;
  onHistorySettings: (settings: HistorySettings) => void;
  onRefreshHistorySettings: () => Promise<HistorySettings>;
  onClearHistory: () => Promise<void>;
  onNotify: (text: string, tone: ToastTone) => void;
}

export function SettingsPanel({
  initialTab = "general",
  diagnosticFocusId,
  onOpenTrashPage,
  confirmationDialog,
  storageStatus,
  noteBodies,
  user,
  endpoint,
  credential,
  serverSessionVerified,
  onCredentialChange,
  preferences,
  onPreferences,
  onDismissibleChange,
  onLogout,
  onImport,
  onExport,
  onDisplayName,
  onUsername,
  avatarUrl,
  onAvatarChange,
  trashItems,
  purging,
  onRestoreTrash,
  onPurgeTrash,
  onClearHistory,
  onClearTrash,
  historySettings,
  onHistorySettings,
  onRefreshHistorySettings,
  onNotify
}: SettingsPanelProps & { onDismissibleChange: (dismissible: boolean) => void }) {
  const { transport: { api }, diagnostics } = useWorkspaceServices();
  const { formatDateTime, setLanguagePreference, t } = useI18n();
  const confirmation = useConfirmation();
  const compactTabs = useMediaQuery("(max-width: 720px)");
  const [selectedTab, setTab] = useState<SettingsTab>(initialTab === "trash" ? "historyTrash" : initialTab);
  const adminVisible = user.role === "admin" && serverSessionVerified;
  const tab = selectedTab === "users" && !adminVisible ? "general" : selectedTab;
  const [trashOpen, setTrashOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const trashTrigger = useRef<HTMLButtonElement>(null);
  const shortcutsTrigger = useRef<HTMLButtonElement>(null);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [displayName, setDisplayName] = useState(user.displayName);
  const [username, setUsername] = useState(user.username);
  const [profileDialogOpen, setProfileDialogOpen] = useState(false);
  const [usernamePassword, setUsernamePassword] = useState("");
  const [usernameRecoveryKey, setUsernameRecoveryKey] = useState("");
  const [usernameDialogOpen, setUsernameDialogOpen] = useState(false);
  const [pendingUsernameRecoveryReset, setPendingUsernameRecoveryReset] = useState<PendingUsernameRecoveryReset | null>(null);
  const [usernameRecoveryConfirmed, setUsernameRecoveryConfirmed] = useState(false);
  const [deviceEndpoints, setDeviceEndpoints] = useState<TrustedEndpointsResponse | null>(null);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [revokingSessionId, setRevokingSessionId] = useState("");
  const [trashRetentionDays, setTrashRetentionDays] = useState<number | null>(30);
  const [pinPassword, setPinPassword] = useState("");
  const [newPin, setNewPin] = useState("");
  const [pinDialogMode, setPinDialogMode] = useState<PinDialogMode | null>(null);
  const [autoLock, setAutoLock] = useState(credential?.autoLockMinutes ?? 0);
  const [recoveryPassword, setRecoveryPassword] = useState("");
  const [newRecoveryKey, setNewRecoveryKey] = useState("");
  useLayoutEffect(() => {
    onDismissibleChange(initialTab === "trash" || !newRecoveryKey);
  }, [initialTab, newRecoveryKey, onDismissibleChange]);
  const [newRecoveryConfirmed, setNewRecoveryConfirmed] = useState(false);
  const [accountCredentialDialogMode, setAccountCredentialDialogMode] = useState<AccountCredentialDialogMode | null>(null);
  const [logoutConfirming, setLogoutConfirming] = useState(false);
  const [totpRevision, setTotpRevision] = useState(0);
  const currentDevices = useRef({ serverSessionVerified, deviceEndpoints, revokingSessionId });
  currentDevices.current = { serverSessionVerified, deviceEndpoints, revokingSessionId };
  const avatarInput = useRef<HTMLInputElement>(null);

  const loadDeviceSessions = async () => {
    if (!credentials.requireServerSession()) return;
    setSessionsLoading(true);
    try { setDeviceEndpoints(await api<TrustedEndpointsResponse>("/api/account/endpoints")); }
    catch (value) { onNotify(translateError(value, t, "notice.loadDevicesFailed"), "warning"); }
    finally { setSessionsLoading(false); }
  };

  const credentials = useAccountCredentials({
    user,
    endpoint,
    credential,
    serverSessionVerified,
    onCredentialChange,
    onDisplayName,
    onUsername,
    onAvatarChange,
    onNotify,
    onPasswordChanged: loadDeviceSessions
  });
  const { busy, setBusy, requireServerSession } = credentials;

  useEffect(() => { setTab(initialTab === "trash" ? "historyTrash" : initialTab); }, [initialTab]);
  useEffect(() => { if (tab === "account" && serverSessionVerified) void loadDeviceSessions(); }, [serverSessionVerified, tab]);
  useEffect(() => {
    if (initialTab === "trash" || tab !== "historyTrash" || !serverSessionVerified) return;
    void onRefreshHistorySettings().catch((value) => {
      onNotify(translateError(value, t, "notice.historySettingsLoadFailed"), "warning");
    });
  }, [initialTab, serverSessionVerified, tab]);
  useEffect(() => {
    if (initialTab === "trash" || !serverSessionVerified) return;
    void api<{ days: number | null }>("/api/account/trash-retention")
      .then((result) => setTrashRetentionDays(result.days))
      .catch((value) => onNotify(translateError(value, t, "notice.loadTrashRetentionFailed"), "warning"));
  }, [initialTab, serverSessionVerified]);

  const updateTrashRetention = async (days: number | null) => {
    if (!requireServerSession()) return;
    const previous = trashRetentionDays;
    setTrashRetentionDays(days);
    setBusy(true);
    try {
      const result = await api<{ days: number | null }>("/api/account/trash-retention", { method: "PATCH", body: JSON.stringify({ days }) });
      setTrashRetentionDays(result.days);
      onNotify(result.days === null ? t("notice.trashForever") : t("notice.trashDeleteAfter", { count: result.days }), "info");
    } catch (value) {
      setTrashRetentionDays(previous);
      const message = translateError(value, t, "notice.saveTrashFailed").replace(/[.。]$/, "");
      onNotify(t("notice.settingRestored", { message }), "warning");
    } finally { setBusy(false); }
  };

  const updateHistorySettings = async (patch: Partial<Pick<HistorySettings, "enabled" | "intervalMinutes" | "retentionDays" | "quotaBytes">>) => {
    if (!requireServerSession()) return false;
    setBusy(true);
    try {
      const result = await api<HistorySettings>("/api/account/note-history-settings", {
        method: "PATCH",
        body: JSON.stringify(patch)
      });
      onHistorySettings(result);
      onNotify(t("notice.historySettingsSaved"), "info");
      return true;
    } catch (value) {
      onNotify(translateError(value, t, "notice.historySettingsSaveFailed"), "warning");
      return false;
    } finally { setBusy(false); }
  };

  const openProfileDialog = () => {
    if (!requireServerSession()) return;
    setDisplayName(user.displayName);
    setUsername(user.username);
    setProfileDialogOpen(true);
  };

  const closeProfileDialog = () => {
    setProfileDialogOpen(false);
    setDisplayName(user.displayName);
    setUsername(user.username);
  };

  const saveDisplayName = async (event: FormEvent) => {
    event.preventDefault();
    const updated = await credentials.saveDisplayName(displayName);
    if (updated) setDisplayName(updated);
  };

  const normalizedUsername = () => username.trim().toLowerCase();

  const beginUsernameChange = (event: FormEvent) => {
    event.preventDefault();
    if (!requireServerSession()) return;
    if (normalizedUsername() === user.username) return;
    setProfileDialogOpen(false);
    setUsernamePassword("");
    setUsernameRecoveryKey("");
    setPendingUsernameRecoveryReset(null);
    setUsernameRecoveryConfirmed(false);
    setUsernameDialogOpen(true);
  };

  const closeUsernameDialog = () => {
    setUsernameDialogOpen(false);
    setUsernamePassword("");
    setUsernameRecoveryKey("");
    setPendingUsernameRecoveryReset(null);
    setUsernameRecoveryConfirmed(false);
    credentials.discardPending();
  };

  const saveUsername = async (event: FormEvent) => {
    event.preventDefault();
    const updated = await credentials.saveUsername(normalizedUsername(), usernamePassword, usernameRecoveryKey);
    if (updated) {
      setUsername(updated);
      closeUsernameDialog();
    }
  };

  const prepareUsernameRecoveryReset = async () => {
    const pending = await credentials.prepareUsernameRecoveryReset(usernamePassword);
    if (pending) {
      setPendingUsernameRecoveryReset(pending);
      setUsernameRecoveryConfirmed(false);
    }
  };

  const saveUsernameWithRecoveryReset = async () => {
    const pending = pendingUsernameRecoveryReset;
    if (!pending || !usernameRecoveryConfirmed) return;
    const updated = await credentials.saveUsernameWithRecoveryReset(normalizedUsername(), usernamePassword, pending);
    if (updated) {
      setUsername(updated);
      closeUsernameDialog();
    }
  };

  const revokeDeviceEndpoint = async (endpointId: string, deviceName: string) => {
    if (!requireServerSession()) return;
    const action = t("settings.signOut");
    if (!await confirmation.request({ title: action, message: t("notice.signOutDeviceConfirm", { device: deviceName }), action, icon: LogOut, destructive: true })) return;
    const latest = currentDevices.current;
    const device = latest.deviceEndpoints?.endpoints.find((entry) => entry.id === endpointId);
    if (!latest.serverSessionVerified || latest.revokingSessionId === endpointId || !latest.deviceEndpoints?.canRevokeOthers || !device || device.current || !(device.active || device.resumable)) return;
    setRevokingSessionId(endpointId);
    try {
      await api(`/api/account/endpoints/${endpointId}`, { method: "DELETE" });
      onNotify(t("notice.deviceSignedOut", { device: deviceName }), "info");
      await loadDeviceSessions();
    } catch (value) { onNotify(translateError(value, t, "notice.deviceSignOutFailed"), "warning"); }
    finally { setRevokingSessionId(""); }
  };

  const removeDeviceEndpoint = async (endpointId: string, deviceName: string) => {
    if (!requireServerSession()) return;
    const action = t("common.remove");
    if (!await confirmation.request({ title: action, message: t("notice.removeDeviceConfirm", { device: deviceName }), action, destructive: true })) return;
    const latest = currentDevices.current;
    const device = latest.deviceEndpoints?.endpoints.find((entry) => entry.id === endpointId);
    if (!latest.serverSessionVerified || latest.revokingSessionId === endpointId || !device || device.current || device.active || device.resumable) return;
    setRevokingSessionId(endpointId);
    try {
      await api(`/api/account/endpoints/${endpointId}`, { method: "DELETE" });
      onNotify(t("notice.deviceRemoved", { device: deviceName }), "info");
      await loadDeviceSessions();
    } catch (value) { onNotify(translateError(value, t, "notice.deviceRemoveFailed"), "warning"); }
    finally { setRevokingSessionId(""); }
  };

  const openPinDialog = (mode: PinDialogMode) => {
    if (!requireServerSession()) return;
    setPinPassword("");
    setNewPin("");
    setPinDialogMode(mode);
  };

  const closePinDialog = () => {
    setPinDialogMode(null);
    setPinPassword("");
    setNewPin("");
    credentials.discardPending();
  };

  const savePin = async (event: FormEvent) => {
    event.preventDefault();
    if (await credentials.savePin(pinPassword, newPin)) closePinDialog();
  };

  const removePin = async (event: FormEvent) => {
    event.preventDefault();
    if (await credentials.removePin(pinPassword)) {
      setAutoLock(0);
      closePinDialog();
    }
  };

  const updateAutoLock = async (minutes: number) => {
    const previous = autoLock;
    setAutoLock(minutes);
    const ok = await credentials.updateAutoLock(minutes);
    if (!ok) setAutoLock(previous);
  };

  const openAccountCredentialDialog = (mode: AccountCredentialDialogMode) => {
    if (!requireServerSession()) return;
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setRecoveryPassword("");
    setNewRecoveryKey("");
    setNewRecoveryConfirmed(false);
    setAccountCredentialDialogMode(mode);
  };

  const closeAccountCredentialDialog = () => {
    setAccountCredentialDialogMode(null);
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setRecoveryPassword("");
    setNewRecoveryKey("");
    credentials.discardPending();
  };

  const changePassword = async (event: FormEvent) => {
    event.preventDefault();
    if (await credentials.changePassword(currentPassword, newPassword, confirmPassword)) {
      closeAccountCredentialDialog();
    }
  };

  const resetRecoveryKey = async (event: FormEvent) => {
    event.preventDefault();
    const code = await credentials.resetRecoveryKey(recoveryPassword);
    if (code) {
      setRecoveryPassword("");
      setNewRecoveryKey(code);
      setNewRecoveryConfirmed(false);
    }
  };

  const contentRef = useRef<HTMLDivElement>(null);
  const changeTab = (next: SettingsTab) => {
    setTab(next);
    if (contentRef.current) contentRef.current.scrollTop = 0;
  };
  const activeTab = settingsTabs.find((entry) => entry.id === tab) ?? settingsTabs[0];
  const currentFontSize = normalizeFontSize(preferences.fontSize);
  const settingsStyle = { "--settings-font-size": currentFontSize + "px" } as CSSProperties;
  const trashProps = { trashItems, purging, onRestoreTrash, onPurgeTrash, onClearTrash, onNotify };
  if (initialTab === "trash") return <TrashManagerContent {...trashProps} confirmationDialog={confirmationDialog} />;

  const showNewPasswordMin = newPassword.length > 0 && newPassword.length < 10;
  const showNewPasswordMismatch = confirmPassword.length > 0 && newPassword !== confirmPassword;
  const backButton = <SettingsBackButton label={t("settings.close")} disabled={Boolean(newRecoveryKey)} />;
  const logoutButton = <SettingsButton icon={LogOut} variant={compactTabs ? "destructive" : "ghost"} className="settings-sign-out"
    onClick={() => setLogoutConfirming(true)}>{t(compactTabs ? "settings.logoutThisDevice" : "app.logout")}</SettingsButton>;

  return <>
    <Tabs value={tab} onValueChange={(value) => changeTab(value as SettingsTab)} orientation={compactTabs ? "horizontal" : "vertical"} className="settings-layout">
      <Sidebar className="settings-sidebar h-auto w-full">
        <SidebarHeader className="p-0">
          {compactTabs && backButton}
          <SettingsHeading className="settings-title"><AppIcon icon={Settings} size={16} />{t("settings.title")}</SettingsHeading>
          {compactTabs && logoutButton}
        </SidebarHeader>
        <ScrollArea className="settings-navigation" header={null}
          viewport={{ className: "settings-navigation-viewport", style: { overflow: compactTabs ? "auto hidden" : "hidden auto" } }}
          contentClassName="settings-navigation-content">
          <TabsList className="settings-tabs" variant="line" aria-label={t("settings.title")}>
            {settingsGroups.map((group) => <div className="settings-tab-group" key={group.label}>
              <span className="settings-tab-group-label" aria-hidden="true">{t(group.label)}</span>
              {group.tabs.filter((entry) => entry.id !== "users" || adminVisible).map((entry) => <TabsTrigger key={entry.id} value={entry.id} className={entry.id === "users" ? "admin-tab" : undefined}>
                <AppIcon icon={entry.icon} data-icon="inline-start" />{t(entry.label)}
              </TabsTrigger>)}
            </div>)}
          </TabsList>
        </ScrollArea>
      </Sidebar>
      <ScrollArea className="settings-main"
        header={<header className="settings-header">
          <h2 className="settings-page-title">{t(activeTab.label)}</h2>
          {!compactTabs && backButton}
        </header>}
        viewport={{ className: "settings-content", ref: contentRef }}
        contentClassName="settings-scroll-content"
      >
        {!serverSessionVerified && <p className="auth-guidance warning">{t("settings.localOnly")}</p>}

        <TabsContent value="general" className="settings-page general-settings">
          <SettingsSection title={t("settings.appearance")}>
            <SettingsItem title={t("language.label")}>{(control) => <Select {...control} aria-label={t("language.selector")} value={preferences.language}
              items={LANGUAGE_OPTIONS.map((option) => option.value === "system" ? { ...option, label: t("language.system") } : option)}
              onValueChange={(language) => { setLanguagePreference(language); onPreferences({ ...preferences, language }); }} />}</SettingsItem>
            <SettingsItem title={t("settings.theme")}>{(control) => <Select {...control} value={preferences.theme}
              items={[
                { value: "system", label: t("settings.themeSystem") },
                { value: "light", label: t("settings.themeLight") },
                { value: "dark", label: t("settings.themeDark") }
              ]} onValueChange={(theme) => onPreferences({ ...preferences, theme })} />}</SettingsItem>
            <SettingsItem title={t("settings.fontSize")} className="font-size-setting">
              <div className="font-size-control" role="group" aria-label={t("settings.fontSize")}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="font-size-reset"
                  disabled={currentFontSize === DEFAULT_FONT_SIZE}
                  title={t("settings.fontSizeDefault", { size: DEFAULT_FONT_SIZE })}
                  aria-label={t("settings.fontSizeDefault", { size: DEFAULT_FONT_SIZE })}
                  onClick={() => onPreferences({ ...preferences, fontSize: DEFAULT_FONT_SIZE })}
                >
                  <AppIcon icon={RotateCcw} size={15} />
                </Button>
                <div className="font-size-stepper">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="font-size-step"
                    disabled={currentFontSize <= MIN_FONT_SIZE}
                    aria-label={t("settings.fontSizeDecrease")}
                    onClick={() => onPreferences({ ...preferences, fontSize: Math.max(MIN_FONT_SIZE, currentFontSize - 1) })}
                  >
                    <AppIcon icon={Minus} size={15} />
                  </Button>
                  <span className="font-size-value">{currentFontSize}px</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="font-size-step"
                    disabled={currentFontSize >= MAX_FONT_SIZE}
                    aria-label={t("settings.fontSizeIncrease")}
                    onClick={() => onPreferences({ ...preferences, fontSize: Math.min(MAX_FONT_SIZE, currentFontSize + 1) })}
                  >
                    <AppIcon icon={Plus} size={15} />
                  </Button>
                </div>
              </div>
            </SettingsItem>
          </SettingsSection>
          <SettingsSection title={t("settings.editor")}>
            <SettingsItem title={t("settings.wrapCodeBlocks")}>{(control) =>
              <Switch className="settings-switch"
                {...control}
                aria-label={t("settings.wrapCodeBlocks")}
                checked={preferences.wrapCodeBlocks}
                onCheckedChange={(checked) => onPreferences({ ...preferences, wrapCodeBlocks: checked })}
              />}
            </SettingsItem>
          </SettingsSection>
          <div className="settings-section settings-card">
            <SettingsItem title={t("app.shortcutsTitle")} description={t("settings.shortcutsHelp")}>
              <SettingsButton ref={shortcutsTrigger} icon={Keyboard} onClick={() => setShortcutsOpen(true)} aria-haspopup="dialog">{t("settings.openShortcuts")}</SettingsButton>
            </SettingsItem>
          </div>
        </TabsContent>

        <TabsContent value="account" className="settings-page security-settings">
          <div className="profile-summary settings-section settings-card">
            <Avatar className="profile-avatar">
              {avatarUrl && <AvatarImage src={avatarUrl} alt={t("settings.currentAvatar")} />}
              <AvatarFallback><AppIcon icon={UserRound} size={30} /></AvatarFallback>
            </Avatar>
            <span className="profile-identity"><strong>{user.displayName}</strong><small>@{user.username}</small></span>
            <SettingsButton icon={Pencil} disabled={busy || !serverSessionVerified} onClick={openProfileDialog}>{t("settings.editProfile")}</SettingsButton>
          </div>
          <PasskeySettings actions={credentials} online={serverSessionVerified} remembered={credential?.mode === "remembered"}
            localCredentialId={devicePasskey(credential)?.credentialId}>{({ login, localUnlock, canRecoverPassword }) => <>
              <SettingsSection title={t("totp.signInSecurity")}>
                <SettingsItem title={t("auth.masterPassword")} description={t("settings.changePasswordHelp")}>
                  <SettingsButton icon={KeyRound} type="button" disabled={busy || !serverSessionVerified} onClick={() => openAccountCredentialDialog("password")}>{t("settings.changePassword")}</SettingsButton>
                  {canRecoverPassword && <PasskeyPasswordRecovery actions={credentials} disabled={busy || !serverSessionVerified}
                    onCommitted={() => setTotpRevision((revision) => revision + 1)} />}
                </SettingsItem>
                <TotpSettings key={totpRevision} actions={credentials} online={serverSessionVerified} />
                {login}
              </SettingsSection>
              <SettingsSection title={t("totp.accountRecovery")}>
                <SettingsItem title={t("settings.recoveryKey")} description={t("settings.recoveryHelp")}>
                  <SettingsButton icon={KeyRound} type="button" disabled={busy || !serverSessionVerified} onClick={() => openAccountCredentialDialog("recovery")}>{t("settings.resetRecovery")}</SettingsButton>
                </SettingsItem>
              </SettingsSection>
              <SettingsSection title={t("totp.localUnlock")}>
                <SettingsItem title={t("settings.devicePin")} description={t(hasDevicePin(credential) ? "settings.pinConfiguredHelp" : "settings.pinHelp")}>
                  <SettingsButton icon={KeyRound} type="button" disabled={busy || !serverSessionVerified} onClick={() => openPinDialog("save")}>{hasDevicePin(credential) ? t("settings.changePin") : t("settings.setPin")}</SettingsButton>
                  {hasDevicePin(credential) && <SettingsButton icon={Trash2} type="button" variant="destructive" disabled={busy || !serverSessionVerified} onClick={() => openPinDialog("remove")}>{t("settings.removePin")}</SettingsButton>}
                </SettingsItem>
                {localUnlock}
                <SettingsItem title={t("settings.autoLockAfter")} description={t("settings.autoLockHelp")}>{(control) => <Select {...control} disabled={busy} value={autoLock}
                  items={[{ value: 0, label: t("settings.offDefault") }, ...[1, 2, 5, 10, 15, 30, 60].map((minutes) => ({
                    value: minutes, label: t(minutes === 1 ? "settings.minute" : "settings.minutes", { count: minutes })
                  }))]} onValueChange={(minutes) => void updateAutoLock(minutes)} />}</SettingsItem>
              </SettingsSection>
            </>}
          </PasskeySettings>
          <SettingsSection title={t("settings.loginDevices")}>
            <p className="settings-help">{t("settings.loginDevicesHelp")}</p>
            {sessionsLoading && !deviceEndpoints && <p className="settings-help">{t("settings.loadingDevices")}</p>}
            {deviceEndpoints && <>
              <p className="settings-help">{t("settings.inactiveDeviceRetention", { count: deviceEndpoints.inactiveRetentionDays })}</p>
              {!deviceEndpoints.canRevokeOthers && deviceEndpoints.endpoints.some((device) => !device.current && (device.active || device.resumable)) && <p className="session-gate">{t("settings.revokeAfter", { date: formatDateTime(deviceEndpoints.revokeEligibleAt) })}</p>}
              <div className="session-list settings-list">
                {deviceEndpoints.endpoints.map((device) => (
                  <Item className={`session-row settings-list-row ${device.current ? "current" : ""}`} key={device.id} render={<article />}>
                    <ItemMedia className="settings-list-icon"><AppIcon icon={Laptop} size={20} /></ItemMedia>
                    <ItemContent className="session-details settings-list-details">
                      <strong>{device.deviceName}{device.current && <Badge variant="outline" render={<em />}>{t("settings.currentDevice")}</Badge>}{device.remembered && <Badge variant="outline" render={<em />}>{t("settings.remembered")}</Badge>}</strong>
                      <span>{t("settings.lastOnline", { date: formatDateTime(device.lastSeenAt) })}</span>
                      <small>{t("settings.deviceDetails", { first: formatDateTime(device.firstSeenAt), last: formatDateTime(device.lastLoginAt), count: device.loginCount, ip: device.ipAddress || t("common.unknown"), status: device.active ? t("settings.deviceActive") : device.resumable ? t("account.deviceResumable") : device.revokedAt ? t("settings.deviceSignedOut") : t("settings.deviceExpired") })}</small>
                    </ItemContent>
                    {!device.current && <div className="settings-list-actions">
                      {device.active || device.resumable
                        ? <SettingsButton icon={LogOut} variant="destructive" className="session-revoke" disabled={!deviceEndpoints.canRevokeOthers || revokingSessionId === device.id} onClick={() => void revokeDeviceEndpoint(device.id, device.deviceName)}>{t("settings.signOut")}</SettingsButton>
                        : <SettingsButton icon={Trash2} className="session-remove" disabled={revokingSessionId === device.id} onClick={() => void removeDeviceEndpoint(device.id, device.deviceName)}>{t("common.remove")}</SettingsButton>}
                    </div>}
                  </Item>
                ))}
              </div>
            </>}
          </SettingsSection>
        </TabsContent>

        <TabsContent value="applications" className="settings-page">
          <ApplicationConnectionsSection userId={user.id} online={serverSessionVerified} onNotify={onNotify} />
        </TabsContent>

        <TabsContent value="storage" className="settings-page note-storage-settings sync-storage-settings">
          <SyncStatusSection status={storageStatus} />
          <SettingsSection title={t("storage.offlineAccess")}>
            <SettingsItem title={t("storage.bodyDownload")} description={t("storage.bodyDownloadHelp")}>{(control) =>
              <Select<NoteDownloadMode> {...control} value={normalizeNoteDownloadMode(preferences.noteDownloadMode)} items={[
                { value: "on-demand", label: t("storage.bodyDemand") },
                { value: "recent", label: t("storage.bodyRecent") },
                { value: "all", label: t("storage.bodyAll") }
              ]} onValueChange={(noteDownloadMode) => onPreferences({ ...preferences, noteDownloadMode })} />}
            </SettingsItem>
            {preferences.noteDownloadMode === "recent" && <SettingsItem title={t("storage.bodyRecentLimit")} description={t("storage.bodyRecentLimitHelp")}>{(control) =>
              <Input key={preferences.recentNoteDownloadLimit ?? 20} {...control} type="number" min={1} max={200} step={1} defaultValue={preferences.recentNoteDownloadLimit ?? 20}
                onBlur={(event) => {
                  const count = event.currentTarget.valueAsNumber;
                  if (Number.isInteger(count) && count >= 1 && count <= 200) onPreferences({ ...preferences, recentNoteDownloadLimit: count });
                  else event.currentTarget.value = String(preferences.recentNoteDownloadLimit ?? 20);
                }} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />}
            </SettingsItem>}
            {noteBodies && <p className="settings-help">{noteBodies.catalogLoading ? t("storage.loadingCatalog") : t("storage.bodyCoverage", { count: noteBodies.ready, total: noteBodies.total })}</p>}
          </SettingsSection>
          <StorageUsage status={storageStatus} />
          <LocalStorageSettings status={storageStatus} />
          <RecoveryStorageSection userId={user.id} onNotify={onNotify} />
        </TabsContent>

        <TabsContent value="historyTrash" className="settings-page note-storage-settings history-trash-settings">
          <HistoryStorageSection historySettings={historySettings} busy={busy} serverSessionVerified={serverSessionVerified} updateHistorySettings={updateHistorySettings} onClearHistory={onClearHistory} />
          <SettingsSection title={t("settings.trash")}>
            <SettingsItem title={t("settings.autoDelete")} description={t("settings.trashHelp")}>{(control) => <Select {...control} disabled={busy || !serverSessionVerified}
              value={trashRetentionDays ?? "never"} items={[
                ...[7, 30, 90, 180, 365].map((days) => ({ value: days, label: t(days === 30 ? "settings.daysDefault" : "settings.days", { count: days }) })),
                { value: "never", label: t("settings.keepForever") }
              ]} onValueChange={(days) => void updateTrashRetention(days === "never" ? null : days)} />}</SettingsItem>
            <SettingsItem title={t("settings.deletedItems")} description={trashItems.length ? t("settings.trashItemCount", { count: trashItems.length }) : t("settings.trashEmpty")}>
              {trashItems.length > 0 && <SettingsButton icon={Trash2} variant="destructive" disabled={purging} onClick={onClearTrash}>{t("settings.clearTrash")}</SettingsButton>}
              <SettingsButton ref={trashTrigger} icon={ArrowUpRight} onClick={onOpenTrashPage ?? (() => setTrashOpen(true))} aria-haspopup={onOpenTrashPage ? undefined : "dialog"}>{t("settings.openTrash")}</SettingsButton>
            </SettingsItem>
          </SettingsSection>
        </TabsContent>

        <TabsContent value="migration" className="settings-page note-storage-settings">
          <MigrationStorageSection onImport={onImport} onExport={onExport} onNotify={onNotify} />
        </TabsContent>

        <TabsContent value="diagnostics" className="settings-page">
          {tab === "diagnostics" && <DiagnosticSection log={diagnostics} focusId={diagnosticFocusId} confirm={confirmation.request} />}
        </TabsContent>

        <TabsContent value="about" className="settings-page about-settings">
          <section className="settings-section settings-card about-overview">
            <img className="settings-brand-icon" src="/icon.svg" alt="" />
            <div className="about-product">
              <h3>Mint Notes</h3>
              <p>{t("settings.aboutTagline")}</p>
            </div>
            <Badge variant="secondary" aria-label={t("settings.version")}>{APP_VERSION}</Badge>
          </section>
          <SettingsSection title={t("settings.acknowledgements")}>
            <p className="settings-help">{t("settings.aboutHelp")}</p>
            <ul className="about-credits">
              <li><span><strong>typora-web</strong><span>{t("settings.editorCoreOrigin")}</span></span><a className="settings-about-link" href="https://github.com/Yuyz0112/typora-web" target="_blank" rel="noreferrer" aria-label="typora-web"><AppIcon icon={ExternalLink} size={16} /></a></li>
              <li><span><strong>KaTeX</strong><span>{t("settings.mathFormulaRendering")}</span></span><a className="settings-about-link" href="https://katex.org/" target="_blank" rel="noreferrer" aria-label="KaTeX"><AppIcon icon={ExternalLink} size={16} /></a></li>
              <li><span><strong>Mermaid</strong><span>{t("settings.diagramRendering")}</span></span><a className="settings-about-link" href="https://mermaid.js.org/" target="_blank" rel="noreferrer" aria-label="Mermaid"><AppIcon icon={ExternalLink} size={16} /></a></li>
              <li><span><strong>shadcn/ui</strong><span>{t("settings.uiComponentLibrary")}</span></span><a className="settings-about-link" href="https://ui.shadcn.com/" target="_blank" rel="noreferrer" aria-label="shadcn/ui"><AppIcon icon={ExternalLink} size={16} /></a></li>
              <li><span><strong>Lucide React</strong><span>{t("settings.iconLibrary")}</span></span><a className="settings-about-link" href="https://lucide.dev" target="_blank" rel="noreferrer" aria-label="Lucide React"><AppIcon icon={ExternalLink} size={16} /></a></li>
            </ul>
          </SettingsSection>
          <SettingsSection title={t("settings.projectAndLicenses")}>
            <ul className="about-credits">
              <li><strong>{t("settings.projectHome")}</strong><a className="settings-about-link" href="https://github.com/Gouou7/MintNotes" target="_blank" rel="noreferrer" aria-label={t("settings.projectHome")}><AppIcon icon={ExternalLink} size={16} /></a></li>
              <li><strong>{t("settings.thirdPartyNotices")}</strong><a className="settings-about-link" href="/THIRD_PARTY_NOTICES.txt" target="_blank" rel="noreferrer" aria-label={t("settings.thirdPartyNotices")}><AppIcon icon={ExternalLink} size={16} /></a></li>
            </ul>
          </SettingsSection>
        </TabsContent>

        {adminVisible && <TabsContent value="users" className="admin-settings"><AdminPanel currentUser={user} onNotify={onNotify} /></TabsContent>}
      </ScrollArea>
      {!compactTabs && <SidebarFooter className="settings-logout-section flex-row">{logoutButton}</SidebarFooter>}
    </Tabs>

    <DialogPresence value={profileDialogOpen}>{() => <AppDialog className="danger-confirm profile-edit-dialog settings-section" title={t("settings.editProfile")} onClose={closeProfileDialog} dismissible={!busy}>
      <div className="profile-avatar-editor">
        <strong>{t("settings.avatar")}</strong>
        <Avatar className="profile-avatar">
          {avatarUrl && <AvatarImage src={avatarUrl} alt={t("settings.currentAvatar")} />}
          <AvatarFallback><AppIcon icon={UserRound} size={44} /></AvatarFallback>
        </Avatar>
        <input ref={avatarInput} type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif" hidden onChange={(event) => { const file = event.target.files?.[0]; if (file) void credentials.uploadAvatar(file); event.target.value = ""; }} />
        <div className="settings-actions">
          <SettingsButton icon={Upload} type="button" className="profile-action-button" disabled={busy || !serverSessionVerified} onClick={() => avatarInput.current?.click()}>{t(avatarUrl ? "settings.changeAvatar" : "settings.uploadAvatar")}</SettingsButton>
          {avatarUrl && <SettingsButton icon={Trash2} type="button" variant="destructive" className="profile-action-button" disabled={busy || !serverSessionVerified} onClick={() => void credentials.removeAvatar()}>{t("settings.removeAvatar")}</SettingsButton>}
        </div>
      </div>
      <form className="compact-form profile-field-form" onSubmit={saveDisplayName}>
        <Field><FieldLabel>{t("settings.name")}<Input value={displayName} onChange={(event) => setDisplayName(event.target.value)} autoFocus required /></FieldLabel></Field>
        <SettingsButton type="submit" icon={Pencil} variant="default" className="profile-action-button" disabled={busy || displayName === user.displayName}>{t("settings.changeDisplayName")}</SettingsButton>
      </form>
      <form className="compact-form profile-field-form" onSubmit={beginUsernameChange}>
        <Field><FieldLabel>{t("auth.username")}<Input value={username} onChange={(event) => setUsername(event.target.value)} pattern="[a-z0-9][a-z0-9._-]{2,47}" autoComplete="username" required /></FieldLabel></Field>
        <p className="settings-help">{t("settings.changeUsernameHelp")}</p>
        <SettingsButton type="submit" icon={Pencil} variant="default" className="profile-action-button" disabled={busy || normalizedUsername() === user.username}>{t("settings.changeUsername")}</SettingsButton>
      </form>
      <div className="settings-actions profile-dialog-footer">
        <SettingsButton icon={X} type="button" className="profile-action-button" disabled={busy} onClick={closeProfileDialog}>{t("common.close")}</SettingsButton>
      </div>
    </AppDialog>}</DialogPresence>

    <DialogPresence value={usernameDialogOpen}>{() => <AppDialog className="danger-confirm username-change-dialog settings-section" title={pendingUsernameRecoveryReset ? t("settings.saveReplacementRecovery") : t("settings.verifyUsernameChange")} onClose={closeUsernameDialog} dismissible={!busy}>
      {!pendingUsernameRecoveryReset ? <>
        <p>{t("settings.usernameVerificationHelp")}</p>
        <form className="compact-form" onSubmit={saveUsername}>
          <Field><FieldLabel>{t("auth.currentPassword")}<Input type="password" value={usernamePassword} onChange={(event) => setUsernamePassword(event.target.value)} autoComplete="current-password" autoFocus required /></FieldLabel></Field>
          <Field><FieldLabel>{t("auth.recoveryKey")}<Input type="password" value={usernameRecoveryKey} onChange={(event) => setUsernameRecoveryKey(event.target.value)} autoComplete="off" required /></FieldLabel></Field>
          <div className="settings-actions">
            <SettingsButton icon={KeyRound} type="button" disabled={busy || !usernamePassword} onClick={() => void prepareUsernameRecoveryReset()}>{t("settings.resetRecoveryAndContinue")}</SettingsButton>
            <SettingsButton type="submit" icon={Check} variant="default" disabled={busy}>{t("settings.confirmUsernameChange")}</SettingsButton>
          </div>
        </form>
      </> : <>
        <p>{t("settings.replacementRecoveryHelp")}</p>
        <div className="recovery-result">
          <Textarea readOnly rows={3} value={pendingUsernameRecoveryReset.recoveryCode} />
          <div className="settings-actions">
            <SettingsButton icon={Copy} type="button" onClick={() => void navigator.clipboard.writeText(pendingUsernameRecoveryReset.recoveryCode)}>{t("common.copy")}</SettingsButton>
            <SettingsButton icon={Download} type="button" onClick={() => downloadRecoveryKey(normalizedUsername(), pendingUsernameRecoveryReset.recoveryCode)}>{t("common.download")}</SettingsButton>
          </div>
          <label className="recovery-confirm">
            <Checkbox checked={usernameRecoveryConfirmed} onCheckedChange={(checked) => setUsernameRecoveryConfirmed(checked)} />
            <span>{t("auth.recovery.confirm")}</span>
          </label>
        </div>
        <div className="settings-actions">
          <SettingsButton icon={X} type="button" disabled={busy} onClick={closeUsernameDialog}>{t("common.cancel")}</SettingsButton>
          <SettingsButton icon={Check} type="button" variant="default" disabled={busy || !usernameRecoveryConfirmed} onClick={() => void saveUsernameWithRecoveryReset()}>{t("settings.finishUsernameChange")}</SettingsButton>
        </div>
      </>}
    </AppDialog>}</DialogPresence>

    <DialogPresence value={pinDialogMode}>{(mode) => <AppDialog className="danger-confirm pin-change-dialog settings-section" title={t(mode === "save" ? (hasDevicePin(credential) ? "settings.changePin" : "settings.setPin") : "settings.removePin")} onClose={closePinDialog} dismissible={!busy}>
      <p>{t(mode === "save" ? "settings.pinVerificationHelp" : "settings.removePinHelp")}</p>
      {mode === "save" ? (
        <form className="compact-form" onSubmit={savePin}>
          <Field><FieldLabel>{t("auth.masterPassword")}<Input type="password" autoComplete="current-password" value={pinPassword} onChange={(event) => setPinPassword(event.target.value)} onKeyDown={submitFormOnEnter} enterKeyHint="next" autoFocus required /></FieldLabel></Field>
          <Field><FieldLabel>{t("settings.newPin")}<Input type="password" minLength={4} value={newPin} onChange={(event) => setNewPin(event.target.value)} onKeyDown={submitFormOnEnter} enterKeyHint="done" placeholder={t("settings.pinMin")} required /></FieldLabel></Field>
          <div className="settings-actions">
            <SettingsButton icon={X} type="button" disabled={busy} onClick={closePinDialog}>{t("common.cancel")}</SettingsButton>
            <SettingsButton icon={KeyRound} type="submit" variant="default" disabled={busy}>{hasDevicePin(credential) ? t("settings.changePin") : t("settings.setPin")}</SettingsButton>
          </div>
        </form>
      ) : (
        <form className="compact-form" onSubmit={removePin}>
          <Field><FieldLabel>{t("auth.masterPassword")}<Input type="password" autoComplete="current-password" value={pinPassword} onChange={(event) => setPinPassword(event.target.value)} autoFocus required /></FieldLabel></Field>
          <div className="settings-actions">
            <SettingsButton icon={X} type="button" disabled={busy} onClick={closePinDialog}>{t("common.cancel")}</SettingsButton>
            <SettingsButton icon={KeyRound} type="submit" variant="destructive" disabled={busy}>{t("settings.removePin")}</SettingsButton>
          </div>
        </form>
      )}
    </AppDialog>}</DialogPresence>

    <DialogPresence value={accountCredentialDialogMode}>{(mode) => <AppDialog className="danger-confirm account-credential-dialog settings-section" title={t(mode === "password" ? "settings.changePassword" : "settings.resetRecovery")} onClose={closeAccountCredentialDialog} dismissible={!busy && !newRecoveryKey}>
      {mode === "password" ? <>
        <p>{t("settings.changePasswordHelp")}</p>
        <form className="compact-form" onSubmit={changePassword}>
          <Field><FieldLabel>{t("auth.currentPassword")}<Input type="password" autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} onKeyDown={submitFormOnEnter} enterKeyHint="next" autoFocus required /></FieldLabel></Field>
          <Field>
            <FieldLabel>{t("auth.newMasterPassword")}<Input type="password" autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} onKeyDown={submitFormOnEnter} enterKeyHint="next" required /></FieldLabel>
            {showNewPasswordMin && <p className="settings-help" role="status">{t("auth.newPasswordMin")}</p>}
          </Field>
          <Field>
            <FieldLabel>{t("auth.confirmNewPassword")}<Input type="password" autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} onKeyDown={submitFormOnEnter} enterKeyHint="done" required /></FieldLabel>
            {showNewPasswordMismatch && <p className="settings-help" role="status">{t("auth.newPasswordMismatch")}</p>}
          </Field>
          <div className="settings-actions">
            <SettingsButton icon={X} type="button" disabled={busy} onClick={closeAccountCredentialDialog}>{t("common.cancel")}</SettingsButton>
            <SettingsButton icon={KeyRound} type="submit" variant="default" disabled={busy}>{t("settings.changePassword")}</SettingsButton>
          </div>
        </form>
      </> : !newRecoveryKey ? <>
        <p>{t("settings.recoveryHelp")}</p>
        <form className="compact-form" onSubmit={resetRecoveryKey}>
          <Field><FieldLabel>{t("auth.currentPassword")}<Input type="password" autoComplete="current-password" value={recoveryPassword} onChange={(event) => setRecoveryPassword(event.target.value)} autoFocus required /></FieldLabel></Field>
          <div className="settings-actions">
            <SettingsButton icon={X} type="button" disabled={busy} onClick={closeAccountCredentialDialog}>{t("common.cancel")}</SettingsButton>
            <SettingsButton icon={KeyRound} type="submit" variant="default" disabled={busy}>{t("settings.resetRecovery")}</SettingsButton>
          </div>
        </form>
      </> : <>
        <p>{t("settings.recoveryHelp")}</p>
        <div className="recovery-result">
          <strong>{t("settings.recoveryShownOnce")}</strong>
          <Textarea readOnly rows={3} value={newRecoveryKey} />
          <div className="settings-actions">
            <SettingsButton icon={Copy} type="button" onClick={() => void navigator.clipboard.writeText(newRecoveryKey)}>{t("common.copy")}</SettingsButton>
            <SettingsButton icon={Download} type="button" onClick={() => downloadRecoveryKey(user.username, newRecoveryKey)}>{t("common.download")}</SettingsButton>
          </div>
          <label className="recovery-confirm">
            <Checkbox checked={newRecoveryConfirmed} onCheckedChange={(checked) => setNewRecoveryConfirmed(checked)} />
            <span>{t("auth.recovery.confirm")}</span>
          </label>
          <div className="settings-actions">
            <SettingsButton icon={Check} type="button" variant="default" disabled={!newRecoveryConfirmed} onClick={closeAccountCredentialDialog}>{t("settings.savedRecovery")}</SettingsButton>
          </div>
        </div>
      </>}
    </AppDialog>}</DialogPresence>

    <DialogPresence value={logoutConfirming}>{() => <ConfirmationDialog className="logout-confirm" title={t("settings.logoutTitle")}
      message={t("settings.logoutWarning")} action={t("app.logout")} icon={LogOut} destructive
      onCancel={() => setLogoutConfirming(false)} onConfirm={() => void onLogout()}
      extraActions={<Button type="button" variant="secondary" onClick={() => void onExport()}><AppIcon icon={Download} data-icon="inline-start" />{t("storage.exportAll")}</Button>}>
      <PendingStorage status={storageStatus} />
      {logoutConfirming && confirmationDialog}
    </ConfirmationDialog>}</DialogPresence>

    <DialogPresence value={shortcutsOpen} onExitComplete={() => restoreSettingsActionFocus(shortcutsTrigger.current)}>{() =>
      <ShortcutsHelpDialog onClose={() => setShortcutsOpen(false)} />
    }</DialogPresence>
    <DialogPresence value={trashOpen} onExitComplete={() => restoreSettingsActionFocus(trashTrigger.current)}>{() =>
      <TrashManagerDialog {...trashProps} style={settingsStyle} onClose={() => setTrashOpen(false)} confirmationDialog={trashOpen ? confirmationDialog : null} />
    }</DialogPresence>
    <Confirmation current={confirmation.current} />
    {!logoutConfirming && !trashOpen && confirmationDialog}
  </>;
}
