// Ticket #7: the Rederive panel in the browser, through the frontend's activation and the
// host calls a side panel makes, on the stand-in DOM.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { PluginFrontendContext, PluginSidePanelContext } from "learnharness-plugin-api";
import { activate } from "../src/main.ts";
import { OPERATIONS, PANEL_REFRESH_TOPIC } from "../src/names.ts";
import { FakeDocument, type FakeElement } from "./fake-dom.ts";

const NO_REPO = "No repo is open in this chat. Use “Rederive this repo” first.";
const SETTINGS = { defaultMode: "auto", defaultRepo: "" };

/** Let every promise that is ready run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

interface PendingPanelCall {
  input: unknown;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/** Activate the frontend, capturing its side panel, actions and host listeners. */
function activateFrontend() {
  let panelDef: {
    id: string;
    title: string;
    mount(container: HTMLElement, context: PluginSidePanelContext): void | (() => void);
  } | null = null;
  const opened: unknown[] = [];
  const actions: { id: string; name: string; disabled?: unknown; run: (context: any) => unknown }[] = [];
  const placements: { actionId: string; location: string; sessions?: string[] }[] = [];
  const appListeners: ((event: any) => void)[] = [];
  const notificationListeners: ((event: any) => void)[] = [];
  const resyncListeners: (() => void)[] = [];
  const panelCalls: PendingPanelCall[] = [];
  const logCalls: PendingPanelCall[] = [];
  const buttons: { element: FakeElement; label: string; variant?: string; disposed: number }[] = [];
  const dialogs: { props: any; disposed: number }[] = [];
  const ctx = {
    signal: new AbortController().signal,
    call: (operation: string, input?: unknown) => {
      if (operation === OPERATIONS.getUpdateNotice) return Promise.resolve(false);
      if (operation === OPERATIONS.getSettings) return Promise.resolve({ ...SETTINGS });
      if (operation === OPERATIONS.getPanel) {
        return new Promise<unknown>((resolve, reject) => panelCalls.push({ input, resolve, reject }));
      }
      if (operation === OPERATIONS.getLog) {
        return new Promise<unknown>((resolve, reject) => logCalls.push({ input, resolve, reject }));
      }
      return Promise.reject(new Error(`not faked: ${operation}`));
    },
    registerSidePanel: (def: typeof panelDef) => {
      panelDef = def;
      return {
        open: (target?: unknown) => {
          opened.push(target);
          return { dispose: () => undefined };
        },
        dispose: () => undefined,
      };
    },
    registerAction: (action: (typeof actions)[number]) => {
      actions.push(action);
      return () => undefined;
    },
    placeAction: (placement: (typeof placements)[number]) => {
      placements.push(placement);
      return () => undefined;
    },
    registerSettings: () => () => undefined,
    registerSubmissionInterceptor: () => () => undefined,
    registerToolRenderer: () => () => undefined,
    registerQuestionRenderer: () => () => undefined,
    onAppEvent: (listener: (event: any) => void) => {
      appListeners.push(listener);
      return () => {
        const at = appListeners.indexOf(listener);
        if (at !== -1) appListeners.splice(at, 1);
      };
    },
    onNotification: (listener: (event: any) => void) => {
      notificationListeners.push(listener);
      return () => {
        const at = notificationListeners.indexOf(listener);
        if (at !== -1) notificationListeners.splice(at, 1);
      };
    },
    onResync: (listener: () => void) => {
      resyncListeners.push(listener);
      return () => {
        const at = resyncListeners.indexOf(listener);
        if (at !== -1) resyncListeners.splice(at, 1);
      };
    },
    ui: {
      mountButton: (slot: FakeElement, props: { label: string; variant?: string; onClick: () => unknown }) => {
        const element = slot.ownerDocument.createElement("button");
        element.textContent = props.label;
        element.addEventListener("click", () => props.onClick());
        slot.append(element);
        const entry = { element, label: props.label, variant: props.variant, disposed: 0 };
        buttons.push(entry);
        return {
          update: (next: { label?: string }) => {
            if (typeof next.label === "string") {
              entry.label = next.label;
              element.textContent = next.label;
            }
          },
          dispose: () => {
            if (entry.disposed) return;
            entry.disposed++;
            element.remove();
          },
        };
      },
      openDialog: (props: any) => {
        const entry = { props, disposed: 0 };
        dialogs.push(entry);
        return { update: () => undefined, dispose: () => void entry.disposed++ };
      },
    },
  };
  activate(ctx as unknown as PluginFrontendContext);
  const panel = () => {
    assert.ok(panelDef, "a side panel registered");
    return panelDef!;
  };
  const mount = (chatId = "c1", kind = "teaching") => {
    const doc = new FakeDocument();
    const container = doc.createElement("div");
    const controller = new AbortController();
    const context = {
      surface: "session",
      sessionId: chatId,
      kind,
      surfaceTarget: {},
      signal: controller.signal,
      view: {},
    };
    const cleanup = panel().mount(container as unknown as HTMLElement, context as unknown as PluginSidePanelContext);
    return { container, controller, cleanup };
  };
  const fireAppEvent = (event: object) => {
    for (const listener of [...appListeners]) listener(event);
  };
  const fireNotification = (event: object) => {
    for (const listener of [...notificationListeners]) listener(event);
  };
  const fireResync = () => {
    for (const listener of [...resyncListeners]) listener();
  };
  return {
    panel,
    opened,
    actions,
    placements,
    panelCalls,
    logCalls,
    buttons,
    dialogs,
    mount,
    fireAppEvent,
    fireNotification,
    fireResync,
    appListeners,
    notificationListeners,
    resyncListeners,
  };
}

