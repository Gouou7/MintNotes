import { cn } from "cn";
import { Card } from "./ui/card";
import { useId, type ReactNode } from "react";

export function SettingsSection({ title, description, actions, className = "", children }: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  const titleId = useId();
  return <section className="settings-group" aria-labelledby={titleId}>
    <Card className={cn("settings-section settings-card", className)}>
      <div className="settings-section-heading">
        <h3 className="settings-group-title" id={titleId}>{title}</h3>
        {actions && <div className="settings-actions">{actions}</div>}
      </div>
      {description && <div className="settings-card-description">{description}</div>}
      {children}
    </Card>
  </section>;
}
