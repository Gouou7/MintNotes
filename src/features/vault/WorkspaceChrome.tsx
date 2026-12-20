import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select } from "@/components/ui/select";
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader } from "@/components/ui/sidebar";
import { Tabs, TabsContent, TabsIndicator, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ArrowDownToDot,
  ChevronsDownUp,
  FolderPlus,
  ListOrdered,
  LockKeyhole,
  PanelLeftClose,
  PanelRightClose,
  Search,
  Settings,
  SquarePen,
  Trash2,
  X
} from "lucide-react";
import type { ReactNode, RefObject } from "react";
import { AppIcon } from "../../components/AppIcon";
import { useI18n } from "../../i18n";
import type { UiPreferences } from "../../types";

interface WorkspaceSidebarProps {
  searchInput: RefObject<HTMLInputElement | null>;
  search: string;
  searchMatchCount?: number;
  onSearchChange: (value: string) => void;
  onCreate: (kind: "note" | "folder") => void;
  sortMode: UiPreferences["sortMode"];
  onSortChange: (value: UiPreferences["sortMode"]) => void;
  canLocate: boolean;
  onLocate: () => void;
  onCollapseAll: () => void;
  onCollapse: () => void;
  mobilePosition?: "front" | "previous";
  pinned: ReactNode;
  children: ReactNode;
  displayName: string;
  username: string;
  avatarUrl: string | null;
  onLock?: () => void;
  accountSwitcher?: ReactNode;
  onSettings: () => void;
  onOpenTrash?: () => void;
}

export function WorkspaceSidebar(props: WorkspaceSidebarProps) {
  const { t } = useI18n();
  const sortOptions = [
    { value: "alphabetical", label: "A–Z" },
    { value: "created", label: t("app.sortCreated") },
    { value: "updated", label: t("app.sortUpdated") },
    { value: "manual", label: t("app.sortManual") }
  ] as const;

  return <Sidebar className={props.mobilePosition ? "tree-pane mobile-page" : "tree-pane"}
    data-mobile-page={props.mobilePosition ? "home" : undefined} data-position={props.mobilePosition}
    inert={props.mobilePosition === "previous"} aria-hidden={props.mobilePosition === "previous" || undefined}>
    <SidebarHeader className="side-header flex-row">
      <img className="brand-small" src="/icon-ui.svg" alt="" aria-hidden="true" draggable={false} />
      <strong>Mint Notes</strong>
      <Button variant="ghost" size="icon" className="tree-pane-collapse" onClick={props.onCollapse} title={t("app.collapseDirectory")} aria-label={t("app.collapseDirectory")}><AppIcon icon={PanelLeftClose} /></Button>
    </SidebarHeader>
    <InputGroup className="search-box">
      <InputGroupAddon><AppIcon icon={Search} /></InputGroupAddon>
      <InputGroupInput ref={props.searchInput} value={props.search} onChange={event => props.onSearchChange(event.target.value)} placeholder={t("app.search")} aria-label={t("app.search")} />
      {props.search && <InputGroupAddon align="inline-end"><InputGroupButton size="icon-xs" onClick={() => { props.onSearchChange(""); props.searchInput.current?.focus(); }} title={t("app.clearSearch")} aria-label={t("app.clearSearch")}><AppIcon icon={X} /></InputGroupButton></InputGroupAddon>}
    </InputGroup>
    {props.search.trim() && typeof props.searchMatchCount === "number" && (
      <div className="search-match-count" aria-live="polite">{t("app.searchResultsCount", { count: props.searchMatchCount })}</div>
    )}
    <nav className="tree-actions" aria-label={t("app.noteActions")}>
      <Button variant="ghost" size="icon" onClick={() => props.onCreate("note")} title={t("app.newNote")} aria-label={t("app.newNote")}><AppIcon icon={SquarePen} /></Button>
      <Button variant="ghost" size="icon" onClick={() => props.onCreate("folder")} title={t("app.createFolder")} aria-label={t("app.createFolder")}><AppIcon icon={FolderPlus} /></Button>
      <span className="tree-view-actions">
        <Select items={sortOptions} value={props.sortMode} onValueChange={props.onSortChange} triggerIcon={ListOrdered} title={t("app.sort")} aria-label={t("app.sort")} />
        <Button variant="ghost" size="icon" disabled={!props.canLocate} onClick={props.onLocate} title={t("app.locateCurrent")} aria-label={t("app.locateCurrent")}><AppIcon icon={ArrowDownToDot} /></Button>
        <Button variant="ghost" size="icon" onClick={props.onCollapseAll} title={t("app.collapseAll")} aria-label={t("app.collapseAll")}><AppIcon icon={ChevronsDownUp} /></Button>
      </span>
    </nav>
    <ScrollArea
      className="tree-scroll"
      header={null}
      viewport={{ className: "tree-scroll-viewport" }}
      contentClassName="tree-scroll-content"
    >
      {props.pinned}
      {props.children}
    </ScrollArea>
    <SidebarFooter className="side-footer flex-row">
      <div className="sidebar-user" title={props.displayName}>
        <Avatar className="sidebar-avatar" aria-hidden="true">
          {props.avatarUrl && <AvatarImage src={props.avatarUrl} alt="" draggable={false} />}
          <AvatarFallback>{props.displayName.trim().charAt(0).toLocaleUpperCase() || props.username.charAt(0).toLocaleUpperCase()}</AvatarFallback>
        </Avatar>
        <strong className="sidebar-user-name">{props.displayName}</strong>
      </div>
      <div className="side-footer-actions">
        {props.onLock && <Button variant="ghost" size="icon" onClick={props.onLock} title={t("app.lock")} aria-label={t("app.lock")}><AppIcon icon={LockKeyhole} /></Button>}
        {props.accountSwitcher}
        {props.onOpenTrash && <Button variant="ghost" size="icon" onClick={props.onOpenTrash} title={t("settings.openTrash")} aria-label={t("settings.openTrash")}><AppIcon icon={Trash2} /></Button>}
        <Button variant="ghost" size="icon" onClick={props.onSettings} title={t("settings.title")} aria-label={t("settings.title")}><AppIcon icon={Settings} /></Button>
      </div>
    </SidebarFooter>
  </Sidebar>;
}