function collectText(node: FakeElement): string {
  return node.textContent + node.children.map(collectText).join("\n");
}

test("the Rederive panel action sits in every teaching chat's top bar and opens the registered panel", () => {
  const app = activateFrontend();
  const panel = app.panel();
  assert.equal(panel.title, "Rederive panel");
  const action = app.actions.find((a) => a.name === "Rederive panel");
  assert.ok(action, "a Rederive panel action");
  assert.equal((action.disabled as (context: object) => boolean)({ kind: "teaching" }), false);
  assert.equal((action.disabled as (context: object) => boolean)({ kind: "practice" }), true);
  assert.ok(app.placements.some((p) => p.actionId === action.id && p.location === "top-bar" && p.sessions?.[0] === "teaching"));
  const target = {};
  action.run({ placement: "top-bar", surface: "session", sessionId: "c1", kind: "teaching", surfaceTarget: target, view: {} });
  assert.deepEqual(app.opened, [target]);
  action.run({ placement: "top-bar", surface: "session", sessionId: "c1", kind: "practice", surfaceTarget: target, view: {} });
  assert.equal(app.opened.length, 1);
});

test("with no repo open the panel says to use Rederive this repo first", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  assert.equal(app.panelCalls.length, 1);
  assert.deepEqual(app.panelCalls[0]!.input, { chatId: "c1" });
  app.panelCalls[0]!.resolve({ repoName: null, problem: null, constraints: [], attempts: [], trail: [] });
  await settle();
  assert.ok(collectText(container).includes(NO_REPO));
});

test("the panel shows the problem title, text and constraints as plain text", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  app.panelCalls[0]!.resolve({
    repoName: "tiny",
    problem: { title: "<b>Title</b>", text: "<img src=x> Problem text" },
    constraints: ["<i>Constraint</i> one", "Constraint two"],
    attempts: [],
    trail: [
      { title: "<b>Root</b>", state: "root" },
      { title: "<b>Explained</b>", state: "explained" },
      { title: "<i>Derived</i>", state: "finished" },
      { title: "<img src=x> Skipped", state: "skipped" },
    ],
  });
  await settle();
  const text = collectText(container);
  assert.match(text, /Current problem/);
  assert.match(text, /Constraints so far/);
  assert.ok(text.includes("<b>Title</b>"), "title is literal text, not HTML");
  assert.ok(text.includes("<img src=x> Problem text"));
  assert.ok(text.includes("<i>Constraint</i> one"));
  assert.ok(text.includes("Constraint two"));
  assert.ok(text.includes("<b>Root</b>"), "root title is literal text");
  assert.ok(text.includes("<b>Explained</b>"), "trail title is literal text");
  assert.ok(text.includes("<i>Derived</i>"));
  assert.ok(text.includes("<img src=x> Skipped"), "skipped title is literal text");
  assert.equal(container.findAll("b").length, 0);
  assert.equal(container.findAll("img").length, 0);
  assert.equal(container.findAll("i").length, 0);
});

