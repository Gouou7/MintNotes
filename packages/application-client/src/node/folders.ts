import { attachmentReferences } from "../policy.js";
import { ApplicationError } from "../protocol.js";
import { batchNameConflict } from "../siblingNames.js";
import type { EncryptedObject, OpenAttachment, OpenDocument, VaultObject } from "../types.js";

export type FolderTreeAction = "trash" | "restore";

export function folderById(documents: readonly OpenDocument[], id: string): OpenDocument {
  const folder = documents.find((entry) => entry.objectId === id && entry.kind === "folder");
  if (!folder) throw new ApplicationError("FOLDER_NOT_FOUND", "Folder is unavailable", 404);
  return folder;
}

export function folderAncestors(documents: ReadonlyMap<string, OpenDocument>, parentId: string | null, folderId: string): OpenDocument[] {
  const result: OpenDocument[] = [];
  const seen = new Set([folderId]);
  while (parentId !== null) {
    if (seen.has(parentId)) throw new ApplicationError("FOLDER_CYCLE", "A folder cannot be inside itself", 409);
    seen.add(parentId);
    const parent = documents.get(parentId);
    if (!parent || parent.kind !== "folder" || parent.deleted) {
      throw new ApplicationError("FOLDER_NOT_FOUND", "An ancestor folder is unavailable", 404);
    }
    result.push(parent);
    parentId = parent.parentId;
  }
  return result;
}

export function assertFolderNames(documents: readonly OpenDocument[], proposed: readonly OpenDocument[]): void {
  if (batchNameConflict(documents, proposed)) {
    throw new ApplicationError("NAME_CONFLICT", "A sibling with this name already exists", 409);
  }
}

export async function folderTree(
  documents: OpenDocument[], objects: EncryptedObject[], folderId: string, action: FolderTreeAction,
  decrypt: (object: EncryptedObject) => Promise<VaultObject>
) {
  const root = folderById(documents, folderId);
  const byId = new Map(documents.map((document) => [document.objectId, document]));
  const ancestors = folderAncestors(byId, root.parentId, folderId);
  const children = new Map<string, OpenDocument[]>();
  for (const document of documents) {
    if (document.parentId === null) continue;
    const siblings = children.get(document.parentId) ?? [];
    siblings.push(document);
    children.set(document.parentId, siblings);
  }
  const tree: OpenDocument[] = [];
  const queue = [root];
  for (let index = 0; index < queue.length; index += 1) {
    const document = queue[index]!;
    const descendants = children.get(document.objectId) ?? [];
    if (document.kind === "note" && descendants.length) {
      throw new ApplicationError("FOLDER_TREE_INVALID", "A note cannot contain child documents", 409);
    }
    tree.push(document);
    for (const child of descendants) queue.push(child);
  }
  if ([...tree, ...ancestors].some((entry) => entry.dirty)) {
    throw new ApplicationError("FOLDER_PENDING", "An affected document has a pending write", 409);
  }
  const deleted = action === "trash";
  const notes = new Map(tree.filter((entry) => entry.kind === "note").map((note) => [note.objectId, note]));
  if (deleted && [...notes.values()].some((note) => note.locked && !note.deleted)) {
    throw new ApplicationError("NOTE_LOCKED", "The folder contains a protected note", 409);
  }
  if (!deleted) assertFolderNames(documents, tree.map((entry) => ({ ...entry, deleted })));

  const attachments = new Map<string, OpenAttachment[]>();
  const encryptedById = new Map(objects.map((object) => [object.objectId, object]));
  for (const note of notes.values()) {
    for (const id of new Set([...note.attachmentIds, ...attachmentReferences(note.markdown)])) {
      const object = encryptedById.get(id);
      if (object?.objectType !== "attachment" || object.ownerNoteId !== note.objectId) {
        throw new ApplicationError("ATTACHMENT_NOT_FOUND", "A note attachment is missing or has an invalid owner", 409);
      }
    }
  }
  for (const object of objects) {
    if (!notes.size || object.objectType !== "attachment" || (object.ownerNoteId && !notes.has(object.ownerNoteId))) continue;
    const value = await decrypt(object);
    if (value.kind !== "attachment" || !notes.has(value.ownerNoteId) || value.ownerNoteId !== object.ownerNoteId) {
      if (!object.ownerNoteId && value.kind === "attachment" && !notes.has(value.ownerNoteId)) continue;
      throw new ApplicationError("ATTACHMENT_NOT_FOUND", "An affected attachment has an invalid owner", 409);
    }
    const owned = attachments.get(value.ownerNoteId) ?? [];
    owned.push({ ...value, objectId: object.objectId, serverRevision: object.revision, dirty: false });
    attachments.set(value.ownerNoteId, owned);
  }

  const ordered = deleted ? tree.slice().reverse() : tree;
  // Hide notes before hiding their attachments, and restore dependencies before publishing notes.
  const changes = ordered.flatMap((entry) => {
    const owned = attachments.get(entry.objectId) ?? [];
    return deleted ? [entry, ...owned] : [...owned, entry];
  }).filter((entry) => entry.deleted !== deleted).map((entry) => ({ ...entry, deleted }));
  return { root, scope: [...ancestors, ...tree, ...[...attachments.values()].flat()], changes };
}
