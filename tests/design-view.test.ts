// The graded cards' browser logic (design-view.ts), run against the stand-in DOM.
import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  PluginFrontendContext,
  PluginQuestionAnswerState,
  PluginQuestionEditorHandle,
  PluginQuestionEditorProps,
  PluginQuestionRenderer,
} from "learnharness-plugin-api";
import { DESIGN_QUESTION, MAX_DESIGN_CHARS, PICK_QUESTION, stepConfidence, type Confidence } from "../src/design-card.ts";
import { registerDesignCards } from "../src/design-view.ts";
import { OPERATIONS } from "../src/names.ts";
import { FakeDocument, type FakeElement } from "./fake-dom.ts";

const OPTIONS = [
  { letter: "A", text: "one big table" },
  { letter: "B", text: "a table per word" },
];

/** Let every promise that is ready run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

type IdeasReply = (input: unknown) => Promise<unknown>;

function collectText(node: FakeElement): string {
  return [node.textContent, ...node.children.map(collectText)].filter(Boolean).join("\n");
}

interface FakePicker {
  input: FakeElement;
  props: { label: string; value: Confidence; onChange: (value: Confidence) => void; disabled?: boolean };
  updates: { value?: Confidence; disabled?: boolean }[];
  focuses: number;
  disposed: number;
}

/** Both card renderers, with host widgets that only record what they were given. */
function cards(options: { ideas?: IdeasReply } = {}) {
  const renderers = new Map<string, PluginQuestionRenderer>();
  const markdown: string[] = [];
  const badges: { text: string; color?: string }[] = [];
  const pickers: FakePicker[] = [];
  const calls: { operation: string; input?: unknown }[] = [];
  const widget = { update: () => undefined, dispose: () => undefined };
  registerDesignCards({
    registerQuestionRenderer: (r: PluginQuestionRenderer) => renderers.set(r.id, r),
    call: (operation: string, input?: unknown) => {
      calls.push({ operation, input });
      if (operation === OPERATIONS.claimPanelOpen) return Promise.resolve(false);
      if (operation === OPERATIONS.getBackgroundIdeas) return options.ideas ? options.ideas(input) : Promise.resolve([]);
      return Promise.reject(new Error(`not faked: ${operation}`));
    },
    ui: {
      mountMarkdown: (_slot: unknown, props: { text: string }) => (markdown.push(props.text), widget),
      mountBadge: (_slot: unknown, props: { text: string; color?: string }) => (badges.push(props), widget),
      mountConfidencePicker: (slot: unknown, props: FakePicker["props"]) => {
        const slotElement = slot as FakeElement;
        const input = slotElement.ownerDocument.createElement("input");
        input.type = "range";
        input.disabled = !!props.disabled;
        const record: FakePicker = { input, props: { ...props }, updates: [], focuses: 0, disposed: 0 };
        // The host picker advances on focused arrows unless the card claims the key first.
        input.addEventListener("keydown", (event: unknown) => {
          const { key } = event as { key: string };
          if (record.props.disabled || (key !== "ArrowLeft" && key !== "ArrowRight")) return;
          const next = stepConfidence(record.props.value, key === "ArrowRight" ? 1 : -1);
          if (next !== record.props.value) record.props.onChange(next);
        });
        slotElement.append(input);
        pickers.push(record);
        return {
          update: (patch: Partial<FakePicker["props"]>) => {
            record.updates.push(patch);
            Object.assign(record.props, patch);
            input.disabled = !!record.props.disabled;
          },
          focus: () => {
            record.focuses += 1;
            input.focus();
          },
          dispose: () => {
            record.disposed += 1;
          },
        };
      },
    },
  } as unknown as PluginFrontendContext, () => undefined);
  return { renderers, markdown, badges, pickers, calls };
}