test("the panel says no problem running, no constraints yet, no attempts yet and an empty Trail when there are none", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  app.panelCalls[0]!.resolve({ repoName: "tiny", problem: null, constraints: [], attempts: [], trail: [] });
  await settle();
  const text = collectText(container);
  assert.match(text, /No problem running/);
  assert.match(text, /No constraints yet\./);
  assert.match(text, /Your attempts/);
  assert.match(text, /No attempts yet\./);
  assert.match(text, /Trail/);
  assert.match(text, /Nothing on the trail yet\./);
  assert.doesNotMatch(text, /Finished|Skipped/);
  const muted = container.findAll("p").find((p) => p.textContent === "Nothing on the trail yet.");
  assert.ok(muted, "the empty Trail line is muted");
  assert.equal(muted.className, "rederive-panel-muted");
  assert.equal(container.findAll("div").filter((d) => d.className === "rederive-panel-trail-entry").length, 0);
});

test("attempts show the shared verdict wording and color, confidence, and pick letter and text", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  app.panelCalls[0]!.resolve({
    repoName: "tiny",
    problem: { title: "Title", text: "Text" },
    constraints: ["Visible constraint"],
    attempts: [
      { id: "a2", text: "a table per word", letter: "B", grade: { badge: "Holds up so far · 70% sure", tone: "good", detail: null } },
      { id: "a1", text: "keep a list of pages", letter: null, grade: { badge: "Breaks · 90% sure", tone: "bad", detail: "Breaks on: Visible constraint" } },
    ],
    trail: [],
  });
  await settle();
  const text = collectText(container);
  assert.ok(text.indexOf("a table per word") < text.indexOf("keep a list of pages"), "newest attempt renders first");
  assert.match(text, /B\. a table per word/);
  assert.match(text, /Holds up so far · 70% sure/);
  assert.match(text, /Breaks · 90% sure/);
  assert.match(text, /Breaks on: Visible constraint/);
  const badges = container.findAll("span").filter((s) => s.className === "rederive-panel-badge");
  assert.equal(badges.length, 2);
  assert.equal(badges[0]!.style.color, "var(--color-green-500, #22c55e)");
  assert.equal(badges[1]!.style.color, "var(--color-red-500, #ef4444)");
});

test("HTML-looking attempt text is shown as plain text with its line breaks", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  const answerText = "line one\n<img src=x> <b>bold</b>";
  app.panelCalls[0]!.resolve({
    repoName: "tiny",
    problem: null,
    constraints: [],
    attempts: [{ id: "a1", text: answerText, letter: null, grade: { badge: "Not graded", tone: "none", detail: null } }],
    trail: [],
  });
  await settle();
  const text = collectText(container);
  assert.ok(text.includes(answerText), "answer text is literal and keeps its line break");
  assert.equal(container.findAll("img").length, 0);
  assert.equal(container.findAll("b").length, 0);
});

test("each attempt is a real button that toggles aria-expanded", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  app.panelCalls[0]!.resolve({
    repoName: "tiny",
    problem: null,
    constraints: [],
    attempts: [{ id: "a1", text: "long answer", letter: null, grade: { badge: "Not graded", tone: "none", detail: null } }],
    trail: [],
  });
  await settle();
  const buttons = container.findAll("button").filter((b) => b.className === "rederive-panel-attempt");
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0]!.getAttribute("aria-expanded"), "false");
  buttons[0]!.fire("click");
  assert.equal(buttons[0]!.getAttribute("aria-expanded"), "true");
  buttons[0]!.fire("click");
  assert.equal(buttons[0]!.getAttribute("aria-expanded"), "false");
});

