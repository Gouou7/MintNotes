import { Copy, Download, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { RequestConfirmation } from "../../components/Confirmation";
import { SettingsButton } from "../../components/SettingsButton";
import { SettingsSection } from "../../components/SettingsSection";
import { useI18n, type MessageKey } from "../../i18n";
import type { DiagnosticIncident, DiagnosticReason } from "./events";
import type { DiagnosticLog } from "./log";

const reasonLabels: Partial<Record<DiagnosticReason, MessageKey>> = {
  INTEGRITY_FAILED: "diagnostics.integrity",
  NETWORK_TIMEOUT: "diagnostics.timeout",
  NETWORK_ERROR: "diagnostics.network",
  CONTENT_QUOTA_EXCEEDED: "diagnostics.serverQuota",
  HISTORY_QUOTA_EXCEEDED: "diagnostics.serverQuota",
  METADATA_QUOTA_EXCEEDED: "diagnostics.serverQuota",
  OUT_OF_SPACE: "diagnostics.localQuota",
  BROWSER_UPGRADE_REQUIRED: "diagnostics.upgrade",
  PROTOCOL_UPGRADE_REQUIRED: "diagnostics.upgrade",
  CLIENT_UPGRADE_REQUIRED: "diagnostics.upgrade",
  SERVER_UPGRADE_REQUIRED: "diagnostics.upgrade"
};

function exportText(records: DiagnosticIncident[]) {
  return JSON.stringify({ schemaVersion: 1, records }, null, 2);
}

function downloadDiagnostics(json: string) {
  const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `mint-notes-diagnostics-${new Date().toISOString().slice(0, 10)}.json`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function DiagnosticSection({ log, focusId, confirm }: {
  log?: DiagnosticLog;
  focusId?: string;
  confirm: RequestConfirmation;
}) {
  const { t, formatDateTime } = useI18n();
  const [list, setList] = useState<Awaited<ReturnType<DiagnosticLog["list"]>>>();
  const [preview, setPreview] = useState<DiagnosticIncident[]>();
  const [expanded, setExpanded] = useState(focusId);
  const [feedback, setFeedback] = useState<MessageKey>();
  const [clearing, setClearing] = useState(false);
  const previewRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!log) return;
    let active = true;
    let revision = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      const current = ++revision;
      void log.list().then((result) => {
        if (active && current === revision) setList(result);
      });
    };
    const unsubscribe = log.subscribe((reset) => {
      if (reset) {
        revision += 1;
        setList({ records: [], unavailable: false });
        setPreview(undefined);
      }
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(refresh, 150);
    });
    refresh();
    return () => {
      active = false;
      unsubscribe();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [log]);

  useEffect(() => {
    if (!focusId || !list?.records.some((record) => record.id === focusId)) return;
    document.getElementById(`diagnostic-${focusId}`)?.scrollIntoView?.({ block: "nearest" });
  }, [focusId, list?.records[0]?.id]);
  useEffect(() => {
    if (preview) previewRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [preview]);

  const records = list?.records ?? [];
  const previewIds = new Set(records.map((record) => record.id));
  const exportRecords = preview?.filter((record) => previewIds.has(record.id)) ?? [];
  const copy = async (record: DiagnosticIncident) => {
    try {
      await navigator.clipboard.writeText(exportText([record]));
      setFeedback("diagnostics.copied");
    } catch { setFeedback("diagnostics.copyFailed"); }
  };
  const clear = async () => {
    if (!log || !await confirm({ title: t("diagnostics.clear"), action: t("diagnostics.clear"),
      message: t("diagnostics.clearHelp"), destructive: true })) return;
    setClearing(true);
    setPreview(undefined);
    setExpanded(undefined);
    setList({ records: [], unavailable: false });
    setFeedback(await log.clear() ? "diagnostics.cleared" : "diagnostics.clearFailed");
    setClearing(false);
  };

  return <SettingsSection title={t("diagnostics.title")} description={t("diagnostics.help")}>
    <div className="settings-actions diagnostics-actions">
      <SettingsButton type="button" icon={Download} disabled={!records.length || clearing} onClick={() => setPreview(records)}>{t("diagnostics.export")}</SettingsButton>
      <SettingsButton type="button" icon={Trash2} disabled={!log || (!records.length && !list?.unavailable) || clearing} onClick={() => void clear()}>{t("diagnostics.clear")}</SettingsButton>
    </div>
    {feedback && <p className="settings-help" role="status">{t(feedback)}</p>}
    {(!log || list?.unavailable) && <p className="settings-help" role="status">{t("diagnostics.unavailable")}</p>}
    {log && !list && <p className="settings-help" role="status">{t("diagnostics.loading")}</p>}
    {list && !records.length && !list.unavailable && <p className="settings-help">{t("diagnostics.empty")}</p>}
    {!!exportRecords.length && <div ref={previewRef} className="diagnostics-preview">
      <p>{t("diagnostics.exportHelp", { count: exportRecords.length })}</p>
      <details>
        <summary>{t("diagnostics.exportPreview")}</summary>
        <pre className="diagnostics-json">{exportText(exportRecords)}</pre>
      </details>
      <div className="settings-actions diagnostics-actions">
        <SettingsButton type="button" icon={Download} onClick={() => { downloadDiagnostics(exportText(exportRecords)); setPreview(undefined); }}>{t("common.download")}</SettingsButton>
        <SettingsButton type="button" icon={X} onClick={() => setPreview(undefined)}>{t("common.cancel")}</SettingsButton>
      </div>
    </div>}
    {records.map((record) => {
      const { failure } = record;
      const requests = [...new Set([...record.context, failure].flatMap((event) => event.request?.id ? [event.request.id] : []))];
      const reasonLabel = failure.reason && reasonLabels[failure.reason];
      return <details className="diagnostics-record" id={`diagnostic-${record.id}`} key={record.id} open={expanded === record.id}
        onToggle={(event) => {
          if (event.currentTarget.open) setExpanded(record.id);
          else setExpanded((current) => current === record.id ? undefined : current);
        }}>
        <summary>
          <span>{t(reasonLabel ?? `diagnostics.phase.${failure.phase}`)}</span>
          <span className="settings-help">{formatDateTime(record.lastAt)} · {t(record.recoveredAt ? "diagnostics.recovered" : "diagnostics.unresolved")}</span>
        </summary>
        {expanded === record.id && <div className="diagnostics-details">
          <dl>
            <div><dt>{t("diagnostics.phase")}</dt><dd>{t(`diagnostics.phase.${failure.phase}`)}</dd></div>
            <div><dt>{t("diagnostics.firstAt")}</dt><dd>{formatDateTime(record.firstAt)}</dd></div>
            <div><dt>{t("diagnostics.failures")}</dt><dd>{record.failures}</dd></div>
            {record.recoveredAt !== undefined && <div><dt>{t("diagnostics.recoveredAt")}</dt><dd>{formatDateTime(record.recoveredAt)}</dd></div>}
            {failure.localSave && <div><dt>{t("diagnostics.localSave")}</dt><dd>{t(failure.localSave === "complete" ? "diagnostics.saved" : "diagnostics.unsaved")}</dd></div>}
            {failure.reason && <div><dt>{t("diagnostics.code")}</dt><dd><code>{failure.reason}</code></dd></div>}
            {failure.request && <div><dt>HTTP</dt><dd>{failure.request.status}</dd></div>}
            {requests.length > 0 && <div><dt>{t("diagnostics.requestId")}</dt><dd>{requests.map((id) => <code className="diagnostics-request" key={id}>{id}</code>)}</dd></div>}
          </dl>
          {record.context.length > 0 && <details>
            <summary>{t("diagnostics.context")}</summary>
            <ul className="diagnostics-context-list">
              {record.context.map((event, index) => <li key={`${event.at}-${index}`}>
                <span>{formatDateTime(event.at)} · {t(`diagnostics.phase.${event.phase}`)} · {t(`diagnostics.outcome.${event.outcome}`)}</span>
                {event.reason && <code>{event.reason}</code>}
              </li>)}
            </ul>
          </details>}
          <div className="settings-actions diagnostics-actions">
            <SettingsButton type="button" icon={Copy} onClick={() => void copy(record)}>{t("diagnostics.copy")}</SettingsButton>
            <SettingsButton type="button" icon={Download} onClick={() => setPreview([record])}>{t("diagnostics.exportRecord")}</SettingsButton>
          </div>
        </div>}
      </details>;
    })}
  </SettingsSection>;
}