/** Mount a card's answer editor: the design card's, or with `options` the pick card's. */
function mountEditor(contractVersion: number, options?: typeof OPTIONS, cardOptions: { ideas?: IdeasReply } = {}) {
  const { renderers, pickers, calls } = cards(cardOptions);
  const renderer = renderers.get(options ? PICK_QUESTION.typeId : DESIGN_QUESTION.typeId)!;
  const doc = new FakeDocument();
  const container = doc.createElement("div");
  const states: PluginQuestionAnswerState[] = [];
  const props = {
    chatId: "c1",
    questionId: "q1",
    contractVersion,
    active: true,
    answer: { status: "empty" },
    input: { payload: { problemId: "D1", constraintsGiven: 0, ...(options ? { options } : {}) } },
    signal: new AbortController().signal,
    onChange: (state: PluginQuestionAnswerState) => states.push(state),
  } as unknown as PluginQuestionEditorProps;
  const handle = renderer.mountAnswerEditor(container as unknown as HTMLElement, props) as PluginQuestionEditorHandle;
  const box = container.findAll("textarea")[0];
  const radios = container.findAll("input").filter((i) => i.type === "radio");
  const lost = container.findAll("input").find((i) => i.type === "checkbox");
  const type = (text: string) => {
    box!.value = text;
    box!.fire("input");
  };
  const pick = (index: number) => {
    radios.forEach((radio, i) => (radio.checked = i === index));
    radios[index]!.fire("change");
  };
  const press = (key: string, target: FakeElement = box ?? radios[0]!) => doc.press(key, target);
  return { doc, container, box: box!, radios, lost, states, handle, type, pick, press, pickers, calls };
}

test("typing publishes ready, unready and empty, with the picker's resting 50%", () => {
  const { states, type, pickers } = mountEditor(3);
  assert.equal(pickers.length, 1, "the design card mounts the host picker");
  assert.equal(pickers[0]!.props.label, "Confidence");
  assert.equal(pickers[0]!.props.value, 50);
  assert.equal(pickers[0]!.props.disabled, false);
  type("a queue of pages");
  assert.deepEqual(states.at(-1), { status: "ready", value: { design: "a queue of pages", confidence: 50 } });
  type("   ");
  assert.deepEqual(states.at(-1), { status: "unready", value: { design: "   ", confidence: 50 } });
  type("");
  assert.deepEqual(states.at(-1), { status: "empty" });
});

test("← and → move the confidence one stop, only for keys pressed inside the card", () => {
  const { doc, states, type, press } = mountEditor(3);
  type("a queue");
  assert.equal(press("ArrowLeft"), true);
  assert.deepEqual(states.at(-1), { status: "ready", value: { design: "a queue", confidence: 30 } });
  press("ArrowRight");
  press("ArrowRight");
  assert.deepEqual(states.at(-1), { status: "ready", value: { design: "a queue", confidence: 70 } });
  assert.equal(press("ArrowUp"), false);
  assert.equal(press("ArrowLeft", doc.createElement("textarea")), false);
  assert.deepEqual(states.at(-1), { status: "ready", value: { design: "a queue", confidence: 70 } });
});

test("one key press moves one stop even when the host picker has focus", () => {
  const { states, type, press, pickers } = mountEditor(3);
  type("a queue");
  assert.equal(press("ArrowLeft", pickers[0]!.input), true);
  assert.deepEqual(states.at(-1), { status: "ready", value: { design: "a queue", confidence: 30 } });
  press("ArrowRight", pickers[0]!.input);
  assert.deepEqual(states.at(-1), { status: "ready", value: { design: "a queue", confidence: 50 } });
});

test("a version 1 card has no picker: Tab and arrows stay with the text box and the answer has no confidence", () => {
  const { box, handle, states, type, press, pickers } = mountEditor(1);
  assert.equal(pickers.length, 0);
  box.focus();
  assert.equal(handle.handleKeyDown!("Tab"), "pass");
  type("a queue");
  assert.equal(press("ArrowLeft"), false);
  assert.equal(press("ArrowRight"), false);
  assert.deepEqual(states.at(-1), { status: "ready", value: { design: "a queue" } });
});

test("Tab moves from the answer through I'm lost to the picker and passes on from the picker", () => {
  const { doc, box, handle, pickers, lost, type, press } = mountEditor(3);
  box.focus();
  assert.equal(handle.handleKeyDown!("Tab"), "handled");
  assert.equal(doc.activeElement, lost);
  assert.equal(handle.handleKeyDown!("Tab"), "handled");
  assert.equal(doc.activeElement, pickers[0]!.input);
  assert.equal(pickers[0]!.focuses, 1);
  assert.equal(handle.handleKeyDown!("Tab"), "pass");
  type("a queue");
  assert.equal(press("ArrowLeft", pickers[0]!.input), true);
  assert.equal(doc.activeElement, pickers[0]!.input, "the picker keeps focus while stepping");
});

