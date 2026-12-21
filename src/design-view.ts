// The graded cards in the browser: the design card (one text box; no host thinking box,
// so dictation comes into the box) and the pick card (option rows; the host thinking
// box takes the reasoning and dictation). Both share the answered view: the answer, the
// verdict badge (with how sure they were) and the constraint it fails. Version 2 cards
// add the host confidence picker under the answer; version 3 adds the "I'm lost" Help
// request choice and the "Good to know" section loaded from the backend. Option texts
// and saved answers go through the host Markdown pipeline; styles.css uses host theme tokens.
import type {
  PluginFrontendContext,
  PluginQuestionAnswerState,
  PluginQuestionEditorHandle,
  PluginQuestionEditorKey,
  PluginQuestionEditorProps,
  PluginQuestionRenderer,
} from "learnharness-plugin-api";
import {
  answerText,
  CARD_CONTRACT_VERSION,
  DEFAULT_CONFIDENCE,
  stepConfidence,
  DESIGN_QUESTION,
  gradeView,
  HELP_VIEW,
  isHelpAnswer,
  MAX_DESIGN_CHARS,
  PICK_QUESTION,
  readConfidence,
  SHOWN_CONTRACT_VERSIONS,
  type Confidence,
  type DesignAnswer,
  type DesignPayload,
  type GradeView,
} from "./design-card.ts";
import { OPERATIONS, type BackgroundIdea } from "./names.ts";
import { trackCard } from "./question-cards.ts";

type Ui = PluginFrontendContext["ui"];

let mountCount = 0;

export const TONE_COLORS: Record<GradeView["tone"], string | undefined> = {
  good: "var(--color-green-500, #22c55e)",
  mid: "var(--color-amber-500, #f59e0b)",
  bad: "var(--color-red-500, #ef4444)",
  none: undefined,
};

/** A draft: any part of either answer shape, as the host hands it back. */
type Draft = Partial<{ choice: string; design: string; confidence: Confidence; help: boolean }>;

interface LostChoice {
  input: HTMLInputElement;
  select(): void;
  clear(): void;
  apply(checked: boolean, active: boolean): void;
}

/** The "I'm lost" choice: selecting it publishes a Help request; typing or picking deselects it. */
function mountLostChoice(root: HTMLElement, onChange: (checked: boolean) => void): LostChoice {
  const doc = root.ownerDocument;
  const row = doc.createElement("label");
  row.className = "rederive-option";
  const input = doc.createElement("input");
  input.type = "checkbox";
  const text = doc.createElement("span");
  text.textContent = "I'm lost";
  row.append(input, text);
  root.append(row);
  input.addEventListener("change", () => onChange(input.checked));
  return {
    input,
    select: () => {
      if (input.checked) return;
      input.checked = true;
      onChange(true);
    },
    clear: () => {
      input.checked = false;
    },
    apply: (checked, active) => {
      input.checked = checked;
      input.disabled = !active;
    },
  };
}

interface ConfidencePicker {
  /** Null on a version 1 card, which has no picker: its saved schema has no confidence. */
  value(): Confidence | null;
  apply(value: Confidence | null, active: boolean): void;
  /** ← / →: one stop down or up. True when it moved, so the caller can claim the key. */
  step(delta: number): boolean;
  /** Move focus to the picker; false on a version 1 card, which has none. */
  focus(): boolean;
  /** True when `target` is inside the host picker. */
  owns(target: EventTarget | null): boolean;
  dispose(): void;
}

/**
 * Plain ← / → anywhere in the card (the text box, the options, the picker) move the
 * confidence one stop: design answers are mostly dictated, so the text box doesn't need
 * them for the caret (decided with the user, 2026-11-15). The listener is on the window in
 * the capture phase, so it sees the key before the host's own picker can also move it.
 */
