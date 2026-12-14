import { useCallback, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Info, Trash2, TriangleAlert, type LucideIcon } from "lucide-react";
import { cn } from "cn";
import { useI18n } from "../i18n";
import { DialogContainer } from "./AppDialog";
import { AppIcon } from "./AppIcon";
import {
  AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle
} from "./ui/alert-dialog";
import { Button } from "./ui/button";
import { DialogPresence } from "./ui/dialog-presence";

export interface ConfirmationOptions {
  title: string;
  message: string;
  action: string;
  destructive?: boolean;
  details?: string;
  icon?: LucideIcon;
}

export type RequestConfirmation = (options: ConfirmationOptions, signal?: AbortSignal) => Promise<boolean>;

interface PendingConfirmation extends ConfirmationOptions {
  finish: (accepted: boolean) => void;
}

export function useConfirmation() {
  const [current, setCurrent] = useState<PendingConfirmation | null>(null);
  const pending = useRef<PendingConfirmation | null>(null);
  const mounted = useRef(true);
  const cancel = useCallback(() => pending.current?.finish(false), []);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancel();
    };
  }, [cancel]);

  const request = useCallback<RequestConfirmation>((options, signal) => {
    if (!mounted.current || pending.current || signal?.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
      const abort = () => entry.finish(false);
      const entry: PendingConfirmation = {
        ...options,
        finish(accepted) {
          if (pending.current !== entry) return;
          pending.current = null;
          signal?.removeEventListener("abort", abort);
          if (mounted.current) setCurrent(null);
          resolve(accepted);
        }
      };
      pending.current = entry;
      signal?.addEventListener("abort", abort, { once: true });
      setCurrent(entry);
    });
  }, []);
  return { request, cancel, current };
}

interface ConfirmationDialogProps extends ConfirmationOptions {
  onCancel: () => void;
  onConfirm?: () => void;
  busy?: boolean;
  actionDisabled?: boolean;
  actionForm?: string;
  className?: string;
  extraActions?: ReactNode;
  children?: ReactNode;
}

export function ConfirmationDialog({
  title, message, action, destructive, details, icon, onCancel, onConfirm,
  busy, actionDisabled, actionForm, className, extraActions, children
}: ConfirmationDialogProps) {
  const { t } = useI18n();
  const messageId = useId();
  const detailsId = useId();
  const cancelButton = useRef<HTMLButtonElement>(null);
  const container = useContext(DialogContainer);
  return <AlertDialog open onOpenChange={(open) => { if (!open && !busy) onCancel(); }}>
    <AlertDialogContent className={cn("confirmation-dialog", className)}
      portalContainer={container} initialFocus={cancelButton} data-tone={destructive ? "danger" : "info"}
      aria-describedby={details ? `${messageId} ${detailsId}` : messageId}>
      <header className="confirmation-heading">
        <span className="confirmation-icon"><AppIcon icon={icon ?? (destructive ? Trash2 : Info)} size={18} /></span>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription id={messageId}>{message}</AlertDialogDescription>
      </header>
      {details && <p id={detailsId} className="confirmation-details"><AppIcon icon={destructive ? TriangleAlert : Info} size={14} /><span>{details}</span></p>}
      {children}
      <footer className="confirmation-actions">
        <Button ref={cancelButton} type="button" variant="secondary" disabled={busy} onClick={onCancel}>{t("common.cancel")}</Button>
        {extraActions}
        <Button type={actionForm ? "submit" : "button"} form={actionForm}
          variant={destructive ? "destructive" : "default"} className="confirmation-primary"
          disabled={busy || actionDisabled} onClick={onConfirm}>{action}</Button>
      </footer>
    </AlertDialogContent>
  </AlertDialog>;
}

export function Confirmation({ current }: { current: PendingConfirmation | null }) {
  return <DialogPresence value={current}>{({ finish, ...options }) =>
    <ConfirmationDialog {...options} onCancel={() => finish(false)} onConfirm={() => finish(true)} />
  }</DialogPresence>;
}