test("a confidence set on the host picker before typing is kept for the answer", () => {
  const { states, type, pickers, handle } = mountEditor(3);
  pickers[0]!.props.onChange(90);
  assert.equal(pickers[0]!.props.value, 90);
  assert.equal(pickers[0]!.updates.some((u) => u.value === 90), true);
  // The host sends its saved empty answer back before any text is typed.
  handle.update({ answer: { status: "empty" }, active: true });
  assert.equal(pickers[0]!.props.value, 90);
  type("a queue");
  assert.deepEqual(states.at(-1), { status: "ready", value: { design: "a queue", confidence: 90 } });
});

test("dictation is appended with a space and stops at the answer's length cap", () => {
  const { box, states, handle, type } = mountEditor(3);
  type("first");
  void handle.appendTranscript!("second");
  assert.equal(box.value, "first second");
  void handle.appendTranscript!("x".repeat(MAX_DESIGN_CHARS + 500));
  assert.equal(box.value.length, MAX_DESIGN_CHARS);
  const last = states.at(-1) as { status: string; value: { design: string } };
  assert.equal(last.status, "ready");
  assert.equal(last.value.design.length, MAX_DESIGN_CHARS);
});

test("a disposed editor stops listening for keys and publishes nothing more", () => {
  const { doc, states, handle, type, press, pickers } = mountEditor(3);
  type("a queue");
  const before = states.length;
  handle.dispose();
  assert.equal(doc.keydown.length, 0);
  assert.equal(pickers[0]!.disposed, 1);
  assert.equal(press("ArrowLeft"), false);
  type("more");
  assert.equal(states.length, before);
});

test("Tab on the pick card moves from the options through I'm lost to the picker and passes on from the picker", () => {
  const { doc, radios, handle, pickers, lost } = mountEditor(3, OPTIONS);
  radios[1]!.focus();
  assert.equal(handle.handleKeyDown!("Tab"), "handled");
  assert.equal(doc.activeElement, lost);
  assert.equal(handle.handleKeyDown!("Tab"), "handled");
  assert.equal(doc.activeElement, pickers[0]!.input);
  assert.equal(pickers[0]!.focuses, 1);
  assert.equal(handle.handleKeyDown!("Tab"), "pass");
});

test("a disposed pick card removes its key listener and disposes its picker", () => {
  const { doc, radios, states, handle, pickers, press } = mountEditor(3, OPTIONS);
  handle.dispose();
  assert.equal(doc.keydown.length, 0);
  assert.equal(pickers[0]!.disposed, 1);
  assert.equal(press("ArrowLeft", radios[0]!), false);
  assert.equal(states.length, 0);
});

test("the pick card publishes the letter; a confidence set on the picker before the pick is kept for it", () => {
  const { radios, states, pick, press, pickers } = mountEditor(3, OPTIONS);
  assert.equal(radios.length, 2);
  assert.equal(pickers.length, 1, "the pick card mounts the host picker");
  pickers[0]!.props.onChange(90);
  assert.equal(states.length, 0, "nothing to publish before a pick");
  pick(1);
  assert.deepEqual(states.at(-1), { status: "ready", value: { choice: "B", confidence: 90 } });
  assert.equal(press("ArrowLeft"), true);
  assert.deepEqual(states.at(-1), { status: "ready", value: { choice: "B", confidence: 70 } });
  assert.equal(press("ArrowRight", pickers[0]!.input), true);
  assert.deepEqual(states.at(-1), { status: "ready", value: { choice: "B", confidence: 90 } });
});

