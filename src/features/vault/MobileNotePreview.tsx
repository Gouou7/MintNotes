import { useLayoutEffect, useRef } from "react";
import { ReadingEditor } from "../../editor/product/ReadingEditor";
import type { OpenDocument } from "../../types";
import { restoreScrollProgress } from "./useDocumentNavigation";
import type { ReadingPosition } from "./useMobileNavigation";

export function MobileNotePreview({ note, position, wrapCodeBlocks }: {
  note: OpenDocument;
  position?: ReadingPosition;
  wrapCodeBlocks: boolean;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const area = viewport.current;
    if (!area || !position) return;
    const restore = () => restoreScrollProgress(area, position.progress);
    restore();
    const observer = new ResizeObserver(restore);
    if (area.firstElementChild) observer.observe(area.firstElementChild);
    return () => observer.disconnect();
  }, [note.objectId, position]);

  return <div className="mobile-page mobile-note-preview" data-position="previous" inert aria-hidden="true">
    <header className="note-toolbar">{note.title}</header>
    <div className="editor-area" ref={viewport}>
      <ReadingEditor markdown={note.markdown} wrapCodeBlocks={wrapCodeBlocks} />
    </div>
  </div>;
}
