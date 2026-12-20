import { treeDropPosition } from "../tree";
import type { RowTouchDrag } from "../../components/rowTouchHold";
import type { TreeDropTarget } from "./VaultTree";

const SCROLL_EDGE = 48;
const MAX_SCROLL_PER_FRAME = 16;

export function startTreeTouchDrag(
  source: HTMLElement,
  title: string,
  manualSort: boolean,
  begin: () => string[],
  updateTarget: (target: TreeDropTarget | null) => void,
  finish: () => void,
  move: (ids: string[], parentId: string | null, beforeId?: string | null) => void
): RowTouchDrag | undefined {
  const tree = source.closest<HTMLElement>(".document-tree");
  if (!tree) return;
  const viewport = tree.closest<HTMLElement>(".tree-scroll-viewport");
  const ids = begin();
  const dragged = new Set(ids);
  const preview = document.createElement("div");
  preview.className = "tree-touch-preview";
  preview.setAttribute("aria-hidden", "true");
  preview.textContent = title;
  document.body.append(preview);
  const previewInset = preview.offsetWidth / 2 + 8;
  let x = 0;
  let y = 0;
  let frame = 0;

  const findDrop = (clientX: number, clientY: number) => {
    const hit = document.elementFromPoint(clientX, clientY);
    if (!hit || !tree.contains(hit)) return null;
    const row = hit.closest<HTMLElement>(".tree-row[data-object-id]");
    if (!row) return { target: null, parentId: null, beforeId: null };

    const objectId = row.dataset.objectId!;
    for (let node = row.closest(".tree-node"); node; node = node.parentElement?.closest(".tree-node") ?? null) {
      const ancestorId = (node.firstElementChild as HTMLElement | null)?.dataset.objectId;
      if (ancestorId && dragged.has(ancestorId)) return null;
    }
    const bounds = row.getBoundingClientRect();
    const position = treeDropPosition(row.dataset.treeKind === "folder" ? "folder" : "note", (clientY - bounds.top) / bounds.height, manualSort);
    if (!position) return null;
    return {
      target: { objectId, position },
      parentId: position === "inside" ? objectId : row.dataset.treeParent ?? null,
      beforeId: position === "before" ? objectId : position === "after" ? row.dataset.treeNext ?? null : null
    };
  };

  const update = () => updateTarget(findDrop(x, y)?.target ?? null);
  const scroll = () => {
    frame = 0;
    if (!viewport) return;
    const bounds = viewport.getBoundingClientRect();
    if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return;
    const zone = Math.min(SCROLL_EDGE, bounds.height / 2);
    const distance = y - bounds.top < zone ? y - bounds.top - zone : Math.max(0, y - bounds.bottom + zone);
    if (distance === 0) return;
    const previous = viewport.scrollTop;
    viewport.scrollTop += Math.sign(distance) * Math.ceil(Math.abs(distance) / zone * MAX_SCROLL_PER_FRAME);
    if (viewport.scrollTop === previous) return;
    update();
    frame = window.requestAnimationFrame(scroll);
  };
  return {
    move(clientX, clientY) {
      x = clientX;
      y = clientY;
      preview.style.left = `${Math.min(Math.max(x, previewInset), window.innerWidth - previewInset)}px`;
      preview.style.top = `${Math.max(y - 40, 12)}px`;
      update();
      if (!frame && viewport) frame = window.requestAnimationFrame(scroll);
    },
    finish(point) {
      window.cancelAnimationFrame(frame);
      preview.remove();
      const drop = point && findDrop(point.x, point.y);
      finish();
      if (drop) move(ids, drop.parentId, drop.beforeId);
    }
  };
}
