import { useState, type FormEvent, type ReactNode } from "react";
import { KeyRound, ShieldCheck, X } from "lucide-react";
import { SettingsButton } from "../components/SettingsButton";
import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Field, FieldLabel } from "../components/ui/field";
import { Input } from "../components/ui/input";
import { translateError, useI18n } from "../i18n";
import { submitFormOnEnter } from "./formKeyboard";
import type { ReauthProof, ReauthPurpose, useAccountCredentials } from "./useAccountCredentials";

type ReauthActions = Pick<ReturnType<typeof useAccountCredentials>, "reauthWithPassword" | "reauthWithPasskey">;

export function SecurityReauth({
  purpose,
  actions,
  totpEnabled,
  canRebind = false,
  canUsePasskey,
  allowPasskey = true,
  keepPendingWrapKey = false,
  description,
  extraFields,
  submitLabel,
  destructive = false,
  disabled = false,
  onCancel,
  onVerified
}: {
  purpose: ReauthPurpose;
  actions: ReauthActions;
  totpEnabled: boolean;
  canRebind?: boolean;
  canUsePasskey: boolean;
  allowPasskey?: boolean;
  keepPendingWrapKey?: boolean;
  description?: ReactNode;
  extraFields?: ReactNode;
  submitLabel?: string;
  destructive?: boolean;
  disabled?: boolean;
  onCancel: () => void;
  onVerified: (proof: ReauthProof) => void | Promise<void>;
}) {
  const { t } = useI18n();
  const showPasskeyOption = canUsePasskey && allowPasskey;
  const [method, setMethod] = useState<"password" | "passkey">("password");
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const needsTotp = totpEnabled
    && purpose !== "totp.setup"
    && !(purpose === "totp.rebind" && canRebind);

  async function verifyPassword(event: FormEvent) {
    event.preventDefault();
    if (busy || disabled) return;
    setBusy(true);
    setError("");
    try {
      const proof = await actions.reauthWithPassword(
        purpose,
        password,
        needsTotp ? totpCode : undefined,
        keepPendingWrapKey
      );
      setPassword("");
      setTotpCode("");
      await onVerified(proof);
    } catch (reason) {
      setError(translateError(reason, t, "auth.operationFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function verifyPasskey(event: FormEvent) {
    event.preventDefault();
    if (busy || disabled) return;
    setBusy(true);
    setError("");
    try {
      const proof = await actions.reauthWithPasskey(purpose);
      await onVerified(proof);
    } catch (reason) {
      if (!(reason instanceof DOMException && ["AbortError", "NotAllowedError"].includes(reason.name))) {
        setError(translateError(reason, t, "auth.passkeyFailed"));
      }
    } finally {
      setBusy(false);
    }
  }

  return <div className="reauth-step">
    {description && <p className="settings-help">{description}</p>}
    {showPasskeyOption && (
      <div className="reauth-method-switch" role="tablist" aria-label={t("reauth.chooseMethod")}>
        <Button
          type="button"
          role="tab"
          aria-selected={method === "password"}
          variant={method === "password" ? "default" : "secondary"}
          size="sm"
          disabled={busy || disabled}
          onClick={() => { setMethod("password"); setError(""); }}
        >
          {t("reauth.methodPassword")}
        </Button>
        <Button
          type="button"
          role="tab"
          aria-selected={method === "passkey"}
          variant={method === "passkey" ? "default" : "secondary"}
          size="sm"
          disabled={busy || disabled}
          onClick={() => { setMethod("passkey"); setError(""); }}
        >
          {t("reauth.methodPasskey")}
        </Button>
      </div>
    )}

    {method === "password" || !showPasskeyOption ? (
      <form className="compact-form" onSubmit={(event) => void verifyPassword(event)}>
        {extraFields}
        <Field><FieldLabel>{t("auth.currentPassword")}
          <Input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            onKeyDown={submitFormOnEnter}
            enterKeyHint={needsTotp ? "next" : "done"}
            autoFocus={!extraFields}
            disabled={busy || disabled}
            required
          />
        </FieldLabel></Field>
        {needsTotp && (
          <Field><FieldLabel>{t("totp.codeOrBackup")}
            <Input
              autoComplete="one-time-code"
              autoCapitalize="none"
              spellCheck={false}
              value={totpCode}
              maxLength={45}
              onChange={(event) => setTotpCode(event.target.value)}
              onKeyDown={submitFormOnEnter}
              enterKeyHint="done"
              disabled={busy || disabled}
              required
            />
          </FieldLabel></Field>
        )}
        {error && <Alert variant="destructive">{error}</Alert>}
        <div className="settings-actions">
          <SettingsButton icon={X} type="button" disabled={busy} onClick={onCancel}>{t("common.cancel")}</SettingsButton>
          <SettingsButton
            icon={ShieldCheck}
            type="submit"
            variant={destructive ? "destructive" : "default"}
            disabled={busy || disabled || !password || (needsTotp && !totpCode)}
          >
            {submitLabel ?? t("reauth.continue")}
          </SettingsButton>
        </div>
      </form>
    ) : (
      <form className="compact-form" onSubmit={(event) => void verifyPasskey(event)}>
        {extraFields}
        <p className="settings-help">{t("reauth.passkeyPrompt")}</p>
        {error && <Alert variant="destructive">{error}</Alert>}
        <div className="settings-actions">
          <SettingsButton icon={X} type="button" disabled={busy} onClick={onCancel}>{t("common.cancel")}</SettingsButton>
          <SettingsButton
            icon={KeyRound}
            type="submit"
            variant={destructive ? "destructive" : "default"}
            disabled={busy || disabled}
          >
            {submitLabel ?? t("reauth.verifyPasskey")}
          </SettingsButton>
        </div>
      </form>
    )}
  </div>;
}