test("an expanded attempt stays expanded and keeps focus when a refresh adds a newer attempt above it", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  const attempt = (id: string, text: string) => ({
    id,
    text,
    letter: null,
    grade: { badge: "Not graded", tone: "none" as const, detail: null },
  });
  app.panelCalls[0]!.resolve({
    repoName: "tiny",
    problem: { title: "T", text: "P" },
    constraints: [],
    attempts: [attempt("a1", "older answer")],
    trail: [],
  });
  await settle();
  const first = container.findAll("button").find((b) => b.className === "rederive-panel-attempt")!;
  first.focus();
  first.fire("click");
  assert.equal(first.getAttribute("aria-expanded"), "true");
  assert.equal(container.ownerDocument.activeElement, first);
  container.scrollTop = 120;

  app.fireAppEvent({ type: "record-changed", chatId: "c1" });
  assert.equal(app.panelCalls.length, 2);
  app.panelCalls[1]!.resolve({
    repoName: "tiny",
    problem: { title: "T", text: "P" },
    constraints: [],
    attempts: [attempt("a2", "newer answer"), attempt("a1", "older answer")],
    trail: [],
  });
  await settle();
  const buttons = container.findAll("button").filter((b) => b.className === "rederive-panel-attempt");
  assert.equal(buttons.length, 2);
  assert.equal(buttons[0]!.getAttribute("aria-expanded"), "false");
  assert.equal(buttons[1]!.getAttribute("aria-expanded"), "true");
  assert.equal(container.ownerDocument.activeElement, buttons[1]);
  assert.deepEqual(buttons[1]!.focusOptions, { preventScroll: true });
  assert.equal(container.scrollTop, 120);
});

test("a redraw does not move focus to an attempt when none had it", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  const view = {
    repoName: "tiny",
    problem: { title: "T", text: "P" },
    constraints: [],
    attempts: [{ id: "a1", text: "answer", letter: null, grade: { badge: "Not graded", tone: "none" as const, detail: null } }],
    trail: [],
  };
  app.panelCalls[0]!.resolve(view);
  await settle();
  assert.equal(container.ownerDocument.activeElement, null);

  const outside = container.ownerDocument.createElement("button");
  outside.focus();
  app.fireAppEvent({ type: "record-changed", chatId: "c1" });
  app.panelCalls[1]!.resolve({
    ...view,
    attempts: [
      { id: "a2", text: "newer answer", letter: null, grade: { badge: "Not graded", tone: "none", detail: null } },
      ...view.attempts,
    ],
  });
  await settle();
  assert.equal(container.ownerDocument.activeElement, outside);
});

test("Partly holds keeps its shared badge color", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  app.panelCalls[0]!.resolve({
    repoName: "tiny",
    problem: null,
    constraints: [],
    attempts: [{ id: "a1", text: "a queue", letter: null, grade: { badge: "Partly holds · 50% sure", tone: "mid", detail: null } }],
    trail: [],
  });
  await settle();
  const badge = container.findAll("span").find((s) => s.className === "rederive-panel-badge")!;
  assert.equal(badge.style.color, "var(--color-amber-500, #f59e0b)");
});

test("the panel refetches on this chat's record and turn changes and on resync", async () => {
  const app = activateFrontend();
  app.mount("c1");
  assert.equal(app.panelCalls.length, 1);
  app.panelCalls[0]!.resolve({ repoName: "tiny", problem: null, constraints: [], attempts: [], trail: [] });
  await settle();

  app.fireAppEvent({ type: "record-changed", chatId: "c1" });
  assert.equal(app.panelCalls.length, 2);
  app.fireAppEvent({ type: "turn-started", chatId: "c1" });
  assert.equal(app.panelCalls.length, 3);
  app.fireAppEvent({ type: "turn-settled", chatId: "c1" });
  assert.equal(app.panelCalls.length, 4);
  // Another chat's event is ignored.
  app.fireAppEvent({ type: "record-changed", chatId: "other" });
  app.fireAppEvent({ type: "turn-settled", chatId: "other" });
  assert.equal(app.panelCalls.length, 4);
  app.fireResync();
  assert.equal(app.panelCalls.length, 5);
});

test("a repo-change notification for this chat refetches the panel", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  app.panelCalls[0]!.resolve({ repoName: null, problem: null, constraints: [], attempts: [], trail: [] });
  await settle();
  assert.match(collectText(container), /No repo is open/);

  app.fireNotification({ pluginId: "rederive-lh", topic: PANEL_REFRESH_TOPIC, data: { chatId: "c1" } });
  assert.equal(app.panelCalls.length, 2);
  // Another chat, another topic, or a malformed payload is ignored.
  app.fireNotification({ pluginId: "rederive-lh", topic: PANEL_REFRESH_TOPIC, data: { chatId: "other" } });
  app.fireNotification({ pluginId: "rederive-lh", topic: "other-topic", data: { chatId: "c1" } });
  app.fireNotification({ pluginId: "rederive-lh", topic: PANEL_REFRESH_TOPIC, data: null });
  assert.equal(app.panelCalls.length, 2);

  app.panelCalls[1]!.resolve({
    repoName: "tiny",
    problem: { title: "New repo title", text: "New repo text" },
    constraints: [],
    attempts: [],
    trail: [],
  });
  await settle();
  assert.match(collectText(container), /New repo title/);
});

