import { SettingsBackButton, SettingsHeading } from "./SettingsPage";
import { Sidebar, SidebarHeader } from "@/components/ui/sidebar";
import { Settings } from "lucide-react";
import { AppIcon } from "../components/AppIcon";
import { useI18n } from "../i18n";
import { useMediaQuery } from "./useMediaQuery";

export function SettingsPanelLoading({ trash, failed }: { trash: boolean; failed: boolean }) {
  const { t } = useI18n();
  const compactTabs = useMediaQuery("(max-width: 720px)");
  const backButton = <SettingsBackButton label={t(trash ? "common.close" : "settings.close")} />;
  const main = <div className="settings-main">
    <header className="settings-header">
      {trash && <SettingsHeading render={<h2 />} className="settings-page-title">{t("settings.trash")}</SettingsHeading>}
      {(trash || !compactTabs) && backButton}
    </header>
    <div className="settings-content settings-loading-content" aria-busy={!failed}>
      <p role={failed ? "alert" : "status"}>{t(failed ? "settings.loadPanelFailed" : "settings.loadingPanel")}</p>
    </div>
  </div>;
  if (trash) return main;

  return <div className="settings-layout">
    <Sidebar className="settings-sidebar h-auto w-full">
      <SidebarHeader className="p-0">
        {compactTabs && backButton}
        <SettingsHeading className="settings-title"><AppIcon icon={Settings} size={16} />{t("settings.title")}</SettingsHeading>
      </SidebarHeader>
      <div className="settings-navigation" aria-hidden="true" />
    </Sidebar>
    {main}
  </div>;
}
