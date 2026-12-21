// Ticket #29: "Go to question" in the Trail popup, through the frontend's activation on the
// stand-in DOM. The plugin records only its own card elements, by question ID, and the popup
// jumps to the oldest of the Problem's cards that is currently on the page.
import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  PluginFrontendContext,
  PluginQuestionEditorHandle,
  PluginQuestionEditorProps,
  PluginQuestionRenderer,
  PluginSidePanelContext,
} from "learnharness-plugin-api";
import { DESIGN_QUESTION, PICK_QUESTION } from "../src/design-card.ts";
import { activate } from "../src/main.ts";
import { OPERATIONS } from "../src/names.ts";
import { FakeDocument, type FakeElement } from "./fake-dom.ts";

const settle = () => new Promise((resolve) => setImmediate(resolve));

interface PendingPanelCall {
  input: unknown;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface FakePopover {
  anchor: FakeElement;
  props: any;
  active: boolean;
  disposed: number;
  container: FakeElement;
  cleanup: (() => void) | null;
}

interface PanelDefinition {
  mount(container: HTMLElement, context: PluginSidePanelContext): void | (() => void);
}

function activateApp() {
  const panelDef: { current: PanelDefinition | null } = { current: null };
  const renderers = new Map<string, PluginQuestionRenderer>();
  const panelCalls: PendingPanelCall[] = [];
  const appListeners: ((event: any) => void)[] = [];
  const popovers: FakePopover[] = [];
  const activePopovers = new Map<FakeElement, FakePopover>();
  const widget = { update: () => undefined, dispose: () => undefined };
  const ctx = {
    signal: new AbortController().signal,
    call: (operation: string, input?: unknown) => {
      if (operation === OPERATIONS.getUpdateNotice) return Promise.resolve(false);
      if (operation === OPERATIONS.getSettings) return Promise.resolve({ defaultMode: "auto", defaultRepo: "" });
      if (operation === OPERATIONS.getPanel) {
        return new Promise<unknown>((resolve, reject) => panelCalls.push({ input, resolve, reject }));
      }
      if (operation === OPERATIONS.getBackgroundIdeas) return Promise.resolve([]);
      if (operation === OPERATIONS.claimPanelOpen) return Promise.resolve(false);
      if (operation === OPERATIONS.cancelStart) return Promise.resolve(null);
      return Promise.reject(new Error(`not faked: ${operation}`));
    },
    registerQuestionRenderer: (renderer: PluginQuestionRenderer) => {
      renderers.set(renderer.id, renderer);
      return () => undefined;
    },
    registerSidePanel: (definition: PanelDefinition) => {
      panelDef.current = definition;
      return {
        open: () => ({ dispose: () => undefined }),
        dispose: () => undefined,
      };
    },
    registerAction: () => () => undefined,
    placeAction: () => () => undefined,
    registerSettings: () => () => undefined,
    registerSubmissionInterceptor: () => () => undefined,
    registerToolRenderer: () => () => undefined,
    onAppEvent: (listener: (event: any) => void) => {
      appListeners.push(listener);
      return () => {
        const at = appListeners.indexOf(listener);
        if (at !== -1) appListeners.splice(at, 1);
      };
    },
    onNotification: () => () => undefined,
    onResync: () => () => undefined,
    ui: {
      mountConfidencePicker: () => ({ ...widget, focus: () => undefined }),
      mountMarkdown: () => ({ ...widget }),
      mountBadge: () => ({ ...widget }),
      mountButton: (slot: FakeElement, props: { label: string; onClick: () => unknown }) => {
        const element = slot.ownerDocument.createElement("button");
        element.textContent = props.label;
        element.addEventListener("click", () => props.onClick());
        slot.append(element);
        return {
          update: () => undefined,
          dispose: () => element.remove(),
        };
      },
      mountSettingsRows: () => widget,
      openDialog: () => ({ update: () => undefined, dispose: () => undefined }),
      openPopover: (anchor: FakeElement, props: any) => {
        const existing = activePopovers.get(anchor);
        if (existing) {
          activePopovers.delete(anchor);
          existing.active = false;
          if (typeof existing.props.onClose === "function") existing.props.onClose();
          return { update: () => undefined, dispose: () => undefined };
        }
        const container = anchor.ownerDocument.createElement("div");
        const entry: FakePopover = { anchor, props, active: true, disposed: 0, container, cleanup: null };
        popovers.push(entry);
        activePopovers.set(anchor, entry);
        const popupController = new AbortController();
        const cleanup = typeof props.content === "function" ? props.content(container, popupController.signal) : null;
        entry.cleanup = typeof cleanup === "function" ? cleanup : null;
        return {
          update: (next: any) => {
            if (entry.active) entry.props = { ...entry.props, ...next };
          },
          dispose: () => {
            if (entry.disposed) return;
            entry.disposed++;
            entry.active = false;
            popupController.abort();
            entry.cleanup?.();
            if (activePopovers.get(anchor) === entry) activePopovers.delete(anchor);
          },
        };
      },
    },
  };
  activate(ctx as unknown as PluginFrontendContext);
  const fireRecordChanged = () => {
    for (const listener of [...appListeners]) listener({ type: "record-changed", chatId: "c1" });
  };
  return { panelDef, renderers, panelCalls, popovers, fireRecordChanged };
}

function openPanel(app: ReturnType<typeof activateApp>, doc: FakeDocument) {
  const definition = app.panelDef.current;
  if (!definition) throw new Error("no side panel registered");
  const container = doc.createElement("div");
  const controller = new AbortController();
  const cleanup = definition.mount(
    container as unknown as HTMLElement,
    {
      surface: "session",
      sessionId: "c1",
      kind: "teaching",
      surfaceTarget: {},
      signal: controller.signal,
      view: {},
    } as unknown as PluginSidePanelContext,
  );
  const resolve = async (view: unknown) => {
    app.panelCalls.at(-1)!.resolve(view);
    await settle();
  };
  return { container, controller, cleanup, resolve };
}

function mountEditor(
  app: ReturnType<typeof activateApp>,
  doc: FakeDocument,
  kind: "design" | "pick",
  questionId: string,
  options: { active?: boolean } = {},
) {
  const typeId = kind === "pick" ? PICK_QUESTION.typeId : DESIGN_QUESTION.typeId;
  const renderer = app.renderers.get(typeId);
  assert.ok(renderer, `renderer for ${kind}`);
  const container = doc.createElement("div");
  const controller = new AbortController();
  const props = {
    chatId: "c1",
    questionId,
    contractVersion: 2,
    active: options.active ?? true,
    answer: { status: "empty" },
    input: {
      question: "Your question",
      payload: kind === "pick"
        ? { problemId: "D1", constraintsGiven: 0, options: [{ letter: "A", text: "one" }, { letter: "B", text: "two" }] }
        : { problemId: "D1", constraintsGiven: 0 },
    },
    signal: controller.signal,
    onChange: () => undefined,
  } as unknown as PluginQuestionEditorProps;
  const handle = renderer!.mountAnswerEditor(container as unknown as HTMLElement, props) as PluginQuestionEditorHandle;
  return { container, root: container.children[0]!, handle, controller };
}

function mountAnswered(
  app: ReturnType<typeof activateApp>,
  doc: FakeDocument,
  kind: "design" | "pick",
  questionId: string,
) {
  const typeId = kind === "pick" ? PICK_QUESTION.typeId : DESIGN_QUESTION.typeId;
  const renderer = app.renderers.get(typeId);
  assert.ok(renderer, `renderer for ${kind}`);
  const container = doc.createElement("div");
  const controller = new AbortController();
  const result = renderer!.mountAnswered!(container as unknown as HTMLElement, {
    chatId: "c1",
    questionId,
    contractVersion: 2,
    variant: "teach",
    signal: controller.signal,
    input: {
      question: "Old question",
      payload: kind === "pick"
        ? { problemId: "D1", constraintsGiven: 0, options: [{ letter: "A", text: "one" }] }
        : { problemId: "D1", constraintsGiven: 0 },
    },
    answer: kind === "pick" ? { choice: "A", confidence: 50 } : { design: "old answer", confidence: 50 },
    grading: { result: { verdict: "holds", failedAt: null, constraint: null, gradedBy: "model" } },
  } as never) as (() => void) | void;
  const cleanup = typeof result === "function" ? result : () => undefined;
  return { container, root: container.children[0]!, cleanup, controller };
}

const textPopup = (text: string) => ({ kind: "text" as const, text });
const detailsPopup = () => ({
  kind: "details" as const,
  problem: "problem",
  technique: "technique",
  definition: "definition",
  inThisCode: "in code",
  files: ["a.c"],
});

function trailBoxes(container: FakeElement): FakeElement[] {
  return container.findAll("button").filter((b) => b.className === "rederive-panel-trail-entry");
}

function goButton(popover: FakePopover): FakeElement | undefined {
  return popover.container.findAll("button").find((b) => b.textContent === "Go to question");
}

const panelView = (trail: unknown[]) => ({
  repoName: "tiny",
  problem: null,
  constraints: [],
  attempts: [],
  trail,
});

const insideRect = { top: 100, bottom: 200, left: 0, right: 100 };
const outsideRect = { top: -500, bottom: -400, left: 0, right: 100 };

let nextId = 0;
const freshId = (label: string) => `go-${label}-${++nextId}`;

test("the popup shows Go to question only for a Problem whose card is on the page; the root never shows it", async () => {
  const app = activateApp();
  const doc = new FakeDocument();
  const oldId = freshId("old");
  const newId = freshId("new");
  const missingId = freshId("missing");
  const otherId = freshId("other");
  const oldCard = mountAnswered(app, doc, "design", oldId);
  const newCard = mountAnswered(app, doc, "design", newId);
  const panel = openPanel(app, doc);
  await panel.resolve(panelView([
    { title: "Root", state: "root", popup: textPopup("root problem"), cardIds: [] },
    { title: "Other chat", state: "finished", popup: detailsPopup(), cardIds: [otherId] },
    { title: "Dismissed", state: "skipped", popup: textPopup("scene"), cardIds: [missingId] },
    { title: "Current", state: "current", popup: textPopup("scene"), cardIds: [oldId, newId] },
  ]));
  const boxes = trailBoxes(panel.container);
  assert.equal(boxes.length, 4);

  boxes[0]!.fire("click");
  assert.equal(app.popovers.at(-1)!.active, true);
  assert.equal(goButton(app.popovers.at(-1)!), undefined, "the root has no Go to question button");
  assert.equal(app.popovers.at(-1)!.container.findAll("button").length, 0);

  boxes[1]!.fire("click");
  assert.equal(app.popovers.at(-1)!.active, true);
  assert.equal(goButton(app.popovers.at(-1)!), undefined, "a Problem with no card on this page has no button");

  boxes[2]!.fire("click");
  assert.equal(app.popovers.at(-1)!.active, true);
  assert.equal(goButton(app.popovers.at(-1)!), undefined, "a dismissed card is not on the page");

  boxes[3]!.fire("click");
  const popover = app.popovers.at(-1)!;
  const button = goButton(popover);
  assert.ok(button, "a Problem with a card on the page shows Go to question");
  assert.equal(button.type, "button");
  assert.equal(popover.container.findAll("button").length, 1, "there is no close button");

  oldCard.cleanup();
  newCard.cleanup();
  panel.cleanup?.();
});

test("Go to question closes the popup, jumps instantly and focuses the oldest card with preventScroll", async () => {
  const app = activateApp();
  const doc = new FakeDocument();
  const oldId = freshId("old");
  const newId = freshId("new");
  const oldCard = mountAnswered(app, doc, "design", oldId);
  const newCard = mountAnswered(app, doc, "design", newId);
  const panel = openPanel(app, doc);
  await panel.resolve(panelView([
    { title: "Current", state: "current", popup: textPopup("scene"), cardIds: [oldId, newId] },
  ]));
  trailBoxes(panel.container)[0]!.fire("click");
  const popover = app.popovers.at(-1)!;
  const button = goButton(popover)!;
  button.fire("click");

  assert.equal(popover.active, false, "the popup closes");
  assert.equal(popover.disposed, 1);
  assert.deepEqual(oldCard.root.scrollCalls, [{ block: "center", behavior: "instant" }]);
  assert.equal(oldCard.root.tabIndex, -1);
  assert.equal(doc.activeElement, oldCard.root);
  assert.deepEqual(oldCard.root.focusOptions, { preventScroll: true });
  assert.equal(newCard.root.scrollCalls.length, 0, "only the oldest card is the target");
  assert.equal(newCard.root.focusOptions, null);

  oldCard.cleanup();
  newCard.cleanup();
  panel.cleanup?.();
});

test("an unanswered open card puts focus in its own answer field, or falls back to the card", async () => {
  const designApp = activateApp();
  const designDoc = new FakeDocument();
  const designId = freshId("design");
  const design = mountEditor(designApp, designDoc, "design", designId);
  const designPanel = openPanel(designApp, designDoc);
  await designPanel.resolve(panelView([
    { title: "Current", state: "current", popup: textPopup("scene"), cardIds: [designId] },
  ]));
  trailBoxes(designPanel.container)[0]!.fire("click");
  goButton(designApp.popovers.at(-1)!)!.fire("click");
  const box = design.container.findAll("textarea")[0]!;
  assert.deepEqual(design.root.scrollCalls, [{ block: "center", behavior: "instant" }]);
  assert.equal(design.root.tabIndex, -1);
  assert.equal(designDoc.activeElement, box, "the design card's answer field gets focus");
  assert.deepEqual(box.focusOptions, { preventScroll: true });
  design.handle.dispose();
  designPanel.cleanup?.();

  const pickApp = activateApp();
  const pickDoc = new FakeDocument();
  const pickId = freshId("pick");
  const pick = mountEditor(pickApp, pickDoc, "pick", pickId);
  const pickPanel = openPanel(pickApp, pickDoc);
  await pickPanel.resolve(panelView([
    { title: "Current", state: "current", popup: textPopup("scene"), cardIds: [pickId] },
  ]));
  trailBoxes(pickPanel.container)[0]!.fire("click");
  goButton(pickApp.popovers.at(-1)!)!.fire("click");
  const radio = pick.container.findAll("input").find((i) => i.type === "radio")!;
  assert.equal(pickDoc.activeElement, radio, "the pick card's first option gets focus");
  assert.deepEqual(radio.focusOptions, { preventScroll: true });
  pick.handle.dispose();
  pickPanel.cleanup?.();

  const disabledApp = activateApp();
  const disabledDoc = new FakeDocument();
  const disabledId = freshId("disabled-pick");
  const disabled = mountEditor(disabledApp, disabledDoc, "pick", disabledId, { active: false });
  const disabledPanel = openPanel(disabledApp, disabledDoc);
  await disabledPanel.resolve(panelView([
    { title: "Current", state: "current", popup: textPopup("scene"), cardIds: [disabledId] },
  ]));
  trailBoxes(disabledPanel.container)[0]!.fire("click");
  goButton(disabledApp.popovers.at(-1)!)!.fire("click");
  assert.equal(disabledDoc.activeElement, disabled.root, "when the field can't take focus, the card does");
  assert.deepEqual(disabled.root.focusOptions, { preventScroll: true });
  disabled.handle.dispose();
  disabledPanel.cleanup?.();
});

test("with I'm lost selected on the pick card, focus goes to it", async () => {
  const app = activateApp();
  const doc = new FakeDocument();
  const id = freshId("lost-pick");
  const pick = mountEditor(app, doc, "pick", id);
  const lost = pick.container.findAll("input").find((input) => input.type === "checkbox");
  assert.ok(lost, "the pick card has the I'm lost choice");
  lost.checked = true;
  lost.fire("change");
  const panel = openPanel(app, doc);
  await panel.resolve(panelView([
    { title: "Current", state: "current", popup: textPopup("scene"), cardIds: [id] },
  ]));
  trailBoxes(panel.container)[0]!.fire("click");
  goButton(app.popovers.at(-1)!)!.fire("click");
  assert.deepEqual(pick.root.scrollCalls, [{ block: "center", behavior: "instant" }]);
  assert.equal(doc.activeElement, lost, "focus goes to the selected I'm lost choice");
  assert.deepEqual(lost.focusOptions, { preventScroll: true });
  pick.handle.dispose();
  panel.cleanup?.();
});

test("the first jump dispatches a wheel event on the card root before it, and the wheel does not stop the re-check", async () => {
  const app = activateApp();
  const doc = new FakeDocument();
  const id = freshId("wheel-first");
  const card = mountAnswered(app, doc, "design", id);
  card.root.rect = { ...insideRect };
  const panel = openPanel(app, doc);
  await panel.resolve(panelView([
    { title: "Current", state: "current", popup: textPopup("scene"), cardIds: [id] },
  ]));
  const order: string[] = [];
  const dispatch = card.root.dispatchEvent.bind(card.root);
  card.root.dispatchEvent = (event) => {
    order.push("wheel");
    return dispatch(event);
  };
  const scroll = card.root.scrollIntoView.bind(card.root);
  card.root.scrollIntoView = (options) => {
    order.push("scroll");
    scroll(options);
  };
  trailBoxes(panel.container)[0]!.fire("click");
  const button = goButton(app.popovers.at(-1)!)!;
  const goOrderStart = order.length;
  button.fire("click");
  assert.deepEqual(order.slice(goOrderStart, goOrderStart + 2), ["wheel", "scroll"]);
  assert.equal(card.root.dispatchedEvents.length, 1, "one wheel event is dispatched");
  const event = card.root.dispatchedEvents[0] as { type: string; deltaY: number; bubbles: boolean };
  assert.equal(event.type, "wheel");
  assert.equal(event.deltaY, -1);
  assert.equal(event.bubbles, true);

  card.root.rect = { ...outsideRect };
  doc.nextAnimationFrame(0);
  assert.equal(card.root.scrollCalls.length, 2, "the dispatched wheel event does not stop the re-check");
  panel.controller.abort();
  card.cleanup();
  panel.cleanup?.();
});

test("the jump is re-checked for 350 ms; a drift at 300 ms is corrected, one at 400 ms is not, and the listeners are gone after it ends", async () => {
  for (const scenario of [
    { driftAt: 300, corrected: true },
    { driftAt: 400, corrected: false },
  ]) {
    const app = activateApp();
    const doc = new FakeDocument();
    const id = freshId(`time-${scenario.driftAt}`);
    const card = mountAnswered(app, doc, "design", id);
    card.root.rect = { ...insideRect };
    const panel = openPanel(app, doc);
    await panel.resolve(panelView([
      { title: "Current", state: "current", popup: textPopup("scene"), cardIds: [id] },
    ]));
    trailBoxes(panel.container)[0]!.fire("click");
    const button = goButton(app.popovers.at(-1)!)!;
    doc.press("Enter", button); // the key press that opens the button must not cancel its jump
    button.fire("click");
    assert.equal(card.root.scrollCalls.length, 1);
    for (const type of ["wheel", "touchmove", "pointerdown", "keydown"]) {
      assert.equal(doc.windowListenerCount(type), 1, `${type} listener is live during the re-check`);
    }

    doc.nextAnimationFrame(0);
    card.root.rect = { ...outsideRect };
    doc.fireWindow("scroll"); // the host's follow-the-end scroll must not stop the re-check
    doc.nextAnimationFrame(scenario.driftAt);
    const expected = scenario.corrected ? 2 : 1;
    assert.equal(
      card.root.scrollCalls.length,
      expected,
      scenario.corrected ? "a drift at 300 ms is corrected" : "a drift at 400 ms is not corrected",
    );
    if (scenario.corrected) doc.nextAnimationFrame(400);
    for (const type of ["wheel", "touchmove", "pointerdown", "keydown"]) {
      assert.equal(doc.windowListenerCount(type), 0, `${type} listener is gone after the re-check ends`);
    }

    card.cleanup();
    panel.cleanup?.();
  }
});

test("the popup closes before the jump, and the jump comes before focus", async () => {
  const app = activateApp();
  const doc = new FakeDocument();
  const id = freshId("order");
  const card = mountAnswered(app, doc, "design", id);
  const panel = openPanel(app, doc);
  await panel.resolve(panelView([
    { title: "Current", state: "current", popup: textPopup("scene"), cardIds: [id] },
  ]));
  trailBoxes(panel.container)[0]!.fire("click");
  const popover = app.popovers.at(-1)!;
  const button = goButton(popover)!;
  const order: string[] = [];
  const cleanup = popover.cleanup;
  popover.cleanup = () => {
    order.push("popup");
    cleanup?.();
  };
  const scroll = card.root.scrollIntoView.bind(card.root);
  card.root.scrollIntoView = (options) => {
    order.push("scroll");
    scroll(options);
  };
  const focus = card.root.focus.bind(card.root);
  card.root.focus = (options) => {
    order.push("focus");
    focus(options);
  };
  button.fire("click");
  assert.deepEqual(order, ["popup", "scroll", "focus"]);

  card.cleanup();
  panel.cleanup?.();
});

test("re-checking stops on the learner's own input, not on a host scroll", async () => {
  for (const action of ["wheel", "touchmove", "pointerdown", "key"] as const) {
    const app = activateApp();
    const doc = new FakeDocument();
    const id = freshId(action);
    const card = mountAnswered(app, doc, "design", id);
    card.root.rect = { ...insideRect };
    const panel = openPanel(app, doc);
    await panel.resolve(panelView([
      { title: "Current", state: "current", popup: textPopup("scene"), cardIds: [id] },
    ]));
    trailBoxes(panel.container)[0]!.fire("click");
    goButton(app.popovers.at(-1)!)!.fire("click");
    card.root.rect = { ...outsideRect };
    if (action === "key") doc.press("Escape", doc.createElement("div"));
    else doc.fireWindow(action);
    doc.nextAnimationFrame();
    assert.equal(card.root.scrollCalls.length, 1, `a learner ${action} stops the re-check`);

    card.cleanup();
    panel.cleanup?.();
  }

  const app = activateApp();
  const doc = new FakeDocument();
  const id = freshId("host-scroll");
  const card = mountAnswered(app, doc, "design", id);
  card.root.rect = { ...insideRect };
  const panel = openPanel(app, doc);
  await panel.resolve(panelView([
    { title: "Current", state: "current", popup: textPopup("scene"), cardIds: [id] },
  ]));
  trailBoxes(panel.container)[0]!.fire("click");
  goButton(app.popovers.at(-1)!)!.fire("click");
  card.root.rect = { ...outsideRect };
  doc.fireWindow("scroll");
  doc.nextAnimationFrame();
  assert.equal(card.root.scrollCalls.length, 2, "a host scroll does not stop the re-check");
  card.cleanup();
  panel.cleanup?.();
});

test("re-checking stops when the card or panel goes away", async () => {
  const cardApp = activateApp();
  const cardDoc = new FakeDocument();
  const cardId = freshId("gone-card");
  const card = mountEditor(cardApp, cardDoc, "design", cardId);
  card.root.rect = { ...insideRect };
  const cardPanel = openPanel(cardApp, cardDoc);
  await cardPanel.resolve(panelView([
    { title: "Current", state: "current", popup: textPopup("scene"), cardIds: [cardId] },
  ]));
  trailBoxes(cardPanel.container)[0]!.fire("click");
  goButton(cardApp.popovers.at(-1)!)!.fire("click");
  card.handle.dispose();
  card.root.rect = { ...outsideRect };
  cardDoc.nextAnimationFrame();
  assert.equal(card.root.scrollCalls.length, 1, "a forgotten card stops the re-check");
  cardPanel.cleanup?.();

  const panelApp = activateApp();
  const panelDoc = new FakeDocument();
  const panelId = freshId("gone-panel");
  const panelCard = mountAnswered(panelApp, panelDoc, "design", panelId);
  const panel = openPanel(panelApp, panelDoc);
  await panel.resolve(panelView([
    { title: "Current", state: "current", popup: textPopup("scene"), cardIds: [panelId] },
  ]));
  trailBoxes(panel.container)[0]!.fire("click");
  goButton(panelApp.popovers.at(-1)!)!.fire("click");
  panel.controller.abort();
  panelCard.root.rect = { ...outsideRect };
  panelDoc.nextAnimationFrame();
  assert.equal(panelCard.root.scrollCalls.length, 1, "a gone panel stops the re-check");
  panel.cleanup?.();
  panelCard.cleanup();
});

test("a new answered card with the same question ID replaces the old editor; disposing the old one does not forget it", async () => {
  const app = activateApp();
  const doc = new FakeDocument();
  const id = freshId("replaced");
  const editor = mountEditor(app, doc, "design", id);
  const answered = mountAnswered(app, doc, "design", id);
  editor.handle.dispose(); // the old editor is disposed after the answered card is drawn
  const panel = openPanel(app, doc);
  await panel.resolve(panelView([
    { title: "Current", state: "current", popup: textPopup("scene"), cardIds: [id] },
  ]));
  trailBoxes(panel.container)[0]!.fire("click");
  const button = goButton(app.popovers.at(-1)!);
  assert.ok(button, "the answered card is still recorded");
  button.fire("click");
  assert.equal(editor.root.scrollCalls.length, 0);
  assert.deepEqual(answered.root.scrollCalls, [{ block: "center", behavior: "instant" }]);
  assert.equal(doc.activeElement, answered.root);
  assert.equal(answered.root.tabIndex, -1);

  answered.cleanup();
  panel.cleanup?.();
});

test("after a reload or a chat switch the newly drawn card is the one the popup goes to", async () => {
  const id = freshId("reload");
  const firstApp = activateApp();
  const firstDoc = new FakeDocument();
  const first = mountAnswered(firstApp, firstDoc, "design", id);
  first.cleanup();

  const secondApp = activateApp();
  const secondDoc = new FakeDocument();
  const second = mountAnswered(secondApp, secondDoc, "design", id);
  const panel = openPanel(secondApp, secondDoc);
  await panel.resolve(panelView([
    { title: "Current", state: "current", popup: textPopup("scene"), cardIds: [id] },
  ]));
  trailBoxes(panel.container)[0]!.fire("click");
  goButton(secondApp.popovers.at(-1)!)!.fire("click");
  assert.equal(first.root.scrollCalls.length, 0, "the removed card is forgotten");
  assert.deepEqual(second.root.scrollCalls, [{ block: "center", behavior: "instant" }]);
  assert.equal(secondDoc.activeElement, second.root);

  second.cleanup();
  panel.cleanup?.();
});

test("a changed question ID keeps the Trail box and its open popup, and the click uses the fresh IDs", async () => {
  const app = activateApp();
  const doc = new FakeDocument();
  const firstId = freshId("first");
  const secondId = freshId("second");
  const firstCard = mountAnswered(app, doc, "design", firstId);
  const panel = openPanel(app, doc);
  const entry = { title: "Current", state: "current", popup: textPopup("scene") };
  await panel.resolve(panelView([{ ...entry, cardIds: [firstId] }]));
  const box = trailBoxes(panel.container)[0]!;
  box.fire("click");
  const popover = app.popovers.at(-1)!;
  const button = goButton(popover);
  assert.ok(button, "the popup opened with a card on the page");

  const secondCard = mountAnswered(app, doc, "design", secondId);
  firstCard.cleanup();
  app.fireRecordChanged();
  await panel.resolve(panelView([{ ...entry, cardIds: [secondId] }]));
  assert.equal(trailBoxes(panel.container)[0], box, "a new question ID does not rebuild the box");
  assert.equal(popover.active, true, "the open popup survives the refresh");
  assert.equal(popover.disposed, 0);

  button.fire("click");
  assert.equal(popover.disposed, 1);
  assert.equal(firstCard.root.scrollCalls.length, 0);
  assert.deepEqual(secondCard.root.scrollCalls, [{ block: "center", behavior: "instant" }]);
  assert.equal(doc.activeElement, secondCard.root);

  secondCard.cleanup();
  panel.cleanup?.();
});

test("if the card is gone by the time Go to question is clicked, the popup just closes", async () => {
  const app = activateApp();
  const doc = new FakeDocument();
  const id = freshId("gone-click");
  const card = mountAnswered(app, doc, "design", id);
  const panel = openPanel(app, doc);
  await panel.resolve(panelView([
    { title: "Current", state: "current", popup: textPopup("scene"), cardIds: [id] },
  ]));
  trailBoxes(panel.container)[0]!.fire("click");
  const popover = app.popovers.at(-1)!;
  const button = goButton(popover)!;
  assert.ok(button);
  card.cleanup();
  button.fire("click");
  assert.equal(popover.disposed, 1);
  assert.equal(popover.active, false);
  assert.equal(card.root.scrollCalls.length, 0, "nothing to jump to");
  assert.equal(card.root.focusOptions, null);

  panel.cleanup?.();
});

