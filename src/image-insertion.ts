import type { EditorHandle, InsertionTicket } from "./editor";
import { importImages, pasteImage } from "./services/backend";

export function createImageInsertion(options: {
  getEditor(): EditorHandle | null;
  getFile(): string | null;
  getGeneration(): number;
  onError?(): void;
}) {
  const { getEditor, getFile, getGeneration, onError } = options;

  const settle = (
    editor: EditorHandle,
    ticket: InsertionTicket,
    request: (path: string, generation: number) => Promise<readonly { markdown: string }[]>,
  ) => {
    const path = getFile();
    if (path === null) { editor.insertImages(ticket, []); return; }
    const gen = getGeneration();
    const isCurrent = () => editor === getEditor() && path === getFile() && gen === getGeneration();
    void request(path, gen).then(
      (images) => editor.insertImages(ticket, isCurrent() ? images.map((i) => i.markdown) : []),
      () => { editor.insertImages(ticket, []); if (isCurrent()) onError?.(); },
    );
  };

  return {
    handlePaste(ticket: InsertionTicket) {
      const editor = getEditor();
      if (editor) settle(editor, ticket, (path, gen) => pasteImage(path, gen));
    },
    handleDrop(drop: { token: string; x: number; y: number }) {
      const editor = getEditor();
      const ticket = editor?.containsPoint(drop.x, drop.y) ? editor.createInsertionTicket(drop.x, drop.y) : null;
      if (editor && ticket) settle(editor, ticket, (path, gen) => importImages(path, gen, drop.token));
    },
  };
}
