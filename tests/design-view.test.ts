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
import { FakeDocument, type FakeElement } from "./fake-dom.ts";

const OPTIONS = [
  { letter: "A", text: "one big table" },
  { letter: "B", text: "a table per word" },
];

interface FakePicker {
  input: FakeElement;
  props: { label: string; value: Confidence; onChange: (value: Confidence) => void; disabled?: boolean };
  updates: { value?: Confidence; disabled?: boolean }[];
  focuses: number;
  disposed: number;
}

/** Both card renderers, with host widgets that only record what they were given. */
function cards() {
  const renderers = new Map<string, PluginQuestionRenderer>();
  const markdown: string[] = [];
  const badges: { text: string; color?: string }[] = [];
  const pickers: FakePicker[] = [];
  const widget = { update: () => undefined, dispose: () => undefined };
  registerDesignCards({
    registerQuestionRenderer: (r: PluginQuestionRenderer) => renderers.set(r.id, r),
    call: () => Promise.resolve(false),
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
  return { renderers, markdown, badges, pickers };
}

/** Mount a card's answer editor: the design card's, or with `options` the pick card's. */
function mountEditor(contractVersion: number, options?: typeof OPTIONS) {
  const { renderers, pickers } = cards();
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
  return { doc, box: box!, radios, lost, states, handle, type, pick, press, pickers };
}

test("typing publishes ready, unready and empty, with the picker's resting 50%", () => {
  const { states, type, pickers } = mountEditor(2);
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
  const { doc, states, type, press } = mountEditor(2);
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
  const { states, type, press, pickers } = mountEditor(2);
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

test("Tab moves from the answer to the picker and passes on from the picker", () => {
  const { doc, box, handle, pickers, type, press } = mountEditor(2);
  box.focus();
  assert.equal(handle.handleKeyDown!("Tab"), "handled");
  assert.equal(doc.activeElement, pickers[0]!.input);
  assert.equal(pickers[0]!.focuses, 1);
  assert.equal(handle.handleKeyDown!("Tab"), "pass");
  type("a queue");
  assert.equal(press("ArrowLeft", pickers[0]!.input), true);
  assert.equal(doc.activeElement, pickers[0]!.input, "the picker keeps focus while stepping");
});

test("a confidence set on the host picker before typing is kept for the answer", () => {
  const { states, type, pickers, handle } = mountEditor(2);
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
  const { box, states, handle, type } = mountEditor(2);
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
  const { doc, states, handle, type, press, pickers } = mountEditor(2);
  type("a queue");
  const before = states.length;
  handle.dispose();
  assert.equal(doc.keydown.length, 0);
  assert.equal(pickers[0]!.disposed, 1);
  assert.equal(press("ArrowLeft"), false);
  type("more");
  assert.equal(states.length, before);
});

test("Tab on the pick card moves from the options to the picker and passes on from the picker", () => {
  const { doc, radios, handle, pickers } = mountEditor(2, OPTIONS);
  radios[1]!.focus();
  assert.equal(handle.handleKeyDown!("Tab"), "handled");
  assert.equal(doc.activeElement, pickers[0]!.input);
  assert.equal(pickers[0]!.focuses, 1);
  assert.equal(handle.handleKeyDown!("Tab"), "pass");
});

test("a disposed pick card removes its key listener and disposes its picker", () => {
  const { doc, radios, states, handle, pickers, press } = mountEditor(2, OPTIONS);
  handle.dispose();
  assert.equal(doc.keydown.length, 0);
  assert.equal(pickers[0]!.disposed, 1);
  assert.equal(press("ArrowLeft", radios[0]!), false);
  assert.equal(states.length, 0);
});

test("the pick card publishes the letter; a confidence set on the picker before the pick is kept for it", () => {
  const { radios, states, pick, press, pickers } = mountEditor(2, OPTIONS);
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
  const { doc, radios, states, handle, pick, pickers, press } = mountEditor(2, OPTIONS);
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

test("a card left open from before 0.5.0 keeps its old controls: no I'm lost choice; version 2 keeps its picker", () => {
  for (const version of [1, 2]) {
    for (const options of [undefined, OPTIONS]) {
      const card = mountEditor(version, options);
      assert.equal(card.lost, undefined, `version ${version} has no I'm lost choice`);
    }
  }
  assert.equal(mountEditor(2).pickers.length, 1, "version 2 keeps the confidence picker it was posed with");
  assert.equal(mountEditor(1).pickers.length, 0);
  for (const options of [undefined, OPTIONS]) {
    const current = mountEditor(3, options);
    assert.ok(current.lost, "version 3 has the I'm lost choice on both cards");
    assert.equal(current.lost.getAttribute("aria-label"), "I'm lost");
  }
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