test("a late older reply never replaces a newer one", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  app.fireAppEvent({ type: "record-changed", chatId: "c1" });
  assert.equal(app.panelCalls.length, 2);
  app.panelCalls[1]!.resolve({
    repoName: "tiny",
    problem: { title: "Newer title", text: "Newer text" },
    constraints: [],
    attempts: [],
    trail: [],
  });
  await settle();
  assert.match(collectText(container), /Newer title/);
  app.panelCalls[0]!.resolve({
    repoName: "tiny",
    problem: { title: "Older title", text: "Older text" },
    constraints: [],
    attempts: [],
    trail: [],
  });
  await settle();
  const text = collectText(container);
  assert.match(text, /Newer title/);
  assert.doesNotMatch(text, /Older title/);
});

test("a failed refresh keeps the last content; a failed first load shows the error", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  app.panelCalls[0]!.reject(new Error("first load failed"));
  await settle();
  assert.match(collectText(container), /first load failed/);

  // Recovering on a later refresh replaces the error with the panel content.
  app.fireAppEvent({ type: "record-changed", chatId: "c1" });
  app.panelCalls[1]!.resolve({
    repoName: "tiny",
    problem: { title: "Kept title", text: "Kept text" },
    constraints: ["Kept constraint"],
    attempts: [],
    trail: [],
  });
  await settle();
  assert.match(collectText(container), /Kept title/);
  app.fireAppEvent({ type: "record-changed", chatId: "c1" });
  app.panelCalls[2]!.reject(new Error("refresh failed"));
  await settle();
  const text = collectText(container);
  assert.match(text, /Kept title/);
  assert.match(text, /Kept constraint/);
  assert.doesNotMatch(text, /refresh failed/);
});

test("unmounting cleans up listeners and ignores late replies", async () => {
  const app = activateFrontend();
  const { container, cleanup } = app.mount("c1");
  assert.equal(app.panelCalls.length, 1);
  cleanup?.();
  assert.equal(app.appListeners.length, 0);
  assert.equal(app.notificationListeners.length, 0);
  app.fireAppEvent({ type: "record-changed", chatId: "c1" });
  app.fireNotification({ pluginId: "rederive-lh", topic: PANEL_REFRESH_TOPIC, data: { chatId: "c1" } });
  app.fireResync();
  assert.equal(app.panelCalls.length, 1, "no refetch after unmount");
  app.panelCalls[0]!.resolve({
    repoName: "tiny",
    problem: { title: "Late title", text: "Late text" },
    constraints: [],
    attempts: [],
    trail: [],
  });
  await settle();
  assert.doesNotMatch(collectText(container), /Late title/);
});

test("the Trail renders in order, joins boxes with arrows and gives every state in words", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  const trail = [
    { title: "Root problem", state: "root" },
    { title: "First done", state: "finished" },
    { title: "Second done", state: "explained" },
    { title: "First skipped", state: "skipped" },
    { title: "Now", state: "current" },
  ];
  app.panelCalls[0]!.resolve({
    repoName: "tiny",
    problem: null,
    constraints: [],
    attempts: [],
    trail,
  });
  await settle();
  const text = collectText(container);
  assert.match(text, /Trail/);
  assert.ok(text.indexOf("Root problem") < text.indexOf("First done"));
  assert.ok(text.indexOf("First done") < text.indexOf("Second done"));
  assert.ok(text.indexOf("Second done") < text.indexOf("First skipped"));
  assert.ok(text.indexOf("First skipped") < text.indexOf("Now"));

  const boxes = container.findAll("div").filter((d) => d.className === "rederive-panel-trail-entry");
  assert.equal(boxes.length, 5);
  assert.deepEqual(boxes.map((b) => b.getAttribute("data-state")), trail.map((entry) => entry.state));
  for (const box of boxes) {
    const title = box.findAll("span").find((s) => s.className === "rederive-panel-trail-title");
    const state = box.findAll("span").find((s) => s.className === "rederive-panel-trail-state");
    assert.ok(title && state, "each box has a title and its state in words");
  }
  const states = container.findAll("span").filter((s) => s.className === "rederive-panel-trail-state");
  assert.deepEqual(states.map((s) => s.textContent), ["root", "finished", "explained", "skipped", "current"]);
  const arrows = container.findAll("span").filter((s) => s.className === "rederive-panel-trail-arrow");
  assert.equal(arrows.length, 4);
  assert.ok(arrows.every((a) => a.textContent === "↓" && a.getAttribute("aria-hidden") === "true"));
  assert.equal(container.findAll("button").filter((b) => b.className.includes("trail")).length, 0, "boxes do not open anything yet");
});