export function WorkspacePanelHeader({ tab, onTabChange, onCollapse, onClose, outline, history }: {
  tab: UiPreferences["rightPanelTab"];
  onTabChange: (tab: UiPreferences["rightPanelTab"]) => void;
  onCollapse: () => void;
  onClose: () => void;
  outline?: ReactNode;
  history?: ReactNode;
}) {
  const { t } = useI18n();
  return <Tabs value={tab} onValueChange={(value) => onTabChange(value as UiPreferences["rightPanelTab"])} className="workspace-panel-tabs">
    <SidebarHeader className="side-header right-panel-header">
      <TabsList className="right-panel-tabs" aria-label={t("app.rightPanel")}>
        <TabsTrigger value="outline" className="min-w-0 px-1"><span className="truncate">{t("app.outline")}</span></TabsTrigger>
        <TabsTrigger value="history" className="min-w-0 px-1"><span className="truncate">{t("history.title")}</span></TabsTrigger>
        <TabsIndicator className="right-panel-tab-indicator" />
      </TabsList>
      <Button variant="ghost" size="icon" className="right-pane-collapse" onClick={onCollapse} title={t("app.collapseRight")} aria-label={t("app.collapseRight")}><AppIcon icon={PanelRightClose} /></Button>
      <Button variant="ghost" size="icon" className="mobile-outline-close" onClick={onClose} title={t("app.closeRight")} aria-label={t("app.closeRight")}><AppIcon icon={PanelRightClose} /></Button>
    </SidebarHeader>
    <div className="right-panel-viewport">
      <TabsContent value="outline" data-panel="outline" className="right-panel-content" render={<SidebarContent />}>{outline}</TabsContent>
      <TabsContent value="history" data-panel="history" className="right-panel-content" render={<SidebarContent />}>{history}</TabsContent>
    </div>
  </Tabs>;
}