function listenForArrows(root: HTMLElement, picker: ConfidencePicker, signal: AbortSignal): () => void {
  const view = root.ownerDocument.defaultView;
  if (!view) return () => undefined;
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
    // A version 1 card has no picker: the keys stay with the text box.
    if (picker.value() === null) return;
    if (!(event.target instanceof Node) || !root.contains(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    picker.step(event.key === "ArrowRight" ? 1 : -1);
  };
  view.addEventListener("keydown", onKey, { capture: true, signal });
  return () => view.removeEventListener("keydown", onKey, { capture: true });
}

interface GoodToKnow {
  /** Move focus to the toggle; false when the section isn't shown. */
  focus(): boolean;
  owns(target: EventTarget | null): boolean;
  /** Toggle on Enter when the toggle has focus; true when handled. */
  enter(): boolean;
  dispose(): void;
}

/**
 * "Good to know": closed by default, one plain-text line per background idea, loaded
 * from the backend by chat and Problem. Absent while loading, with no ideas, on an old
 * map, or on failure. Its own function so the two cards share it unchanged.
 */
function mountGoodToKnow(ctx: PluginFrontendContext, root: HTMLElement, props: PluginQuestionEditorProps): GoodToKnow {
  const payload = props.input.payload as unknown as DesignPayload;
  const problemId = typeof payload?.problemId === "string" ? payload.problemId : "";
  let disposed = false;
  let section: HTMLElement | null = null;
  let button: HTMLButtonElement | null = null;
  let flip: (() => void) | null = null;
  const dispose = () => {
    disposed = true;
    section?.remove();
    section = null;
    button = null;
    flip = null;
  };
  if (props.signal.aborted || !problemId) {
    dispose();
    return { focus: () => false, owns: () => false, enter: () => false, dispose };
  }
  void ctx
    .call<unknown>(OPERATIONS.getBackgroundIdeas, { chatId: props.chatId, problemId })
    .then((reply) => {
      if (disposed || props.signal.aborted) return;
      const ideas = Array.isArray(reply) ? (reply as BackgroundIdea[]) : [];
      if (ideas.length === 0) return;
      const doc = root.ownerDocument;
      const wrapper = doc.createElement("div");
      wrapper.className = "rederive-good-to-know";
      const toggle = doc.createElement("button");
      toggle.type = "button";
      toggle.className = "rederive-good-to-know-toggle";
      toggle.textContent = "Good to know";
      const chevron = doc.createElement("span");
      chevron.className = "rederive-good-to-know-chevron";
      chevron.setAttribute("aria-hidden", "true");
      chevron.textContent = "▸";
      toggle.append(chevron);
      const listId = `rederive-good-to-know-${props.questionId}-${++mountCount}`;
      toggle.setAttribute("aria-expanded", "false");
      toggle.setAttribute("aria-controls", listId);
      const list = doc.createElement("ul");
      list.className = "rederive-good-to-know-list";
      list.setAttribute("id", listId);
      list.style.display = "none";
      for (const idea of ideas) {
        const item = doc.createElement("li");
        item.className = "rederive-good-to-know-idea";
        const name = doc.createElement("span");
        name.className = "rederive-good-to-know-name";
        name.textContent = idea.name;
        const explanation = doc.createElement("span");
        explanation.textContent = `: ${idea.explanation}`;
        item.append(name, explanation);
        list.append(item);
      }
      const toggleOpen = () => {
        const open = toggle.getAttribute("aria-expanded") !== "true";
        toggle.setAttribute("aria-expanded", open ? "true" : "false");
        list.style.display = open ? "" : "none";
      };
      flip = toggleOpen;
      toggle.addEventListener("click", toggleOpen);
      // Enter comes through handleKeyDown before the host's capture listener; this handles Space.
      toggle.addEventListener("keydown", (event: KeyboardEvent) => {
        if (event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        toggleOpen();
      });
      wrapper.append(toggle, list);
      root.append(wrapper);
      section = wrapper;
      button = toggle;
    })
    .catch(() => {
      // Loading failure leaves the card as it was, with no section.
    });
  return {
    focus: () => {
      if (disposed || !button) return false;
      button.focus();
      return true;
    },
    owns: (target) => !disposed && button !== null && target === button,
    enter: () => {
      if (disposed || !button || root.ownerDocument.activeElement !== button) return false;
      flip?.();
      return flip !== null;
    },
    dispose,
  };
}

interface CardFocusStops {
  picker: ConfidencePicker;
  goodToKnow: GoodToKnow;
  lost: LostChoice;
}

/** Tab: answer -> "I'm lost" -> confidence -> "Good to know", then the host. */
function tabForward({ picker, goodToKnow, lost }: CardFocusStops, root: HTMLElement): "handled" | "pass" {
  const focused = root.ownerDocument.activeElement;
  if (!root.contains(focused) || goodToKnow.owns(focused)) return "pass";
  if (!lost.input.disabled && focused !== lost.input && !picker.owns(focused)) {
    lost.input.focus();
    return "handled";
  }
  if (picker.owns(focused)) return goodToKnow.focus() ? "handled" : "pass";
  if (picker.focus()) return "handled";
  return goodToKnow.focus() ? "handled" : "pass";
}

/**
 * Enter comes through here before the host's capture listener. On "Good to know" it
 * toggles the section; on a focused, unselected "I'm lost" it selects the Help request
 * so a half-typed answer is never submitted; otherwise the host handles Enter.
 */
function enterOn({ goodToKnow, lost }: CardFocusStops, root: HTMLElement): "handled" | "pass" {
  if (goodToKnow.enter()) return "handled";
  if (lost.input.disabled || root.ownerDocument.activeElement !== lost.input || lost.input.checked) return "pass";
  lost.select();
  return "handled";
}

/** One Enter/Tab path shared by both card editors. */
function handleCardKey(key: PluginQuestionEditorKey, root: HTMLElement, stops: CardFocusStops): "handled" | "pass" {
  if (key === "Tab") return tabForward(stops, root);
  if (key === "Enter") return enterOn(stops, root);
  return "pass";
}

/** LearnHarness's own confidence picker, controlled by the card's draft; it rests at 50%. */
function mountConfidence(ui: Ui, root: HTMLElement, props: PluginQuestionEditorProps, onChange: () => void): ConfidencePicker {
  if (props.contractVersion < CARD_CONTRACT_VERSION) {
    return { value: () => null, apply: () => undefined, step: () => false, focus: () => false, owns: () => false, dispose: () => undefined };
  }
  const slot = root.ownerDocument.createElement("div");
  root.append(slot);
  let current: Confidence = DEFAULT_CONFIDENCE;
  let active = props.active;
  const set = (next: Confidence) => {
    const moved = next !== current;
    current = next;
    widget.update({ value: next });
    if (moved) onChange();
    return moved;
  };
  const widget = ui.mountConfidencePicker(
    slot,
    {
      label: "Confidence",
      value: current,
      onChange: (next) => {
        if (active) set(next);
      },
      disabled: !active,
    },
    { signal: props.signal },
  );
  return {
    value: () => current,
    apply: (value, nextActive) => {
      active = nextActive;
      current = value ?? current;
      widget.update({ value: current, disabled: !nextActive });
    },
    step: (delta) => active && set(stepConfidence(current, delta)),
    focus: () => {
      if (!active) return false;
      widget.focus();
      return true;
    },
    owns: (target) => target instanceof Node && slot.contains(target),
    dispose: () => widget.dispose(),
  };
}

function readAnswer(state: PluginQuestionAnswerState): Draft {
  if (state.status === "empty" || typeof state.value !== "object" || state.value === null) return {};
  return state.value as Draft;
}

/** A text box styled like a native answer field. */
function textBox(doc: Document, label: string, placeholder: string): HTMLTextAreaElement {
  const box = doc.createElement("textarea");
  box.className = "rederive-input";
  box.placeholder = placeholder;
  box.setAttribute("aria-label", label);
  return box;
}

/** Append dictated text, with a space when the box doesn't end in one. */
function appendSpeech(box: HTMLTextAreaElement, text: string): void {
  box.value = box.value && !/\s$/.test(box.value) ? `${box.value} ${text}` : `${box.value}${text}`;
}

/** Set a box from controlled state without echoing, so the caret stays put while typing. */
function setBox(box: HTMLTextAreaElement, value: string, active: boolean): void {
  if (box.value !== value) box.value = value;
  box.readOnly = !active;
}

function cardRoot(container: HTMLElement): HTMLElement {
  const root = container.ownerDocument.createElement("div");
  root.className = "rederive-card";
  container.append(root);
  return root;
}

/** Ask the backend to claim this chat's one automatic opening; open only for a still-live card. */
async function claimPanelOpening(
  ctx: PluginFrontendContext,
  openPanel: () => void,
  props: PluginQuestionEditorProps,
  isDisposed: () => boolean,
): Promise<void> {
  if (props.signal.aborted) return;
  try {
    const claimed = await ctx.call<boolean>(OPERATIONS.claimPanelOpen, { chatId: props.chatId });
    if (claimed && !isDisposed() && !props.signal.aborted) openPanel();
  } catch {
    // A failed claim or open must leave the card working.
  }
}

function mountMarkdown(ui: Ui, parent: HTMLElement, text: string, signal: AbortSignal) {
  const slot = parent.ownerDocument.createElement("div");
  slot.className = "rederive-markdown";
  parent.append(slot);
  return ui.mountMarkdown(slot, { text }, { signal });
}

function mountChoiceEditor(ctx: PluginFrontendContext, container: HTMLElement, payload: DesignPayload, props: PluginQuestionEditorProps): PluginQuestionEditorHandle {
  const ui = ctx.ui;
  const doc = container.ownerDocument;
  const root = cardRoot(container);
  // Per mount, so an old and a new mount of the same question never share one radio group.
  const group = `rederive-${props.questionId}-${++mountCount}`;
  let active = props.active;
  let disposed = false;
  const widgets: { dispose(): void }[] = [];
  const inputs = (payload.options ?? []).map((option) => {
    const row = doc.createElement("label");
    row.className = "rederive-option";
    const input = doc.createElement("input");
    input.type = "radio";
    input.name = group;
    input.value = option.letter;
    const letter = doc.createElement("span");
    letter.className = "rederive-letter";
    letter.textContent = `${option.letter}.`;
    row.append(input, letter);
    root.append(row);
    widgets.push(mountMarkdown(ui, row, option.text, props.signal));
    input.addEventListener("change", () => {
      if (!input.checked) return;
      lost.clear();
      publish();
    });
    return input;
  });
  const lost = mountLostChoice(root, (checked) => {
    if (checked) for (const input of inputs) input.checked = false;
    publish();
  });
  const publish = () => {
    if (disposed || !active) return;
    if (lost.input.checked) {
      props.onChange({ status: "ready", value: { help: true } });
      return;
    }
    const picked = inputs.find((i) => i.checked);
    if (!picked) {
      props.onChange({ status: "empty" });
      return;
    }
    const confidence = picker.value();
    props.onChange({ status: "ready", value: confidence === null ? { choice: picked.value } : { choice: picked.value, confidence } });
  };
  // Moving the picker before picking keeps the value for the pick.
  const picker = mountConfidence(ui, root, props, () => {
    const picked = inputs.find((i) => i.checked);
    if (picked) publish();
  });
  // As in the native quiz, ← / → move the confidence; ↑ / ↓ still pick.
  const stopArrows = listenForArrows(root, picker, props.signal);
  const goodToKnow = mountGoodToKnow(ctx, root, props);
  const untrack = trackCard(props.questionId, root, () =>
    lost.input.checked ? lost.input : inputs.find((input) => input.checked) ?? inputs[0] ?? null);
  // The reasoning goes in the host thinking box (showThinking on the pick card), which
  // also takes dictation, so this editor has no box of its own.
  const apply = (state: PluginQuestionAnswerState, nextActive: boolean) => {
    active = nextActive;
    const draft = readAnswer(state);
    const help = draft.help === true;
    lost.apply(help, nextActive);
    for (const input of inputs) {
      input.checked = !help && input.value === draft.choice;
      input.disabled = !nextActive;
    }
    picker.apply(help ? null : draft.confidence ?? null, nextActive);
  };
  apply(props.answer, props.active);
  return {
    update: ({ answer, active: nextActive }) => apply(answer, nextActive),
    focus: () => {
      if (lost.input.checked) lost.input.focus();
      else (inputs.find((i) => i.checked) ?? inputs[0])?.focus();
    },
    handleKeyDown: (key) => handleCardKey(key, root, { picker, goodToKnow, lost }),
    dispose: () => {
      disposed = true;
      stopArrows();
      picker.dispose();
      goodToKnow.dispose();
      for (const w of widgets) w.dispose();
      untrack();
      root.remove();
    },
  };
}

function mountDesignEditor(ctx: PluginFrontendContext, container: HTMLElement, props: PluginQuestionEditorProps): PluginQuestionEditorHandle {
  const ui = ctx.ui;
  const root = cardRoot(container);
  const box = textBox(container.ownerDocument, "Your design", "Describe your design…");
  box.maxLength = MAX_DESIGN_CHARS;
  root.append(box);
  let disposed = false;
  let active = props.active;
  const publish = () => {
    if (disposed || !active) return;
    if (lost.input.checked) {
      props.onChange({ status: "ready", value: { help: true } });
      return;
    }
    const design = box.value;
    const confidence = picker.value();
    const value: Record<string, string | number> = confidence === null ? { design } : { design, confidence };
    props.onChange(design === "" ? { status: "empty" } : { status: design.trim() ? "ready" : "unready", value });
  };
  box.addEventListener("input", () => {
    lost.clear();
    publish();
  });
  const lost = mountLostChoice(root, () => publish());
  // Under the box; an empty box keeps the picker's value locally until there is text.
  const picker = mountConfidence(ui, root, props, publish);
  const stopArrows = listenForArrows(root, picker, props.signal);
  const goodToKnow = mountGoodToKnow(ctx, root, props);
  const untrack = trackCard(props.questionId, root, () => box);
  const apply = (state: PluginQuestionAnswerState, nextActive: boolean) => {
    active = nextActive;
    const draft = readAnswer(state);
    const help = draft.help === true;
    lost.apply(help, nextActive);
    if (help) {
      // Keep a draft already typed when the host sends the Help request back.
      box.readOnly = !nextActive;
    } else {
      setBox(box, draft.design ?? "", nextActive);
    }
    picker.apply(help ? null : draft.confidence ?? null, nextActive);
  };
  apply(props.answer, props.active);
  return {
    update: ({ answer, active: nextActive }) => apply(answer, nextActive),
    focus: () => box.focus(),
    handleKeyDown: (key) => handleCardKey(key, root, { picker, goodToKnow, lost }),
    appendTranscript: (text) => {
      if (disposed || !active) return;
      lost.clear();
      appendSpeech(box, text);
      // maxLength only stops typing; dictation sets the value directly.
      if (box.value.length > MAX_DESIGN_CHARS) box.value = box.value.slice(0, MAX_DESIGN_CHARS);
      publish();
    },
    dispose: () => {
      disposed = true;
      stopArrows();
      picker.dispose();
      goodToKnow.dispose();
      untrack();
      root.remove();
    },
  };
}

export function registerDesignCards(ctx: PluginFrontendContext, openPanel: () => void): void {
  // The docs do not promise that handle.dispose() aborts the mount signal, so track it around the handle.
  const openPanelAfterMount = (handle: PluginQuestionEditorHandle, props: PluginQuestionEditorProps): PluginQuestionEditorHandle => {
    let disposed = false;
    const dispose = handle.dispose;
    handle.dispose = () => {
      disposed = true;
      dispose();
    };
    void claimPanelOpening(ctx, openPanel, props, () => disposed);
    return handle;
  };
  // Both cards show answers and grades the same way; a Help request has no answer body.
  const mountAnswered: NonNullable<PluginQuestionRenderer["mountAnswered"]> = (container, props) => {
    if (props.signal.aborted) return;
    const root = cardRoot(container);
    const untrack = trackCard(props.questionId, root);
    const help = isHelpAnswer(props.answer);
    const answer = help
      ? null
      : mountMarkdown(ctx.ui, root, answerText(props.input.payload as unknown as DesignPayload, props.answer as unknown as DesignAnswer), props.signal);

    const view = help ? HELP_VIEW : gradeView(props.grading, readConfidence(props.answer), props.contractVersion);
    const badgeSlot = container.ownerDocument.createElement("span");
    (props.headerContainer ?? root).append(badgeSlot);
    const color = TONE_COLORS[view.tone];
    const badge = ctx.ui.mountBadge(badgeSlot, { text: view.badge, ...(color ? { color } : {}) }, { signal: props.signal });
    if (view.detail) {
      const detail = container.ownerDocument.createElement("p");
      detail.className = "rederive-detail";
      detail.textContent = view.detail;
      root.append(detail);
    }
    return () => {
      badge.dispose();
      answer?.dispose();
      badgeSlot.remove();
      untrack();
      root.remove();
    };
  };

  ctx.registerQuestionRenderer({
    id: DESIGN_QUESTION.typeId,
    supportedContractVersions: SHOWN_CONTRACT_VERSIONS,
    // A design card saved before the pick card existed may still carry options.
    mountAnswerEditor(container, props) {
      const payload = props.input.payload as unknown as DesignPayload;
      const handle = payload.options?.length
        ? mountChoiceEditor(ctx, container, payload, props)
        : mountDesignEditor(ctx, container, props);
      return openPanelAfterMount(handle, props);
    },
    mountAnswered,
  });
  ctx.registerQuestionRenderer({
    id: PICK_QUESTION.typeId,
    supportedContractVersions: SHOWN_CONTRACT_VERSIONS,
    mountAnswerEditor: (container, props) => openPanelAfterMount(
      mountChoiceEditor(ctx, container, props.input.payload as unknown as DesignPayload, props),
      props,
    ),
    mountAnswered,
  });
}
