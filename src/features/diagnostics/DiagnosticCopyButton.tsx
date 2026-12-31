import { Copy } from "lucide-react";
import { useState } from "react";
import { SettingsButton } from "../../components/SettingsButton";
import { useI18n } from "../../i18n";
import { diagnosticVersion, type DiagnosticEvent } from "./events";

export function DiagnosticCopyButton({ event }: { event: DiagnosticEvent }) {
  const { t } = useI18n();
  const [status, setStatus] = useState<"copied" | "failed">();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify({ schemaVersion: 1, version: diagnosticVersion, event }, null, 2));
      setStatus("copied");
    } catch { setStatus("failed"); }
  };
  return <>
    <SettingsButton type="button" icon={Copy} onClick={() => void copy()}>{t("diagnostics.copy")}</SettingsButton>
    {status && <p role="status">{t(status === "copied" ? "diagnostics.copied" : "diagnostics.copyFailed")}</p>}
  </>;
}
