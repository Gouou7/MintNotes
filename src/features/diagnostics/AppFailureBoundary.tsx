import { Component, type ReactNode } from "react";
import { useI18n } from "../../i18n";
import { DiagnosticCopyButton } from "./DiagnosticCopyButton";
import { diagnosticEvent, type DiagnosticEvent, type DiagnosticReason } from "./events";
import { diagnosticAlreadyReported, type DiagnosticLog } from "./log";

export function AppFailure({ event, reason, children }: {
  event?: DiagnosticEvent;
  reason?: DiagnosticReason;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const diagnostic = event ?? diagnosticEvent({ phase: "app", outcome: "failed", reason: reason ?? "UNEXPECTED_ERROR" });
  return <main className="loading-shell">
    <p role="alert">{children ?? t("diagnostics.phase.app")}</p>
    {diagnostic && <DiagnosticCopyButton event={diagnostic} />}
  </main>;
}

export class AppFailureBoundary extends Component<{
  children: ReactNode;
  log?: DiagnosticLog;
  onFailure?: () => void;
}, { failure?: DiagnosticEvent }> {
  state: { failure?: DiagnosticEvent } = {};

  static getDerivedStateFromError() {
    return { failure: diagnosticEvent({ phase: "app", outcome: "failed", reason: "UNEXPECTED_ERROR" }) };
  }

  componentDidCatch(error: unknown) {
    if (!diagnosticAlreadyReported(error)) this.props.log?.fail("app", { phase: "app", reason: "UNEXPECTED_ERROR" }, 1, error);
    this.props.onFailure?.();
  }

  render() {
    return this.state.failure ? <AppFailure event={this.state.failure} /> : this.props.children;
  }
}
