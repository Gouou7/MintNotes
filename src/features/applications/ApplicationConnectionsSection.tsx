import { Alert } from "@/components/ui/alert";
import { Item, ItemContent, ItemMedia } from "@/components/ui/item";
import { Badge } from "@/components/ui/badge";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Select } from "@/components/ui/select";
import { SettingsSection } from "../../components/SettingsSection";
import { ConfirmationDialog } from "../../components/Confirmation";
import { DialogPresence } from "../../components/ui/dialog-presence";
import { SettingsItem } from "../../components/SettingsItem";
import { useId, useState, type FormEvent } from "react";
import { Copy, KeyRound, Pencil, Plug, Trash2, X } from "lucide-react";
import type { ApplicationConnection, ApplicationPolicy } from "@mint-notes/application-client";
import { AppIcon } from "../../components/AppIcon";
import { SettingsButton } from "../../components/SettingsButton";
import type { ToastTone } from "../../components/Toast";
import { useI18n } from "../../i18n";
import { useApplicationConnections } from "./useApplicationConnections";

function localDateTime(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function ApplicationConnectionsSection({ userId, online, onNotify }: {
  userId: string; online: boolean; onNotify: (message: string, tone: ToastTone) => void;
}) {
  const { t, formatDateTime } = useI18n();
  const controller = useApplicationConnections(userId, online);
  const { applicationKey } = controller;
  const keyFieldId = useId();
  const [editing, setEditing] = useState<ApplicationConnection | "new" | null>(null);
  const [name, setName] = useState("");
  const [access, setAccess] = useState<"read" | "read-write">("read-write");
  const [idle, setIdle] = useState<ApplicationPolicy["idleTimeoutDays"]>(30);
  const [expiry, setExpiry] = useState("");
  const [confirming, setConfirming] = useState<string | null>(null);
  const disabled = !online || controller.busy;
  const startEdit = (row: ApplicationConnection | "new") => {
    controller.dismissKey();
    setEditing(row);
    setName(row === "new" ? "" : row.name);
    setAccess(row === "new" ? "read-write" : row.access);
    setIdle(row === "new" ? 30 : row.idleTimeoutDays);
    setExpiry(row === "new" ? "" : localDateTime(row.expiresAt));
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!editing) return;
    const policy: ApplicationPolicy = { name: name.trim(), idleTimeoutDays: idle, expiresAt: expiry ? new Date(expiry).toISOString() : null };
    const ok = editing === "new" ? await controller.create(policy, access) : await controller.update(editing.connectionId, policy);
    if (ok) setEditing(null);
  };
  const copy = async (value: string) => {
    try { await navigator.clipboard.writeText(value); onNotify(t("applications.copied"), "info"); }
    catch { onNotify(t("applications.copyFailed"), "warning"); }
  };
  return <>
  <SettingsSection title={t("applications.authorization")} className="application-connections">
    <SettingsItem title={t("applications.createConnection")} description={t("applications.help")}><SettingsButton icon={Plug} variant="default" disabled={disabled || Boolean(editing) || Boolean(controller.applicationKey)} onClick={() => startEdit("new")}>{t("applications.add")}</SettingsButton></SettingsItem>
    {!online && <p className="session-gate">{t("notice.onlineSessionRequired")}</p>}
    {controller.error && !(confirming && online) && <Alert className="error" variant="destructive">{t("applications.failed")}</Alert>}
    {editing && online && <form className="compact-form application-form" onSubmit={(event) => void submit(event)}>
      <SettingsItem title={t("applications.name")}>{(control) => <Input {...control} value={name} maxLength={80} required disabled={disabled || controller.retryPending} onChange={(event) => setName(event.target.value)} autoFocus />}</SettingsItem>
      {editing === "new" && <SettingsItem title={t("applications.permission")} description={t("applications.permissionHelp")}>{(control) => <Select {...control} value={access}
        disabled={disabled || controller.retryPending} items={[
          { value: "read-write", label: t("applications.readWrite") },
          { value: "read", label: t("applications.readOnly") }
        ]} onValueChange={setAccess} />}</SettingsItem>}
      <SettingsItem title={t("applications.idleExpiry")} description={t("applications.idleHelp")}>{(control) => <Select {...control} value={idle ?? "never"}
        disabled={disabled || controller.retryPending} items={[
          ...([7, 30, 90] as const).map((days) => ({ value: days, label: t("applications.days", { count: days }) })),
          { value: "never", label: t("applications.never") }
        ]} onValueChange={(days) => setIdle(days === "never" ? null : days)} />}</SettingsItem>
      <SettingsItem title={t("applications.fixedExpiry")}>{(control) => <Input {...control} type="datetime-local" value={expiry} disabled={disabled || controller.retryPending} onChange={(event) => setExpiry(event.target.value)} />}</SettingsItem>
      <div className="settings-actions"><SettingsButton icon={X} type="button" disabled={controller.busy} onClick={() => { controller.dismissKey(); setEditing(null); }}>{t("common.cancel")}</SettingsButton><SettingsButton icon={KeyRound} type="submit" variant="default" disabled={disabled}>{t(controller.retryPending ? "applications.retry" : editing === "new" ? "applications.generate" : "common.save")}</SettingsButton></div>
    </form>}
    {applicationKey && online && (() => {
      const serverUrl = window.location.origin;
      const mcpCommand = `mintnotes-mcp configure --url ${serverUrl} --access ${controller.createdAccess ?? "read-write"}`;
      const fields = [
        { id: "url", label: t("applications.serverUrl"), copyLabel: t("applications.copyUrl"), value: serverUrl },
        { id: "key", label: t("applications.key"), copyLabel: t("applications.copyKey"), value: applicationKey },
        { id: "command", label: t("applications.mcpCommand"), copyLabel: t("applications.copyCommand"), value: mcpCommand }
      ];
      return <div className="application-key-card" role="region" aria-label={t("applications.newKey")}>
        <strong>{t("applications.newKey")}</strong>
        <p>{t("applications.once")}</p>
        <FieldGroup className="min-w-0 gap-3">
          {fields.map(({ id, label, copyLabel, value }) => {
            const inputId = `${keyFieldId}-${id}`;
            return <Field key={id} className="min-w-0 gap-1">
              <FieldLabel htmlFor={inputId}>{label}</FieldLabel>
              <InputGroup>
                <InputGroupInput id={inputId} className="h-full" readOnly autoComplete="off" spellCheck={false} value={value} />
                <InputGroupAddon align="inline-end" className="py-0">
                  <InputGroupButton size="icon-xs" aria-label={copyLabel} title={copyLabel} onClick={() => void copy(value)}>
                    <AppIcon icon={Copy} />
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
            </Field>;
          })}
        </FieldGroup>
        <div className="settings-actions">
          <SettingsButton icon={X} onClick={controller.dismissKey}>{t("applications.savedKey")}</SettingsButton>
        </div>
      </div>;
    })()}
    <DialogPresence value={online && confirming}>{(connectionId) => <ConfirmationDialog title={t("applications.revoke")}
      message={t("applications.confirmOne")} details={controller.connections.find((row) => row.connectionId === connectionId)?.name}
      action={t("applications.revoke")} icon={Plug} destructive busy={disabled}
      onCancel={() => setConfirming(null)} onConfirm={() => void controller.revoke(connectionId).then((ok) => { if (ok) setConfirming(null); })}>
      {controller.error && <Alert className="error" variant="destructive">{t("applications.failed")}</Alert>}
    </ConfirmationDialog>}</DialogPresence>
    <small className="application-protocol-meta">{t("applications.protocolVersion", { version: controller.applicationVersion })}</small>
  </SettingsSection>
  <SettingsSection title={t("applications.connectedApps")} className="application-connections">
    {online && controller.connections.length === 0 && !controller.busy && <p className="settings-help">{t("applications.empty")}</p>}
    <div className="session-list settings-list">{controller.connections.map((row) => <Item className="session-row settings-list-row" key={row.connectionId} render={<article />}>
      <ItemMedia className="settings-list-icon"><AppIcon icon={Plug} size={20} /></ItemMedia>
      <ItemContent className="session-details settings-list-details"><strong>{row.name}<Badge variant="outline" render={<em />}>{t(row.access === "read" ? "applications.readOnly" : "applications.readWrite")}</Badge><Badge variant="outline" render={<em />}>{t(`applications.${row.status}`)}</Badge></strong>
        <span>{t("applications.created", { date: formatDateTime(row.createdAt) })}</span>
        <small>{t("applications.lastUsed", { date: row.lastUsedAt ? formatDateTime(row.lastUsedAt) : t("applications.unused") })}</small>
        <small>{t("applications.idlePolicy", { value: row.idleTimeoutDays === null ? t("applications.never") : t("applications.days", { count: row.idleTimeoutDays }) })}</small>
        <small>{t("applications.expires", { date: row.validUntil ? formatDateTime(row.validUntil) : t("applications.never") })}</small>
      </ItemContent>
      <div className="settings-list-actions">
        {row.status === "active" && <SettingsButton icon={Pencil} disabled={disabled || Boolean(editing) || Boolean(controller.applicationKey)} onClick={() => startEdit(row)}>{t("applications.edit")}</SettingsButton>}
        {row.status === "revoked"
          ? <SettingsButton icon={Trash2} disabled={disabled || Boolean(controller.applicationKey)} onClick={() => void controller.remove(row.connectionId)}>{t("applications.removeDevice")}</SettingsButton>
          : <SettingsButton icon={Trash2} variant="destructive" disabled={disabled || Boolean(controller.applicationKey)} onClick={() => setConfirming(row.connectionId)}>{t("applications.revoke")}</SettingsButton>}
      </div>
    </Item>)}</div>
  </SettingsSection>
  </>;
}