test("the pick card shows a saved answer, and locks the picker once it is no longer active", () => {
  const { doc, radios, states, handle, pick, pickers, press } = mountEditor(3, OPTIONS);
  radios[0]!.focus();
  handle.update({ answer: { status: "ready", value: { choice: "A", confidence: 90 } }, active: false });
  assert.deepEqual(radios.map((r) => [r.checked, r.disabled]), [[true, true], [false, true]]);
  assert.equal(pickers[0]!.props.disabled, true);
  assert.equal(pickers[0]!.props.value, 90);
  const updates = pickers[0]!.updates.length;
  press("ArrowLeft", pickers[0]!.input);
  assert.equal(pickers[0]!.props.value, 90);
  press("ArrowRight", pickers[0]!.input);
  assert.equal(pickers[0]!.props.value, 90);
  pickers[0]!.props.onChange(30);
  assert.equal(pickers[0]!.props.value, 90);
  assert.equal(pickers[0]!.updates.length, updates);
  assert.equal(handle.handleKeyDown!("Tab"), "pass");
  assert.equal(pickers[0]!.focuses, 0);
  assert.equal(doc.activeElement, radios[0]);
  pick(1);
  assert.equal(states.length, 0);
});

test("I'm lost on the design card selects a Help request; typing and dictation deselect it and keep the draft", () => {
  const fresh = mountEditor(3);
  fresh.lost!.checked = true;
  fresh.lost!.fire("change");
  assert.deepEqual(fresh.states.at(-1), { status: "ready", value: { help: true } });
  fresh.lost!.checked = false;
  fresh.lost!.fire("change");
  assert.deepEqual(fresh.states.at(-1), { status: "empty" }, "unchecking I'm lost on an empty card undoes it");

  const { box, lost, states, type, handle } = mountEditor(3);
  type("a queue of pages");
  lost!.checked = true;
  lost!.fire("change");
  assert.deepEqual(states.at(-1), { status: "ready", value: { help: true } });
  // The host sends the Help request back as the controlled answer; the typed draft stays.
  handle.update({ answer: { status: "ready", value: { help: true } }, active: true });
  assert.equal(box.value, "a queue of pages");
  assert.equal(lost!.checked, true);
  lost!.checked = false;
  lost!.fire("change");
  assert.deepEqual(states.at(-1), { status: "ready", value: { design: "a queue of pages", confidence: 50 } });
  lost!.checked = true;
  lost!.fire("change");
  type("a queue of pages and a lock");
  assert.equal(lost!.checked, false, "typing deselects I'm lost");
  assert.deepEqual(states.at(-1), { status: "ready", value: { design: "a queue of pages and a lock", confidence: 50 } });

  // Dictation also deselects it and still appends to the draft.
  lost!.checked = true;
  lost!.fire("change");
  assert.deepEqual(states.at(-1), { status: "ready", value: { help: true } });
  void handle.appendTranscript!("spoken words");
  assert.equal(lost!.checked, false);
  assert.equal(box.value, "a queue of pages and a lock spoken words");
  assert.deepEqual(states.at(-1), {
    status: "ready",
    value: { design: "a queue of pages and a lock spoken words", confidence: 50 },
  });
});

test("I'm lost on the pick card selects a Help request; picking an option deselects it", () => {
  const { radios, lost, states, handle, pick } = mountEditor(3, OPTIONS);
  pick(1);
  assert.deepEqual(states.at(-1), { status: "ready", value: { choice: "B", confidence: 50 } });
  lost!.checked = true;
  lost!.fire("change");
  assert.deepEqual(states.at(-1), { status: "ready", value: { help: true } });
  assert.deepEqual(radios.map((r) => r.checked), [false, false], "selecting I'm lost clears the picked option");
  lost!.checked = false;
  lost!.fire("change");
  assert.deepEqual(states.at(-1), { status: "empty" }, "unchecking I'm lost undoes it");
  pick(0);
  assert.equal(lost!.checked, false, "picking an option deselects I'm lost");
  assert.deepEqual(states.at(-1), { status: "ready", value: { choice: "A", confidence: 50 } });
  lost!.checked = true;
  lost!.fire("change");
  pick(0);
  assert.equal(lost!.checked, false, "picking an option while I'm lost is selected deselects it");
  assert.deepEqual(states.at(-1), { status: "ready", value: { choice: "A", confidence: 50 } });

  // A saved Help request shows the choice selected and locks the card.
  handle.update({ answer: { status: "ready", value: { help: true } }, active: false });
  assert.equal(lost!.checked, true);
  assert.equal(lost!.disabled, true);
  assert.deepEqual(radios.map((r) => [r.checked, r.disabled]), [[false, true], [false, true]]);
});

