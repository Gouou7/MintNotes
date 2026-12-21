import { useEffect, useState, type FormEvent } from "react";
import { KeyRound, Plus, Trash2, X } from "lucide-react";
import { AppIcon } from "../components/AppIcon";
import { AppDialog } from "../components/AppDialog";
import { SettingsButton } from "../components/SettingsButton";
import { SettingsItem } from "../components/SettingsItem";
import { SettingsSection } from "../components/SettingsSection";
import { Alert } from "../components/ui/alert";
import { DialogPresence } from "../components/ui/dialog-presence";
import { Field, FieldLabel } from "../components/ui/field";
import { Input } from "../components/ui/input";
import { Item, ItemContent, ItemMedia } from "../components/ui/item";
import { supportsPasskeys, type AccountPasskey, type PasskeyDirectory } from "../crypto/passkey";
import { translateError, useI18n } from "../i18n";
import type { useAccountCredentials } from "./useAccountCredentials";

type Actions = Pick<ReturnType<typeof useAccountCredentials>,
  "listPasskeys" | "addPasskey" | "revokePasskey" | "enablePasskeyUnlock" | "disablePasskeyUnlock">;

type PasskeyAction =
  | { kind: "add" }
  | { kind: "enable"; key: AccountPasskey }
  | { kind: "disable" }
  | { kind: "revoke"; key: AccountPasskey };

const titles = {
  add: "settings.addPasskey",
  enable: "settings.enablePasskeyUnlock",
  disable: "settings.disablePasskeyUnlock",
  revoke: "settings.revokePasskey"
} as const;

export function PasskeySettings({ actions, online, remembered, localCredentialId }: {
  actions: Actions;
  online: boolean;
  remembered: boolean;
  localCredentialId?: string;
}) {
  const { t, formatDateTime } = useI18n();
  const { listPasskeys, addPasskey, revokePasskey, enablePasskeyUnlock, disablePasskeyUnlock } = actions;
  const [directory, setDirectory] = useState<PasskeyDirectory>();
  const [action, setAction] = useState<PasskeyAction | null>(null);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!online) return;
    let active = true;
    void listPasskeys().then((result) => { if (active) setDirectory(result); }).catch(() => undefined);
    return () => { active = false; };
  }, [listPasskeys, online]);

  const passkeys = directory?.passkeys ?? [];
  if (!directory?.rpId && !passkeys.length && !localCredentialId) return null;
  const capable = supportsPasskeys();

  function open(next: PasskeyAction) {
    setPassword("");
    setName("");
    setError("");
    setAction(next);
  }

  function close() {
    setPassword("");
    setAction(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!action || busy) return;
    setBusy(true);
    setError("");
    try {
      if (action.kind === "add") await addPasskey(name, password);
      else if (action.kind === "enable") await enablePasskeyUnlock(action.key, password);
      else if (action.kind === "disable") await disablePasskeyUnlock(password);
      else {
        await revokePasskey(action.key.id);
        setDirectory((previous) => previous && { ...previous, passkeys: previous.passkeys.filter((key) => key.id !== action.key.id) });
      }
      close();
      void listPasskeys().then(setDirectory).catch(() => undefined);
    } catch (reason) {
      if (!(reason instanceof DOMException && ["AbortError", "NotAllowedError"].includes(reason.name))) {
        setError(translateError(reason, t, "auth.passkeyFailed"));
      }
    } finally {
      setBusy(false);
    }
  }

  return <>
    <SettingsSection title={t("settings.passkeys")}>
      <SettingsItem title={t("settings.passkeyLogin")} description={t("settings.passkeyHelp")}>
        <SettingsButton icon={Plus} type="button" disabled={!online || !capable || !directory?.rpId || busy}
          onClick={() => open({ kind: "add" })}>{t("settings.addPasskey")}</SettingsButton>
      </SettingsItem>
      {passkeys.length > 0 && <div className="session-list settings-list">
        {passkeys.map((key) => (
          <Item className="session-row settings-list-row" key={key.id} render={<article />}>
            <ItemMedia className="settings-list-icon"><AppIcon icon={KeyRound} size={20} /></ItemMedia>
            <ItemContent className="session-details settings-list-details">
              <strong>{key.name}</strong>
              <span>{t("settings.passkeyAdded", { date: formatDateTime(key.createdAt) })}</span>
              {key.lastUsedAt && <small>{t("settings.lastOnline", { date: formatDateTime(key.lastUsedAt) })}</small>}
            </ItemContent>
            <div className="settings-list-actions">
              {localCredentialId === key.id
                ? <SettingsButton icon={KeyRound} type="button" disabled={!online || busy}
                  onClick={() => open({ kind: "disable" })}>{t("settings.disablePasskeyUnlock")}</SettingsButton>
                : <SettingsButton icon={KeyRound} type="button"
                  disabled={!online || !capable || !remembered || key.rpId !== directory?.rpId || busy}
                  onClick={() => open({ kind: "enable", key })}>{t("settings.enablePasskeyUnlock")}</SettingsButton>}
              <SettingsButton icon={Trash2} type="button" variant="destructive" disabled={!online || busy}
                onClick={() => open({ kind: "revoke", key })}>{t("settings.revokePasskey")}</SettingsButton>
            </div>
          </Item>
        ))}
      </div>}
    </SettingsSection>
    <DialogPresence value={action}>{(pending) => <AppDialog className="settings-section pin-change-dialog"
      title={t(titles[pending.kind])} onClose={close} dismissible={!busy}>
      <form className="compact-form" onSubmit={submit}>
        {pending.kind === "revoke"
          ? <p>{t("settings.revokePasskeyHelp", { name: pending.key.name })}</p>
          : <>
            {pending.kind === "add" && <Field><FieldLabel>{t("settings.passkeyName")}
              <Input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} autoFocus />
            </FieldLabel></Field>}
            <Field><FieldLabel>{t("auth.masterPassword")}
              <Input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)}
                required autoFocus={pending.kind !== "add"} />
            </FieldLabel></Field>
          </>}
        {error && <Alert variant="destructive">{error}</Alert>}
        <div className="settings-actions">
          <SettingsButton icon={X} type="button" disabled={busy} onClick={close}>{t("common.cancel")}</SettingsButton>
          <SettingsButton icon={pending.kind === "revoke" ? Trash2 : KeyRound} type="submit"
            variant={pending.kind === "revoke" ? "destructive" : "default"} disabled={busy}>{t(titles[pending.kind])}</SettingsButton>
        </div>
      </form>
    </AppDialog>}</DialogPresence>
  </>;
}
