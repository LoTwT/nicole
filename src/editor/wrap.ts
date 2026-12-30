import { isolateHistory } from "@codemirror/commands";
import { EditorSelection, Prec, type ChangeSet, type EditorState, type Extension, type SelectionRange, type Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { rangeInOrdinaryBody } from "./markdown-context";
import { splitEdgeWhitespace } from "./whitespace";

type WrapCharacter = "*" | "`" | "~" | "[";
type DirectInputCharacter = WrapCharacter | "(" | ")" | "]" | "{" | "}" | "'" | '"';

const WRAP_CHARS = new Set<string>(["*", "`", "~", "["]);
const BRACKET_CHARS = new Set<string>(["(", ")", "[", "]", "{", "}", "'", '"']);
const DIRECT_CHARS = new Set<string>([...WRAP_CHARS, ...BRACKET_CHARS]);

const isWrapChar = (t: string): t is WrapCharacter => WRAP_CHARS.has(t);
const isDirectChar = (t: string): t is DirectInputCharacter => DIRECT_CHARS.has(t);

interface LinkDraftRange { from: number; to: number; text: string; leading: string; trailing: string }
interface WrapPlan {
  changes: ChangeSet;
  selection: EditorSelection;
  linkDrafts: readonly LinkDraftRange[];
  wrapped: boolean;
  noop: boolean;
}
interface WrapContinuation { doc: Text; selection: EditorSelection; character: WrapCharacter }

const continuationActive = (state: EditorState, ch: WrapCharacter, cont: WrapContinuation | null): cont is WrapContinuation =>
  cont !== null && cont.character === ch && state.doc === cont.doc && state.selection.eq(cont.selection, true);

const eligible = (state: EditorState, range: SelectionRange, allowInlineCode: boolean): boolean =>
  !range.empty &&
  state.doc.lineAt(range.from).number === state.doc.lineAt(range.to).number &&
  splitEdgeWhitespace(state.sliceDoc(range.from, range.to)).core !== "" &&
  rangeInOrdinaryBody(state, range.from, range.to, { allowInlineCode });

function replacementPlan(state: EditorState, ch: string): WrapPlan {
  const res = state.changeByRange((r) => ({
    changes: { from: r.from, to: r.to, insert: ch },
    range: EditorSelection.cursor(r.from + ch.length),
  }));
  return { changes: res.changes, selection: res.selection, linkDrafts: [], wrapped: false, noop: false };
}

export function planWrapInput(
  state: EditorState,
  character: WrapCharacter,
  continuation: WrapContinuation | null = null,
): WrapPlan | null {
  const { ranges } = state.selection;
  if (!ranges.some((r) => !r.empty)) return null;
  const allowInlineCode = character === "`" && continuationActive(state, character, continuation);
  if (!ranges.every((r) => eligible(state, r, allowInlineCode))) return replacementPlan(state, character);

  const linkDrafts: LinkDraftRange[] = [];
  const res = state.changeByRange((range) => {
    const { leading, trailing, core } = splitEdgeWhitespace(state.sliceDoc(range.from, range.to));
    const innerFrom = range.from + leading.length;
    const innerTo = innerFrom + core.length;
    if (character === "~" && state.sliceDoc(Math.max(0, innerFrom - 2), innerFrom) === "~~" && state.sliceDoc(innerTo, innerTo + 2) === "~~") {
      return { range };
    }
    if (character === "[") {
      linkDrafts.push({ from: range.from, to: range.to, text: core, leading, trailing });
      return {
        changes: [{ from: innerFrom, insert: "[" }, { from: innerTo, insert: "]()" }],
        range: EditorSelection.range(innerTo + 3, innerTo + 3, range.goalColumn),
      };
    }
    const marker = character === "~" ? "~~" : character;
    const start = innerFrom + marker.length;
    const end = innerTo + marker.length;
    const forward = range.anchor <= range.head;
    return {
      changes: [{ from: innerFrom, insert: marker }, { from: innerTo, insert: marker }],
      range: EditorSelection.range(forward ? start : end, forward ? end : start, range.goalColumn),
    };
  });
  return { changes: res.changes, selection: res.selection, linkDrafts, wrapped: true, noop: res.changes.empty };
}

export function createWrapInput(options: {
  isImmersive: () => boolean;
  onLinkDrafts: (drafts: readonly LinkDraftRange[]) => void;
}) {
  let intent: { character: DirectInputCharacter; doc: Text; selection: EditorSelection; source: "keydown" | "beforeinput" } | null = null;
  let composition: {
    startDoc: Text;
    startRange: { from: number; to: number; text: string };
    hasHandledInput: boolean;
    lastInput: { data: string; handled: boolean } | null;
  } | null = null;
  let pendingEnd: { data: string; state: EditorState } | null = null;
  let continuation: WrapContinuation | null = null;

  const clearDirect = () => { intent = null; pendingEnd = null; };
  const reset = () => { clearDirect(); composition = null; continuation = null; };

  const inputHandler: Extension = Prec.highest(
    EditorView.inputHandler.of((view, _from, _to, text, insert) => {
      if (view.state.readOnly) return false;
      if (view.compositionStarted || view.composing) {
        intent = null;
        if (composition) {
          composition.hasHandledInput = true;
          if (composition.lastInput?.data === text) composition.lastInput.handled = true;
          else composition.lastInput = { data: text, handled: true };
        }
        clearDirect();
        return false;
      }
      const applyBracket = () => {
        if (!BRACKET_CHARS.has(text) || !view.state.selection.ranges.some((r) => !r.empty)) return false;
        view.dispatch(insert());
        return true;
      };
      if (pendingEnd) {
        const tail = pendingEnd;
        pendingEnd = null;
        if (tail.data === text && tail.state === view.state) { continuation = null; return applyBracket(); }
      }
      const cur = intent;
      intent = null;
      const ch = cur && cur.character === text && cur.doc === view.state.doc && cur.selection.eq(view.state.selection, true)
        ? cur.character
        : null;
      if (ch === null) { continuation = null; return applyBracket(); }
      const activeCont = ch === "`" && continuationActive(view.state, ch, continuation) ? continuation : null;
      const plan = isWrapChar(ch)
        ? planWrapInput(view.state, ch, activeCont)
        : view.state.selection.ranges.some((r) => !r.empty) ? replacementPlan(view.state, ch) : null;
      if (!plan) { continuation = null; return false; }
      if (ch === "[" && options.isImmersive() && plan.linkDrafts.length > 0) {
        continuation = null;
        options.onLinkDrafts(plan.linkDrafts);
        return true;
      }
      if (plan.noop) { continuation = null; return true; }
      view.dispatch({
        changes: plan.changes,
        selection: plan.selection,
        userEvent: "input.type",
        annotations: isolateHistory.of("full"),
      });
      continuation = ch === "`" && plan.wrapped ? { doc: view.state.doc, selection: view.state.selection, character: ch } : null;
      return true;
    }),
  );

  return {
    inputHandler,
    reset,
    keydown(event: KeyboardEvent, state: EditorState) {
      const prev = intent;
      intent = null;
      if (
        event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        event.metaKey || event.ctrlKey || event.altKey || !isDirectChar(event.key)
      ) {
        if (prev?.source === "beforeinput" && prev.character === event.key && prev.doc === state.doc && prev.selection.eq(state.selection, true)) {
          intent = prev;
        }
      } else {
        intent = { character: event.key, doc: state.doc, selection: state.selection, source: "keydown" };
      }
      if (event.key !== "`" || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) continuation = null;
    },
    beforeinput(event: InputEvent, state: EditorState, composing: boolean) {
      if (composing || event.isComposing) {
        intent = null;
        if (composition) composition.lastInput = { data: event.data ?? "", handled: false };
        clearDirect();
        return;
      }
      const tail = pendingEnd;
      intent = null;
      if (tail) {
        if (tail.state === state && event.inputType === "insertText" && !event.isComposing && event.data === tail.data) return;
        pendingEnd = null;
      }
      if (!event.defaultPrevented && event.inputType === "insertText" && typeof event.data === "string" && event.data.length === 1 && isDirectChar(event.data)) {
        intent = { character: event.data, doc: state.doc, selection: state.selection, source: "beforeinput" };
      }
    },
    onCompositionStart(state: EditorState) {
      clearDirect();
      const range = state.selection.main;
      composition = {
        startDoc: state.doc,
        startRange: { from: range.from, to: range.to, text: state.sliceDoc(range.from, range.to) },
        hasHandledInput: false,
        lastInput: null,
      };
      continuation = null;
    },
    onCompositionEnd(data: string, state: EditorState) {
      const comp = composition;
      composition = null;
      intent = null;
      const finalObserved = Boolean(comp?.lastInput && comp.lastInput.data === data && comp.lastInput.handled);
      const alreadyFinal = comp !== null && data.length > 0 && !comp.hasHandledInput && state.doc === comp.startDoc && comp.startRange.text === data;
      pendingEnd = comp !== null && data.length > 0 && !finalObserved && !alreadyFinal ? { data, state } : null;
    },
    syncUpdate(update: { readonly docChanged: boolean; readonly changes: ChangeSet; readonly state: EditorState }) {
      if (composition && update.docChanged) {
        const mapped = EditorSelection.single(composition.startRange.from, composition.startRange.to).map(update.changes).main;
        composition.startDoc = update.state.doc;
        composition.startRange = { from: mapped.from, to: mapped.to, text: update.state.sliceDoc(mapped.from, mapped.to) };
      }
      if (pendingEnd && update.state !== pendingEnd.state) {
        if (update.state.doc === pendingEnd.state.doc && update.state.selection.eq(pendingEnd.state.selection, true)) pendingEnd.state = update.state;
        else pendingEnd = null;
      }
      if (intent && (update.state.doc !== intent.doc || !update.state.selection.eq(intent.selection, true))) clearDirect();
      if (continuation && (update.state.doc !== continuation.doc || !update.state.selection.eq(continuation.selection, true))) continuation = null;
    },
  };
}