test("on a version 3 card Tab goes from the answer to I'm lost and the picker, and arrows still move confidence", () => {
  const design = mountEditor(3);
  design.box.focus();
  assert.equal(design.handle.handleKeyDown!("Tab"), "handled");
  assert.equal(design.doc.activeElement, design.lost);
  assert.equal(design.handle.handleKeyDown!("Tab"), "handled");
  assert.equal(design.doc.activeElement, design.pickers[0]!.input);
  assert.equal(design.handle.handleKeyDown!("Tab"), "pass");

  const pickCard = mountEditor(3, OPTIONS);
  pickCard.radios[0]!.focus();
  assert.equal(pickCard.handle.handleKeyDown!("Tab"), "handled");
  assert.equal(pickCard.doc.activeElement, pickCard.lost);
  assert.equal(pickCard.handle.handleKeyDown!("Tab"), "handled");
  assert.equal(pickCard.doc.activeElement, pickCard.pickers[0]!.input);
  assert.equal(pickCard.handle.handleKeyDown!("Tab"), "pass");

  pickCard.pick(1);
  assert.equal(pickCard.press("ArrowLeft", pickCard.lost!), true);
  assert.deepEqual(pickCard.states.at(-1), { status: "ready", value: { choice: "B", confidence: 30 } });
});

test("Enter on a focused, unselected I'm lost selects it and is handled; once selected Enter passes", () => {
  const design = mountEditor(3);
  design.type("half typed");
  design.lost!.focus();
  assert.equal(design.handle.handleKeyDown!("Enter"), "handled", "Enter selected I'm lost instead of submitting the half-typed draft");
  assert.equal(design.lost!.checked, true);
  assert.deepEqual(design.states.at(-1), { status: "ready", value: { help: true } });
  assert.equal(design.handle.handleKeyDown!("Enter"), "pass", "once selected, the host may submit the Help request");
  assert.equal(design.lost!.checked, true);
  assert.deepEqual(design.states.at(-1), { status: "ready", value: { help: true } });
  design.box.focus();
  assert.equal(design.handle.handleKeyDown!("Enter"), "pass", "Enter outside I'm lost stays with the host");

  // Space is the native checkbox toggle and reaches the same publish path through change.
  design.lost!.focus();
  design.lost!.checked = false;
  design.lost!.fire("change");
  assert.deepEqual(design.states.at(-1), { status: "ready", value: { design: "half typed", confidence: 50 } });
  design.lost!.checked = true;
  design.lost!.fire("change");
  assert.deepEqual(design.states.at(-1), { status: "ready", value: { help: true } });

  const pickCard = mountEditor(3, OPTIONS);
  pickCard.pick(1);
  pickCard.lost!.focus();
  assert.equal(pickCard.handle.handleKeyDown!("Enter"), "handled");
  assert.equal(pickCard.lost!.checked, true);
  assert.deepEqual(pickCard.radios.map((r) => r.checked), [false, false]);
  assert.deepEqual(pickCard.states.at(-1), { status: "ready", value: { help: true } });
  assert.equal(pickCard.handle.handleKeyDown!("Enter"), "pass");
  pickCard.pick(0);
  pickCard.radios[0]!.focus();
  assert.equal(pickCard.handle.handleKeyDown!("Enter"), "pass", "Enter on an option stays with the host");
  assert.equal(pickCard.lost!.checked, false);
});

test("an answered Help request reads Asked for help in a neutral colour with no grade or answer text", () => {
  for (const typeId of [DESIGN_QUESTION.typeId, PICK_QUESTION.typeId]) {
    const { renderers, markdown, badges } = cards();
    const container = new FakeDocument().createElement("div");
    const header = new FakeDocument().createElement("div");
    const cleanup = renderers.get(typeId)!.mountAnswered!(container as unknown as HTMLElement, {
      chatId: "c1",
      questionId: "q-help",
      contractVersion: 3,
      variant: "teach",
      signal: new AbortController().signal,
      input: {
        question: "Your question",
        payload: typeId === PICK_QUESTION.typeId
          ? { problemId: "D1", constraintsGiven: 0, options: OPTIONS }
          : { problemId: "D1", constraintsGiven: 0 },
      },
      answer: { help: true },
      grading: { result: { help: true } },
      headerContainer: header as unknown as HTMLElement,
    } as never) as () => void;
    assert.equal(markdown.length, 0, "no answer body for a Help request");
    assert.deepEqual(badges, [{ text: "Asked for help" }], "neutral colour, no confidence");
    assert.equal(container.findAll("p").length, 0, "no grade detail");
    cleanup();
    assert.equal(container.children.length + header.children.length, 0);
  }
});