const footerOf = (container: FakeElement): FakeElement =>
  container.findAll("div").find((d) => d.className === "rederive-panel-footer")!;

test("Open full log is hidden while loading, with no repo open, and when the first load failed", async () => {
  const loadingApp = activateFrontend();
  const loading = loadingApp.mount("c1");
  assert.equal(loadingApp.buttons.length, 1);
  assert.equal(footerOf(loading.container).style.display, "none");
  loadingApp.panelCalls[0]!.resolve({ repoName: null, problem: null, constraints: [], attempts: [], trail: [] });
  await settle();
  assert.equal(footerOf(loading.container).style.display, "none");

  const failedApp = activateFrontend();
  const failed = failedApp.mount("c1");
  failedApp.panelCalls[0]!.reject(new Error("first load failed"));
  await settle();
  assert.match(collectText(failed.container), /first load failed/);
  assert.equal(failedApp.buttons.length, 1);
  assert.equal(footerOf(failed.container).style.display, "none");
});

test("a visible Open full log is hidden when a refetch has no repo open", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  app.panelCalls[0]!.resolve({
    repoName: "tiny",
    problem: null,
    constraints: [],
    attempts: [],
    trail: [],
  });
  await settle();
  assert.equal(footerOf(container).style.display, "");
  app.fireAppEvent({ type: "record-changed", chatId: "c1" });
  app.panelCalls[1]!.resolve({ repoName: null, problem: null, constraints: [], attempts: [], trail: [] });
  await settle();
  assert.equal(footerOf(container).style.display, "none");
  assert.match(collectText(container), /No repo is open/);
});

test("Open full log keeps focus and is not remounted when the panel redraws; cleanup disposes it", async () => {
  const app = activateFrontend();
  const { container, cleanup } = app.mount("c1");
  const view = {
    repoName: "tiny",
    problem: { title: "T", text: "P" },
    constraints: [],
    attempts: [],
    trail: [],
  };
  app.panelCalls[0]!.resolve(view);
  await settle();
  assert.deepEqual(app.buttons.map((b) => b.label), ["Open full log"]);
  assert.equal(app.buttons[0]!.variant, "outline");
  const logButton = app.buttons[0]!.element;
  assert.equal(container.findAll("button").filter((b) => b.textContent === "Open full log").length, 1);
  logButton.focus();
  assert.equal(container.ownerDocument.activeElement, logButton);

  app.fireAppEvent({ type: "record-changed", chatId: "c1" });
  app.panelCalls[1]!.resolve({ ...view, problem: { title: "New title", text: "New text" } });
  await settle();
  assert.equal(app.buttons.length, 1, "the button is not remounted on redraw");
  assert.equal(app.buttons[0]!.element, logButton);
  assert.ok(container.contains(logButton), "the same button stays attached after redraw");
  assert.equal(app.buttons[0]!.disposed, 0, "no leaked button on redraw");
  assert.equal(container.ownerDocument.activeElement, logButton);
  assert.match(collectText(container), /New title/);

  cleanup?.();
  assert.equal(app.buttons[0]!.disposed, 1);
});

