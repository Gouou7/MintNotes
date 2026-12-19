import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyMedia } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { ChangeEvent, FocusEvent, KeyboardEvent, RefObject } from "react";
import {
  ArrowLeft,
  CodeXml,
  FileText,
  ImagePlus,
  PanelLeftOpen,
  PanelRightOpen,
  PencilOff,
  ShieldCheck,
  Sparkles,
  SquarePen,
  Upload
} from "lucide-react";
import { AppIcon } from "../../components/AppIcon";
import { useI18n } from "../../i18n";
import type { OpenDocument } from "../../types";

interface NoteToolbarProps {
  titleInput: RefObject<HTMLInputElement | null>;
  active: boolean;
  title: string;
  titleReadOnly: boolean;
  locked: boolean;
  historyPreview: boolean;
  sourceMode: boolean;
  readOnly: boolean;
  onOpenLeft: () => void;
  mobileBack?: boolean;
  onTitleChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onTitleBlur: (event: FocusEvent<HTMLInputElement>) => void;
  onTitleKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onToggleSource: () => void;
  onToggleReadOnly: () => void;
  onToggleLock: () => void;
  onAddImage: () => void;
  onOpenRight: () => void;
}

export function NoteToolbar({
  titleInput,
  active,
  title,
  titleReadOnly,
  locked,
  historyPreview,
  sourceMode,
  readOnly,
  onOpenLeft,
  mobileBack,
  onTitleChange,
  onTitleBlur,
  onTitleKeyDown,
  onToggleSource,
  onToggleReadOnly,
  onToggleLock,
  onAddImage,
  onOpenRight
}: NoteToolbarProps) {
  const { t } = useI18n();
  const modeDisabled = !active || historyPreview;
  const noteActionDisabled = !active || historyPreview;

  const leftLabel = t(mobileBack ? "app.back" : "app.openLeft");
  return <header className="note-toolbar">
    <Button variant="ghost" size="icon" className="pane-toggle" onClick={onOpenLeft} title={leftLabel} aria-label={leftLabel}><AppIcon icon={mobileBack ? ArrowLeft : PanelLeftOpen} /></Button>
    {active
      ? <Input
          ref={titleInput}
          className="title-input border-transparent bg-transparent dark:bg-transparent"
          value={title}
          readOnly={titleReadOnly}
          onChange={onTitleChange}
          onBlur={onTitleBlur}
          onKeyDown={onTitleKeyDown}
          aria-label={t("app.noteTitle")}
        />
      : <strong className="empty-title-slot">{t("app.selectNote")}</strong>}
    <Button
      variant="ghost"
      size="icon"
      disabled={noteActionDisabled || readOnly}
      onClick={onAddImage}
      title={locked ? t("app.unlockToEdit") : t("app.addImage")}
      aria-label={t("app.addImage")}
    ><AppIcon icon={ImagePlus} /></Button>
    <Button
      variant="ghost"
      size="icon"
      className="note-lock-toggle"
      disabled={noteActionDisabled}
      onClick={onToggleLock}
      title={locked ? t("app.unlockNote") : t("app.lockNote")}
      aria-label={locked ? t("app.unlockNote") : t("app.lockNote")}
      aria-pressed={active && locked}
    ><AppIcon icon={ShieldCheck} /></Button>
    <ToggleGroup multiple className="mode-switch" aria-label={t("app.editorMode")}
      value={active ? [...(readOnly ? ["reading"] : []), ...(sourceMode ? ["source"] : [])] : []}
      onValueChange={(values) => {
        if (!modeDisabled && !locked && values.includes("reading") !== readOnly) onToggleReadOnly();
        if (!modeDisabled && values.includes("source") !== sourceMode) onToggleSource();
      }}>
      <ToggleGroupItem className="size-8 p-0 motion-reduce:transition-none" value="reading" disabled={modeDisabled || locked} title={t("app.modeReading")} aria-label={t("app.modeReading")}><AppIcon icon={PencilOff} /></ToggleGroupItem>
      <ToggleGroupItem className="size-8 p-0 motion-reduce:transition-none" value="source" disabled={modeDisabled} title={t("app.modeSource")} aria-label={t("app.modeSource")}><AppIcon icon={CodeXml} /></ToggleGroupItem>
    </ToggleGroup>
    <Button variant="ghost" size="icon" className="right-pane-toggle" onClick={onOpenRight} title={t("app.openRight")} aria-label={t("app.openRight")}><AppIcon icon={PanelRightOpen} /></Button>
  </header>;
}

interface EmptyEditorProps {
  onCreateNote?: () => void;
  onImport?: () => void;
  recentNotes?: OpenDocument[];
  onSelectNote?: (objectId: string) => void;
}

export function EmptyEditor({ onCreateNote, onImport, recentNotes, onSelectNote }: EmptyEditorProps = {}) {
  const { t } = useI18n();
  const hasActions = Boolean(onCreateNote || onImport);
  const hasRecent = Boolean(recentNotes && recentNotes.length > 0 && onSelectNote);

  return <Empty className="empty-editor">
    <EmptyHeader>
      <EmptyMedia className="empty-icon"><AppIcon icon={Sparkles} size={34} /></EmptyMedia>
      <h2 className="empty-editor-title">{t("app.emptyTitle")}</h2>
      {hasActions && !hasRecent && <p className="empty-editor-guidance">{t("app.emptyGuidance")}</p>}
    </EmptyHeader>
    {hasActions && (
      <div className="empty-editor-actions">
        {onCreateNote && <Button type="button" onClick={onCreateNote}><AppIcon icon={SquarePen} data-icon="inline-start" />{t("app.newNote")}</Button>}
        {onImport && <Button type="button" variant="secondary" onClick={onImport}><AppIcon icon={Upload} data-icon="inline-start" />{t("app.import")}</Button>}
      </div>
    )}
    {hasRecent && (
      <div className="empty-recent-notes">
        <div className="empty-recent-label">{t("app.recentNotes")}</div>
        <div className="empty-recent-list">
          {recentNotes!.map((note) => (
            <Button key={note.objectId} type="button" variant="ghost" className="empty-recent-item" onClick={() => onSelectNote!(note.objectId)}>
              <AppIcon icon={FileText} size={15} />
              <span className="truncate">{note.title || t("app.untitled")}</span>
            </Button>
          ))}
        </div>
      </div>
    )}
  </Empty>;
}