test("an answered card keeps the old solve wording before version 3 and says answer on version 3", () => {
  const render = (contractVersion: number) => {
    const { renderers } = cards();
    const container = new FakeDocument().createElement("div");
    renderers.get(DESIGN_QUESTION.typeId)!.mountAnswered!(container as unknown as HTMLElement, {
      chatId: "c1",
      questionId: "q1",
      contractVersion,
      variant: "teach",
      signal: new AbortController().signal,
      input: { question: "Your question", payload: { problemId: "D1", constraintsGiven: 0 } },
      answer: { design: "a queue", confidence: 50 },
      grading: { result: { verdict: "breaks", failedAt: 0, constraint: null, gradedBy: "model" } },
    } as never);
    return container.findAll("p").map((p) => p.textContent);
  };
  assert.deepEqual(render(2), ["Doesn't solve the problem yet."]);
  assert.deepEqual(render(3), ["Doesn't answer the question yet."]);
});

test("an answered card shows the answer, the verdict with the confidence, and the constraint it fails", () => {
  const { renderers, markdown, badges } = cards();
  const doc = new FakeDocument();
  const container = doc.createElement("div");
  const header = doc.createElement("div");
  const cleanup = renderers.get(DESIGN_QUESTION.typeId)!.mountAnswered!(container as unknown as HTMLElement, {
    signal: new AbortController().signal,
    input: { payload: { problemId: "D1", constraintsGiven: 1 } },
    answer: { design: "keep a list of pages", confidence: 90 },
    grading: { result: { verdict: "breaks", failedAt: 1, constraint: "pages link back to each other", gradedBy: "model" } },
    headerContainer: header as unknown as HTMLElement,
  } as never) as () => void;
  assert.deepEqual(markdown, ["keep a list of pages"]);
  assert.equal(badges[0]!.text, "Breaks · 90% sure");
  assert.ok(badges[0]!.color);
  assert.equal(header.children.length, 1, "the badge sits in the host's header");
  assert.deepEqual(container.findAll("p").map((p) => p.textContent), ["Breaks on: pages link back to each other"]);
  cleanup();
  assert.equal(container.children.length + header.children.length, 0);
});

test("an answered card whose grading failed reads Not graded", () => {
  const { renderers, badges } = cards();
  const container = new FakeDocument().createElement("div");
  void renderers.get(PICK_QUESTION.typeId)!.mountAnswered!(container as unknown as HTMLElement, {
    signal: new AbortController().signal,
    input: { payload: { problemId: "D1", constraintsGiven: 0, options: OPTIONS } },
    answer: { choice: "B" },
    grading: { error: "No cheap model is configured." },
  } as never);
  assert.deepEqual(badges, [{ text: "Not graded" }]);
});

const IDEA_REPLY = [
  { name: "Queue", explanation: "A line of things waiting their turn." },
  { name: "<b>Not HTML</b>", explanation: "<img src=x> One line." },
];

const ideaButton = (container: FakeElement) =>
  container.findAll("button").find((b) => b.textContent === "Good to know");