test("Open full log opens the log dialog for this chat with path, Copy path and older logs", async () => {
  const app = activateFrontend();
  app.mount("c1");
  app.panelCalls[0]!.resolve({
    repoName: "tiny",
    problem: null,
    constraints: [],
    attempts: [],
    trail: [],
  });
  await settle();
  app.buttons.find((b) => b.label === "Open full log")!.element.fire("click");
  assert.equal(app.dialogs.length, 1);
  assert.equal(app.dialogs[0]!.props.title, "Rederive log");

  const dialogContainer = new FakeDocument().createElement("div");
  const cleanup = app.dialogs[0]!.props.content(dialogContainer as unknown as HTMLElement, new AbortController().signal);
  assert.equal(app.logCalls.length, 1);
  assert.deepEqual(app.logCalls[0]!.input, { chatId: "c1" });
  app.logCalls[0]!.resolve({
    repoName: "tiny",
    path: "C:\\tiny\\log.md",
    text: "## D1. Done\n",
    archived: ["log.before-1.md", "log.before-2.md"],
  });
  await settle();
  const text = collectText(dialogContainer);
  assert.ok(text.includes("tiny: C:\\tiny\\log.md"));
  assert.ok(text.includes("## D1. Done"));
  assert.ok(text.includes("log.before-1.md, log.before-2.md"));
  assert.ok(text.includes("Copy path"));
  assert.ok(text.includes("Close"));
  if (typeof cleanup === "function") cleanup();

  const errorApp = activateFrontend();
  errorApp.mount("c1");
  errorApp.panelCalls[0]!.resolve({
    repoName: "tiny",
    problem: null,
    constraints: [],
    attempts: [],
    trail: [],
  });
  await settle();
  errorApp.buttons.find((b) => b.label === "Open full log")!.element.fire("click");
  const errorContainer = new FakeDocument().createElement("div");
  errorApp.dialogs[0]!.props.content(errorContainer as unknown as HTMLElement, new AbortController().signal);
  errorApp.logCalls[0]!.reject(new Error("log unavailable"));
  await settle();
  assert.match(collectText(errorContainer), /log unavailable/);
});

test("panel styles use host theme tokens, one column and wrapping", () => {
  const css = readFileSync(join(dirname(dirname(fileURLToPath(import.meta.url))), "src", "styles.css"), "utf8");
  const block = css.slice(css.indexOf(".rederive-panel"));
  assert.ok(css.includes(".rederive-panel"), "panel styles exist");
  assert.match(block, /flex-direction:\s*column/);
  assert.match(block, /overflow-wrap:\s*anywhere/);
  assert.match(block, /padding:\s*1rem/);
  assert.match(block, /box-sizing:\s*border-box/);
  assert.match(block, /list-style:\s*disc/);
  assert.match(block, /var\(--foreground/);
  assert.match(block, /var\(--muted-foreground/);
  assert.match(block, /\.rederive-panel-badge\s*\{[^}]*color:\s*var\(--muted-foreground, #888\)/);
  assert.match(block, /\.rederive-panel-attempt\s*\{/);
  assert.match(block, /aria-expanded="false"/);
  assert.match(block, /-webkit-line-clamp:\s*2/);
  assert.match(block, /white-space:\s*pre-wrap/);
  assert.match(block, /min-height:\s*100%/);
  assert.match(block, /\.rederive-panel-footer\s*\{[^}]*position:\s*sticky/);
  assert.match(block, /\.rederive-panel-footer\s*\{[^}]*bottom:\s*0/);
  assert.match(block, /\.rederive-panel-footer\s*\{[^}]*margin-top:\s*auto/);
  assert.match(block, /\.rederive-panel-footer\s*\{[^}]*background:\s*var\(--background/);
  assert.match(block, /\.rederive-panel-trail\s*\{[^}]*display:\s*flex/);
  assert.match(block, /\.rederive-panel-trail\s*\{[^}]*flex-direction:\s*column/);
  assert.match(block, /\.rederive-panel-trail-entry\s*\{[^}]*min-width:\s*0/);
  assert.match(block, /\.rederive-panel-trail-entry\s*\{[^}]*box-sizing:\s*border-box/);
  assert.match(block, /\.rederive-panel-trail-entry\s*\{[^}]*border:\s*1px solid var\(--border/);
  assert.match(block, /\.rederive-panel-trail-entry\[data-state="current"\][^}]*background:\s*var\(--muted/);
  assert.match(block, /\.rederive-panel-trail-entry\[data-state="current"\][^}]*border-color:\s*var\(--primary/);
  assert.match(block, /\.rederive-panel-trail-entry\[data-state="skipped"\][^}]*opacity/);
  assert.match(block, /\.rederive-panel-trail-title\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(block, /\.rederive-panel-trail-state\s*\{[^}]*color:\s*var\(--muted-foreground/);
});
