import { useState } from "react";
import { Button } from "../components/ui/button";
import { useI18n } from "../i18n";

export function PwaUpdateNotice({ available, onUpdate }: { available: boolean; onUpdate: () => Promise<void> }) {
  const { t } = useI18n();
  const [status, setStatus] = useState<"ready" | "updating" | "failed">("ready");

  return <div className={available ? "pwa-update-notice" : "sr-only"}>
    <span role="status">{available && t(status === "failed" ? "pwa.update.failed" : "pwa.update.title")}</span>
    {available && <Button type="button" size="lg" disabled={status === "updating"} title={t("pwa.update.confirm")} onClick={async () => {
      setStatus("updating");
      try {
        await onUpdate();
        setStatus("ready");
      } catch {
        setStatus("failed");
      }
    }}>{t("pwa.update.action")}</Button>}
  </div>;
}