test("both cards load Good to know from the backend, show it closed as plain text, and toggle by mouse and keyboard", async () => {
  for (const card of [undefined, OPTIONS]) {
    const editor = mountEditor(3, card, { ideas: async () => IDEA_REPLY });
    await settle();
    assert.deepEqual(
      editor.calls.find((c) => c.operation === OPERATIONS.getBackgroundIdeas)?.input,
      { chatId: "c1", problemId: "D1" },
    );
    const button = ideaButton(editor.container);
    assert.ok(button, "Good to know has a toggle button");
    const chevron = button.findAll("span").find((s) => s.className === "rederive-good-to-know-chevron");
    assert.ok(chevron, "the toggle has a chevron");
    assert.equal(chevron.getAttribute("aria-hidden"), "true");
    const list = editor.container.findAll("ul").find((u) => u.getAttribute("id") === button.getAttribute("aria-controls"));
    assert.ok(list, "the toggle points at the ideas list");
    assert.equal(button.getAttribute("aria-expanded"), "false");
    assert.equal(list.style.display, "none");
    const text = collectText(editor.container);
    assert.ok(text.includes("Queue"));
    assert.ok(text.includes("A line of things waiting their turn."));
    assert.ok(text.includes("<b>Not HTML</b>"), "ideas are plain text");
    assert.ok(text.includes("<img src=x> One line."));
    assert.equal(editor.container.findAll("b").length, 0);
    assert.equal(editor.container.findAll("img").length, 0);

    button.fire("click");
    assert.equal(button.getAttribute("aria-expanded"), "true");
    assert.equal(list.style.display, "");
    button.fire("click");
    assert.equal(button.getAttribute("aria-expanded"), "false");

    button.focus();
    assert.equal(editor.handle.handleKeyDown!("Enter"), "handled");
    assert.equal(button.getAttribute("aria-expanded"), "true");
    assert.equal(editor.handle.handleKeyDown!("Enter"), "handled");
    assert.equal(button.getAttribute("aria-expanded"), "false");
    assert.equal(editor.press(" ", button), true);
    assert.equal(button.getAttribute("aria-expanded"), "true");
    assert.equal(editor.press(" ", button), true);
    assert.equal(button.getAttribute("aria-expanded"), "false");
  }
});

test("handleKeyDown Enter is handled on the toggle, passes elsewhere, and publishes nothing", async () => {
  for (const card of [undefined, OPTIONS]) {
    const editor = mountEditor(3, card, { ideas: async () => IDEA_REPLY });
    await settle();
    const button = ideaButton(editor.container)!;
    if (card) {
      editor.pick(0);
      editor.radios[1]!.focus();
      assert.equal(editor.handle.handleKeyDown!("Enter"), "pass");
    } else {
      editor.type("a draft");
      editor.box.focus();
      assert.equal(editor.handle.handleKeyDown!("Enter"), "pass");
    }
    const before = editor.states.length;
    const last = editor.states.at(-1);
    button.focus();
    assert.equal(editor.handle.handleKeyDown!("Enter"), "handled");
    assert.equal(button.getAttribute("aria-expanded"), "true");
    assert.equal(editor.handle.handleKeyDown!("Enter"), "handled");
    assert.equal(button.getAttribute("aria-expanded"), "false");
    assert.equal(editor.states.length, before);
    assert.deepEqual(editor.states.at(-1), last);
  }
});

test("a draft typed before the ideas arrive is kept", async () => {
  let resolveIdeas!: (value: unknown) => void;
  const pending = new Promise<unknown>((resolve) => {
    resolveIdeas = resolve;
  });
  const editor = mountEditor(3, undefined, { ideas: () => pending });
  editor.type("a draft in progress");
  const before = editor.states.length;
  resolveIdeas(IDEA_REPLY);
  await settle();
  assert.ok(ideaButton(editor.container), "the section appears once the ideas arrive");
  assert.equal(editor.box.value, "a draft in progress");
  assert.equal(editor.states.length, before);
  assert.deepEqual(editor.states.at(-1), { status: "ready", value: { design: "a draft in progress", confidence: 50 } });
});

test("Good to know is left out when there are no ideas or loading fails, and the card still works", async () => {
  const cases: IdeasReply[] = [
    async () => [],
    async () => false,
    async () => {
      throw new Error("backend down");
    },
  ];
  for (const ideas of cases) {
    for (const card of [undefined, OPTIONS]) {
      const editor = mountEditor(3, card, { ideas });
      await settle();
      assert.equal(ideaButton(editor.container), undefined);
      assert.equal(editor.container.findAll("div").some((d) => d.className.includes("good-to-know")), false);
      assert.doesNotMatch(collectText(editor.container), /Good to know/);
      if (card) editor.pick(1);
      else editor.type("a queue");
      assert.equal((editor.states.at(-1) as { status: string }).status, "ready");
    }
  }
});

