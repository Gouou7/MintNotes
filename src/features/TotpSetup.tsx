import { useState, type FormEvent } from "react";
import { QRCodeCanvas } from "qrcode.react";
import { Copy } from "lucide-react";
import { AppIcon } from "../components/AppIcon";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Field, FieldLabel } from "../components/ui/field";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { useI18n } from "../i18n";

export interface TotpSetup {
  ticket: string;
  secret: string;
  uri: string;
}

export interface TotpStatus {
  available: boolean;
  enabled: boolean;
  remainingCodes: number;
  canRebind: boolean;
}

function SecretCopyButton({ value }: { value: string }) {
  const { t } = useI18n();
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }
  return <>
    <Button type="button" variant="secondary" onClick={() => void copy()}>
      <AppIcon icon={Copy} data-icon="inline-start" />{t(status === "copied" ? "auth.recovery.copied" : "common.copy")}
    </Button>
    {status === "failed" && <p className="error" role="alert">{t("auth.recovery.copyFailed")}</p>}
  </>;
}

export function TotpSetupForm({ setup, busy, error, submitLabel, onConfirm }: {
  setup: TotpSetup; busy: boolean; error?: string; submitLabel?: string; onConfirm: (code: string) => void;
}) {
  const { t } = useI18n();
  const [code, setCode] = useState("");
  const [revealed, setRevealed] = useState(false);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!busy && /^\d{6}$/.test(code)) onConfirm(code);
  }
  return <form className="totp-form" onSubmit={submit}>
    <p>{t("totp.scanHelp")}</p>
    <QRCodeCanvas className="totp-qr" value={setup.uri} size={172} marginSize={4} title={t("totp.qrLabel")} />
    <Field><FieldLabel>{t("totp.setupKey")}
      <Input type={revealed ? "text" : "password"} readOnly value={setup.secret} autoComplete="off" spellCheck={false} />
    </FieldLabel></Field>
    <div className="totp-actions">
      <Button type="button" variant="ghost" onClick={() => setRevealed(!revealed)}>{t(revealed ? "totp.hideKey" : "totp.showKey")}</Button>
      <SecretCopyButton value={setup.secret} />
    </div>
    <Field><FieldLabel>{t("totp.code")}
      <Input value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
        inputMode="numeric" autoComplete="one-time-code" required />
    </FieldLabel></Field>
    {error && <p className="error" role="alert">{error}</p>}
    <Button type="submit" disabled={busy || code.length !== 6}>{submitLabel ?? t("totp.enable")}</Button>
  </form>;
}

export function TotpBackupCodes({ codes, busy, onDone }: { codes: string[]; busy?: boolean; onDone: () => void }) {
  const { t } = useI18n();
  const [saved, setSaved] = useState(false);
  const value = codes.join("\n");
  return <div className="totp-backup-codes">
    <p>{t("totp.backupHelp")}</p>
    <Field><FieldLabel>{t("totp.backupCodes")}
      <Textarea value={value} readOnly rows={codes.length} spellCheck={false} />
    </FieldLabel></Field>
    <SecretCopyButton value={value} />
    <label className="totp-saved"><Checkbox checked={saved} onCheckedChange={setSaved} />{t("totp.codesSaved")}</label>
    <Button type="button" disabled={!saved || busy} onClick={onDone}>{t("totp.done")}</Button>
  </div>;
}