test("Tab goes answer -> I'm lost -> confidence -> Good to know and on, without disturbing arrows, drafts or dictation", async () => {
  const ideas = async () => IDEA_REPLY;
  const design = mountEditor(3, undefined, { ideas });
  await settle();
  design.type("a draft");
  const button = ideaButton(design.container)!;
  design.box.focus();
  assert.equal(design.handle.handleKeyDown!("Tab"), "handled");
  assert.equal(design.doc.activeElement, design.lost);
  assert.equal(design.handle.handleKeyDown!("Tab"), "handled");
  assert.equal(design.doc.activeElement, design.pickers[0]!.input);
  assert.equal(design.handle.handleKeyDown!("Tab"), "handled");
  assert.equal(design.doc.activeElement, button);
  assert.equal(design.handle.handleKeyDown!("Tab"), "pass");
  assert.equal(design.press("ArrowLeft", button), true);
  assert.deepEqual(design.states.at(-1), { status: "ready", value: { design: "a draft", confidence: 30 } });
  void design.handle.appendTranscript!("more");
  assert.equal(design.box.value, "a draft more");
  const published = design.states.length;
  button.fire("click");
  await settle();
  assert.equal(design.box.value, "a draft more");
  assert.equal(design.states.length, published);

  const pick = mountEditor(3, OPTIONS, { ideas });
  await settle();
  const pickButton = ideaButton(pick.container)!;
  pick.pick(0);
  pick.radios[1]!.focus();
  assert.equal(pick.handle.handleKeyDown!("Tab"), "handled");
  assert.equal(pick.doc.activeElement, pick.lost);
  assert.equal(pick.handle.handleKeyDown!("Tab"), "handled");
  assert.equal(pick.doc.activeElement, pick.pickers[0]!.input);
  assert.equal(pick.handle.handleKeyDown!("Tab"), "handled");
  assert.equal(pick.doc.activeElement, pickButton);
  assert.equal(pick.handle.handleKeyDown!("Tab"), "pass");
  assert.equal(pick.press("ArrowLeft", pickButton), true);
  assert.deepEqual(pick.states.at(-1), { status: "ready", value: { choice: "A", confidence: 30 } });

  const old = mountEditor(1, undefined, { ideas });
  await settle();
  const oldButton = ideaButton(old.container)!;
  old.box.focus();
  assert.equal(old.handle.handleKeyDown!("Tab"), "handled");
  assert.equal(old.doc.activeElement, oldButton);
  assert.equal(old.handle.handleKeyDown!("Tab"), "pass");
  assert.equal(old.press("ArrowLeft", oldButton), false);
});

test("Enter selects an unselected I'm lost and toggles Good to know independently, both handled", async () => {
  for (const card of [undefined, OPTIONS]) {
    const editor = mountEditor(3, card, { ideas: async () => IDEA_REPLY });
    await settle();
    const button = ideaButton(editor.container)!;
    editor.lost!.focus();
    assert.equal(editor.handle.handleKeyDown!("Enter"), "handled");
    assert.equal(editor.lost!.checked, true);
    assert.deepEqual(editor.states.at(-1), { status: "ready", value: { help: true } });
    assert.equal(button.getAttribute("aria-expanded"), "false", "Enter on I'm lost leaves Good to know closed");
    button.focus();
    assert.equal(editor.handle.handleKeyDown!("Enter"), "handled");
    assert.equal(button.getAttribute("aria-expanded"), "true");
    assert.equal(editor.lost!.checked, true, "Enter on Good to know leaves I'm lost selected");
  }
});

test("a late ideas reply never changes a card that is gone", async () => {
  for (const card of [undefined, OPTIONS]) {
    let resolveIdeas!: (value: unknown) => void;
    const pending = new Promise<unknown>((resolve) => {
      resolveIdeas = resolve;
    });
    const editor = mountEditor(3, card, { ideas: () => pending });
    const root = editor.container.children[0]!;
    const before = root.children.length;
    editor.handle.dispose();
    resolveIdeas(IDEA_REPLY);
    await settle();
    assert.equal(editor.container.children.length, 0);
    assert.equal(root.children.length, before);
    assert.equal(root.findAll("button").filter((b) => b.textContent === "Good to know").length, 0);
  }
});
