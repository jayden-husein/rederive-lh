// Ticket #7: the Rederive panel in the browser, through the frontend's activation and the
// host calls a side panel makes, on the stand-in DOM.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { PluginFrontendContext, PluginSettingsRow, PluginSidePanelContext } from "learnharness-plugin-api";
import { activate } from "../src/main.ts";
import { OPERATIONS, PANEL_REFRESH_TOPIC } from "../src/names.ts";
import { FakeDocument, type FakeElement } from "./fake-dom.ts";

const NO_REPO = "No repo is open in this chat.";
const SETTINGS = { defaultMode: "auto", defaultRepo: "" };

const textPopup = (text: string) => ({ kind: "text" as const, text });
const detailsPopup = (problem: string, technique: string, definition: string, inThisCode: string, files: string[]) => ({
  kind: "details" as const,
  problem,
  technique,
  definition,
  inThisCode,
  files,
});

/** Let every promise that is ready run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

interface PendingPanelCall {
  input: unknown;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface OpenedPopover {
  anchor: FakeElement;
  props: any;
  options: unknown;
  active: boolean;
  disposed: number;
}

/** Activate the frontend, capturing its side panel, actions and host listeners. */
function activateFrontend(options: { settings?: Partial<typeof SETTINGS> } = {}) {
  let panelDef: {
    id: string;
    title: string;
    mount(container: HTMLElement, context: PluginSidePanelContext): void | (() => void);
  } | null = null;
  const opened: unknown[] = [];
  const actions: { id: string; name: string; disabled?: unknown; shortcut?: { defaultBinding?: string }; run: (context: any) => unknown }[] = [];
  const placements: { actionId: string; location: string; sessions?: string[] }[] = [];
  const appListeners: ((event: any) => void)[] = [];
  const notificationListeners: ((event: any) => void)[] = [];
  const resyncListeners: (() => void)[] = [];
  const panelCalls: PendingPanelCall[] = [];
  const logCalls: PendingPanelCall[] = [];
  const startCalls: PendingPanelCall[] = [];
  const settingsRows: { rows: PluginSettingsRow[] }[] = [];
  const buttons: { element: FakeElement; label: string; variant?: string; size?: string; disposed: number }[] = [];
  const dialogs: { props: any; disposed: number }[] = [];
  const popovers: OpenedPopover[] = [];
  const activePopovers = new Map<FakeElement, OpenedPopover>();
  const ctx = {
    signal: new AbortController().signal,
    call: (operation: string, input?: unknown) => {
      if (operation === OPERATIONS.getUpdateNotice) return Promise.resolve(false);
      if (operation === OPERATIONS.getSettings) return Promise.resolve({ ...SETTINGS, ...options.settings });
      if (operation === OPERATIONS.getPanel) {
        return new Promise<unknown>((resolve, reject) => panelCalls.push({ input, resolve, reject }));
      }
      if (operation === OPERATIONS.getLog) {
        return new Promise<unknown>((resolve, reject) => logCalls.push({ input, resolve, reject }));
      }
      if (operation === OPERATIONS.startRederive) {
        return new Promise<unknown>((resolve, reject) => startCalls.push({ input, resolve, reject }));
      }
      if (operation === OPERATIONS.cancelStart) return Promise.resolve(null);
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
      mountButton: (slot: FakeElement, props: { label: string; variant?: string; size?: string; onClick: () => unknown }) => {
        const element = slot.ownerDocument.createElement("button");
        element.textContent = props.label;
        element.addEventListener("click", () => props.onClick());
        slot.append(element);
        const entry = { element, label: props.label, variant: props.variant, size: props.size, disposed: 0 };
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
      mountSettingsRows: (_slot: FakeElement, props: { rows: PluginSettingsRow[] }) => {
        const entry = { rows: props.rows };
        settingsRows.push(entry);
        return {
          update: (next: { rows: PluginSettingsRow[] }) => {
            entry.rows = next.rows;
          },
          dispose: () => undefined,
        };
      },
      openDialog: (props: any) => {
        const entry = { props, disposed: 0 };
        dialogs.push(entry);
        return { update: () => undefined, dispose: () => void entry.disposed++ };
      },
      openPopover: (anchor: FakeElement, props: any, options: unknown) => {
        const existing = activePopovers.get(anchor);
        if (existing) {
          activePopovers.delete(anchor);
          existing.active = false;
          if (typeof existing.props.onClose === "function") existing.props.onClose();
          return { update: () => undefined, dispose: () => undefined };
        }
        const entry: OpenedPopover = { anchor, props, options, active: true, disposed: 0 };
        popovers.push(entry);
        activePopovers.set(anchor, entry);
        return {
          update: (next: any) => {
            if (entry.active) entry.props = { ...entry.props, ...next };
          },
          dispose: () => {
            if (entry.disposed) return;
            entry.disposed++;
            entry.active = false;
            if (activePopovers.get(anchor) === entry) activePopovers.delete(anchor);
          },
        };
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
  /** Simulate the host closing an open popup: Escape, outside click or repeated call on its anchor. */
  const hostClosePopover = (entry: OpenedPopover) => {
    if (!entry.active) return;
    entry.active = false;
    if (activePopovers.get(entry.anchor) === entry) activePopovers.delete(entry.anchor);
    if (typeof entry.props.onClose === "function") entry.props.onClose();
  };
  /** Simulate the host expiring a popup silently because its anchor was hidden; onClose is not called. */
  const hostExpirePopover = (entry: OpenedPopover) => {
    if (!entry.active) return;
    entry.active = false;
    if (activePopovers.get(entry.anchor) === entry) activePopovers.delete(entry.anchor);
  };
  return {
    panel,
    opened,
    actions,
    placements,
    panelCalls,
    logCalls,
    startCalls,
    settingsRows,
    buttons,
    dialogs,
    popovers,
    mount,
    fireAppEvent,
    fireNotification,
    fireResync,
    hostClosePopover,
    hostExpirePopover,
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

const noRepoOf = (container: FakeElement): FakeElement =>
  container.findAll("div").find((d) => d.className === "rederive-panel-norepo")!;

test("with no repo open the panel shows a short line and the main Rederive this repo button", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  assert.equal(app.panelCalls.length, 1);
  assert.deepEqual(app.panelCalls[0]!.input, { chatId: "c1" });
  app.panelCalls[0]!.resolve({ repoName: null, problem: null, constraints: [], attempts: [], trail: [] });
  await settle();
  const text = collectText(container);
  assert.ok(text.includes(NO_REPO));
  assert.doesNotMatch(text, /top bar/);
  assert.equal(footerOf(container).style.display, "none");
  const noRepo = noRepoOf(container);
  assert.equal(noRepo.style.display, "");
  const main = noRepo.findAll("button").find((b) => b.textContent === "Rederive this repo");
  assert.ok(main, "a main Rederive this repo button in the panel");
  const entry = app.buttons.find((b) => b.element === main)!;
  assert.equal(entry.variant, undefined);
  main.fire("click");
  assert.equal(app.dialogs.length, 1);
  assert.equal(app.dialogs[0]!.props.title, "Rederive this repo");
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
      { title: "<b>Root</b>", state: "root", popup: textPopup("root text"), cardIds: [] },
      { title: "<b>Explained</b>", state: "explained", popup: detailsPopup("problem text", "tech", "def", "code", ["a.c"]), cardIds: [] },
      { title: "<i>Derived</i>", state: "finished", popup: detailsPopup("problem text", "tech", "def", "code", ["a.c"]), cardIds: [] },
      { title: "<img src=x> Skipped", state: "skipped", popup: textPopup("skipped scene"), cardIds: [] },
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
  assert.equal(container.findAll("button").filter((b) => b.className === "rederive-panel-trail-entry").length, 0);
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

test("an Asked for help attempt is neutral and shows no answer text", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  app.panelCalls[0]!.resolve({
    repoName: "tiny",
    problem: null,
    constraints: [],
    attempts: [{ id: "help-1", text: "", letter: null, grade: { badge: "Asked for help", tone: "none", detail: null } }],
    trail: [],
  });
  await settle();
  const badge = container.findAll("span").find((s) => s.className === "rederive-panel-badge")!;
  assert.equal(badge.textContent, "Asked for help");
  assert.equal(badge.style.color, undefined, "neutral colour");
  assert.equal(container.findAll("span").filter((s) => s.className === "rederive-panel-answer").length, 0);
  assert.match(collectText(container), /Asked for help/);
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
    { title: "Root problem", state: "root", popup: textPopup("The root problem text"), cardIds: [] },
    { title: "First done", state: "finished", popup: detailsPopup("P", "T", "D", "C", ["a.c"]), cardIds: [] },
    { title: "Second done", state: "explained", popup: detailsPopup("P", "T", "D", "C", ["a.c"]), cardIds: [] },
    { title: "First skipped", state: "skipped", popup: textPopup("Skipped scene"), cardIds: [] },
    { title: "Now", state: "current", popup: textPopup("Current scene"), cardIds: [] },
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

  const list = container.findAll("ol").find((o) => o.className === "rederive-panel-trail");
  assert.ok(list, "the Trail is an ordered list");
  assert.equal(list.children.length, trail.length);
  assert.ok(list.children.every((item) => item.tagName === "li" && item.className === "rederive-panel-trail-item"));
  const boxes = container.findAll("button").filter((d) => d.className === "rederive-panel-trail-entry");
  assert.equal(boxes.length, 5);
  assert.ok(boxes.every((box) => box.type === "button"), "every box is a real button");
  assert.deepEqual(boxes.map((b) => b.getAttribute("data-state")), trail.map((entry) => entry.state));
  for (const box of boxes) {
    const title = box.findAll("span").find((s) => s.className === "rederive-panel-trail-title");
    const state = box.findAll("span").find((s) => s.className === "rederive-panel-trail-state");
    assert.ok(title && state, "each box has a title and its state in words");
  }
  const states = container.findAll("span").filter((s) => s.className === "rederive-panel-trail-state");
  assert.deepEqual(states.map((s) => s.textContent), ["root problem", "finished", "explained", "skipped", "current"]);
  for (let i = 0; i < trail.length; i++) {
    const name = boxes[i]!.getAttribute("aria-label") ?? "";
    assert.ok(name.includes(trail[i]!.title), "the accessible name includes the title");
    assert.ok(name.includes(states[i]!.textContent), "the accessible name includes the state in words");
  }
  const arrows = container.findAll("span").filter((s) => s.className === "rederive-panel-trail-arrow");
  assert.equal(arrows.length, 4);
  assert.ok(arrows.every((a) => a.textContent === "↓" && a.getAttribute("aria-hidden") === "true"));
});

const trailButtonsOf = (container: FakeElement): FakeElement[] =>
  container.findAll("button").filter((b) => b.className === "rederive-panel-trail-entry");

test("clicking a Trail box opens the host popover with no close button and each state's plain text", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  const trail = [
    { title: "Root", state: "root", popup: textPopup("<b>Root problem</b>"), cardIds: [] },
    {
      title: "Finished",
      state: "finished",
      popup: detailsPopup(
        "<b>Finished problem</b>",
        "<i>middleware chain</i>",
        "one line definition",
        "<img src=x> this repo does it",
        ["<b>src/a.ts</b>", "src/very/long/path/without/spaces/that/must/wrap.ts"],
      ),
      cardIds: [],
    },
    {
      title: "Explained",
      state: "explained",
      popup: detailsPopup("Explained problem", "queue", "waits in line", "uses a queue", ["q.c"]),
      cardIds: [],
    },
    { title: "Skipped", state: "skipped", popup: textPopup("<i>Skipped scene</i>"), cardIds: [] },
    { title: "Current", state: "current", popup: textPopup("<b>Current scene</b>"), cardIds: [] },
  ];
  app.panelCalls[0]!.resolve({ repoName: "tiny", problem: null, constraints: [], attempts: [], trail });
  await settle();
  const boxes = trailButtonsOf(container);
  assert.equal(boxes.length, trail.length);

  for (let i = 0; i < trail.length; i++) {
    boxes[i]!.fire("click");
    const popover = app.popovers.at(-1)!;
    assert.equal(popover.anchor, boxes[i], "the popover is anchored to the clicked box");
    assert.equal(popover.props.title, trail[i]!.title);
    assert.equal(typeof popover.props.content, "function");
    const popupContainer = new FakeDocument().createElement("div");
    const cleanup = popover.props.content(popupContainer, new AbortController().signal);
    assert.equal(popupContainer.findAll("button").length, 0, "the popup has no close button");
    const text = collectText(popupContainer);
    const popup = trail[i]!.popup;
    if (popup.kind === "text") {
      assert.equal(text.trim(), popup.text, "a root, skipped or current popup shows only its text");
    } else {
      for (const value of [popup.problem, popup.technique, popup.definition, popup.inThisCode, ...popup.files]) {
        assert.ok(text.includes(value), `the popup shows ${value}`);
      }
      assert.deepEqual(popupContainer.findAll("li").map((li) => li.textContent), popup.files);
    }
    assert.equal(popupContainer.findAll("b").length, 0);
    assert.equal(popupContainer.findAll("i").length, 0);
    assert.equal(popupContainer.findAll("img").length, 0);
    if (typeof cleanup === "function") cleanup();
  }
  assert.equal(app.popovers.length, trail.length);
  assert.ok(app.popovers.slice(0, -1).every((p) => !p.active && p.disposed === 1), "opening another box replaces the previous popup");
  assert.equal(app.popovers.at(-1)!.active, true);
});

const ONE_ROOT_VIEW = {
  repoName: "tiny",
  problem: null,
  constraints: [],
  attempts: [],
  trail: [{ title: "Root", state: "root", popup: textPopup("root text"), cardIds: [] }],
};

test("clicking the same Trail box closes it, and clicking a box never scrolls or focuses the panel itself", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  app.panelCalls[0]!.resolve(ONE_ROOT_VIEW);
  await settle();
  const box = trailButtonsOf(container)[0]!;
  container.scrollTop = 120;
  box.fire("click");
  assert.equal(app.popovers.length, 1);
  assert.equal(app.popovers[0]!.active, true);
  assert.equal(container.scrollTop, 120, "opening a popup does not scroll the panel or chat");
  assert.equal(box.focusOptions, null, "the plugin does not move focus itself");

  box.fire("click");
  assert.equal(app.popovers.length, 1, "clicking the same box does not open a second popover");
  assert.equal(app.popovers[0]!.active, false);
  assert.equal(container.scrollTop, 120);
});

test("after the host closes the popup (Escape or outside click), the same box opens it again", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  app.panelCalls[0]!.resolve(ONE_ROOT_VIEW);
  await settle();
  const box = trailButtonsOf(container)[0]!;
  box.fire("click");
  assert.equal(app.popovers.length, 1);
  const first = app.popovers[0]!;
  app.hostClosePopover(first);
  assert.equal(first.active, false);

  box.fire("click");
  assert.equal(app.popovers.length, 2, "the same box opens a fresh popover after onClose");
  const second = app.popovers[1]!;
  assert.equal(second.anchor, box);
  assert.equal(second.active, true);
});

test("after the host expires a popup silently, the first click on the same box opens a new popup", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  app.panelCalls[0]!.resolve(ONE_ROOT_VIEW);
  await settle();
  const box = trailButtonsOf(container)[0]!;
  box.fire("click");
  assert.equal(app.popovers.length, 1);
  const first = app.popovers[0]!;
  app.hostExpirePopover(first);
  assert.equal(first.active, false);

  box.fire("click");
  assert.equal(app.popovers.length, 2, "the first click after a silent close opens a popup");
  const second = app.popovers[1]!;
  assert.equal(second.anchor, box);
  assert.equal(second.active, true);
});

test("an open popup is disposed on unmount and when the repo goes away", async () => {
  const unmountApp = activateFrontend();
  const mounted = unmountApp.mount("c1");
  unmountApp.panelCalls[0]!.resolve(ONE_ROOT_VIEW);
  await settle();
  trailButtonsOf(mounted.container)[0]!.fire("click");
  assert.equal(unmountApp.popovers.length, 1);
  const unmountPopover = unmountApp.popovers[0]!;
  mounted.cleanup?.();
  assert.equal(unmountPopover.disposed, 1);
  assert.equal(unmountPopover.active, false);

  const repoApp = activateFrontend();
  const { container } = repoApp.mount("c1");
  repoApp.panelCalls[0]!.resolve(ONE_ROOT_VIEW);
  await settle();
  trailButtonsOf(container)[0]!.fire("click");
  assert.equal(repoApp.popovers.length, 1);
  const repoPopover = repoApp.popovers[0]!;
  repoApp.fireAppEvent({ type: "record-changed", chatId: "c1" });
  repoApp.panelCalls[1]!.resolve({ repoName: null, problem: null, constraints: [], attempts: [], trail: [] });
  await settle();
  assert.equal(repoPopover.disposed, 1);
  assert.equal(repoPopover.active, false);
});

test("an open popup survives a panel refresh when its entry hasn't changed; a changed entry replaces its box", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  const root = { title: "Root", state: "root", popup: textPopup("root text"), cardIds: [] };
  const current = { title: "Current", state: "current", popup: textPopup("scene text"), cardIds: [] };
  app.panelCalls[0]!.resolve({ repoName: "tiny", problem: null, constraints: [], attempts: [], trail: [root, current] });
  await settle();
  const before = trailButtonsOf(container);
  const openBox = before[1]!;
  openBox.fire("click");
  assert.equal(app.popovers.length, 1);
  const popover = app.popovers[0]!;

  app.fireAppEvent({ type: "record-changed", chatId: "c1" });
  app.panelCalls[1]!.resolve({
    repoName: "tiny",
    problem: { title: "Current", text: "scene text" },
    constraints: ["constraint one"],
    attempts: [],
    trail: [{ ...root }, { ...current }],
  });
  await settle();
  const after = trailButtonsOf(container);
  assert.equal(after.length, 2);
  assert.equal(after[0], before[0], "the unchanged root box stays attached");
  assert.equal(after[1], openBox, "the unchanged box stays attached across refresh");
  assert.ok(container.contains(openBox));
  assert.equal(popover.disposed, 0, "the open popover is not disposed by a refresh");
  assert.equal(popover.active, true);

  app.fireAppEvent({ type: "record-changed", chatId: "c1" });
  app.panelCalls[2]!.resolve({
    repoName: "tiny",
    problem: null,
    constraints: [],
    attempts: [],
    trail: [
      { ...root },
      { title: "Current", state: "finished", popup: detailsPopup("Current problem", "tech", "def", "code", ["a.c"]), cardIds: [] },
    ],
  });
  await settle();
  const changed = trailButtonsOf(container);
  assert.equal(changed.length, 2);
  assert.equal(changed[0], before[0], "the unchanged root box still stays attached");
  assert.notEqual(changed[1], openBox, "a changed entry gets a new box");
  assert.equal(popover.disposed, 1, "the old popover closes when its box is replaced");
  assert.ok(!container.contains(openBox));
});

const footerOf = (container: FakeElement): FakeElement =>
  container.findAll("div").find((d) => d.className === "rederive-panel-footer")!;

test("with a repo open the footer shows a quieter Rederive this repo beside Open full log, and the main button is hidden", async () => {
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
  const footer = footerOf(container);
  assert.equal(footer.style.display, "");
  assert.equal(noRepoOf(container).style.display, "none");
  const footerButtons = app.buttons.filter((b) => footer.contains(b.element));
  assert.deepEqual(footerButtons.map((b) => b.label), ["Rederive this repo", "Open full log"]);
  assert.equal(footerButtons[0]!.variant, "ghost");
  assert.equal(footerButtons[0]!.size, "sm");
  assert.equal(footerButtons[1]!.variant, "outline");
  footerButtons[0]!.element.fire("click");
  assert.equal(app.dialogs.length, 1);
  assert.equal(app.dialogs[0]!.props.title, "Rederive this repo");
});

test("the footer and no-repo block are hidden while loading and when the first load failed", async () => {
  const loadingApp = activateFrontend();
  const loading = loadingApp.mount("c1");
  assert.equal(footerOf(loading.container).style.display, "none");
  assert.equal(noRepoOf(loading.container).style.display, "none");
  loadingApp.panelCalls[0]!.resolve({ repoName: null, problem: null, constraints: [], attempts: [], trail: [] });
  await settle();
  assert.equal(footerOf(loading.container).style.display, "none");
  assert.equal(noRepoOf(loading.container).style.display, "");
  assert.equal(loadingApp.buttons.length, 3);

  const failedApp = activateFrontend();
  const failed = failedApp.mount("c1");
  failedApp.panelCalls[0]!.reject(new Error("first load failed"));
  await settle();
  assert.match(collectText(failed.container), /first load failed/);
  assert.equal(footerOf(failed.container).style.display, "none");
  assert.equal(noRepoOf(failed.container).style.display, "none");
  assert.equal(failedApp.buttons.length, 3);
});

test("a visible Open full log is hidden when a refetch has no repo open", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  app.panelCalls[0]!.resolve({
    repoName: "tiny",
    problem: { title: "Old title", text: "Old problem text" },
    constraints: [],
    attempts: [],
    trail: [],
  });
  await settle();
  assert.equal(footerOf(container).style.display, "");
  assert.match(collectText(container), /Old title/);
  app.fireAppEvent({ type: "record-changed", chatId: "c1" });
  app.panelCalls[1]!.resolve({ repoName: null, problem: null, constraints: [], attempts: [], trail: [] });
  await settle();
  assert.equal(footerOf(container).style.display, "none");
  assert.equal(noRepoOf(container).style.display, "");
  const text = collectText(container);
  assert.match(text, /No repo is open/);
  assert.doesNotMatch(text, /Old title|Old problem text/);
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
  const footerButtons = app.buttons.filter((b) => footerOf(container).contains(b.element));
  assert.deepEqual(footerButtons.map((b) => b.label), ["Rederive this repo", "Open full log"]);
  const logEntry = footerButtons.find((b) => b.label === "Open full log")!;
  assert.equal(logEntry.variant, "outline");
  const logButton = logEntry.element;
  assert.equal(container.findAll("button").filter((b) => b.textContent === "Open full log").length, 1);
  logButton.focus();
  assert.equal(container.ownerDocument.activeElement, logButton);

  app.fireAppEvent({ type: "record-changed", chatId: "c1" });
  app.panelCalls[1]!.resolve({ ...view, problem: { title: "New title", text: "New text" } });
  await settle();
  assert.equal(app.buttons.length, 3, "the buttons are not remounted on redraw");
  assert.equal(logEntry.element, logButton);
  assert.ok(container.contains(logButton), "the same button stays attached after redraw");
  assert.equal(app.buttons.every((b) => b.disposed === 0), true, "no leaked button on redraw");
  assert.equal(container.ownerDocument.activeElement, logButton);
  assert.match(collectText(container), /New title/);

  cleanup?.();
  assert.equal(app.buttons.every((b) => b.disposed === 1), true);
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

test("the Rederive this repo action stays registered for its shortcut with no top-bar placement", () => {
  const app = activateFrontend();
  assert.equal(app.placements.some((p) => p.actionId === "rederive-repo"), false);
  assert.ok(app.placements.some((p) => p.actionId === "rederive-panel" && p.location === "top-bar"));
  const action = app.actions.find((a) => a.id === "rederive-repo");
  assert.ok(action, "the Rederive this repo action");
  assert.equal(action.name, "Rederive this repo");
  assert.equal(action.shortcut?.defaultBinding, "mod+shift+r");
});

test("the repo box starts empty from the panel and the shortcut, even with a default repo set or a folder attached", async () => {
  for (const opener of ["panel", "shortcut"] as const) {
    const app = activateFrontend({ settings: { defaultRepo: "C:\\code\\default" } });
    if (opener === "panel") {
      const { container } = app.mount("c1");
      app.panelCalls[0]!.resolve({ repoName: null, problem: null, constraints: [], attempts: [], trail: [] });
      await settle();
      container.findAll("button").find((b) => b.textContent === "Rederive this repo")!.fire("click");
    } else {
      const action = app.actions.find((a) => a.id === "rederive-repo")!;
      await action.run({
        placement: "keyboard",
        surface: "session",
        sessionId: "c1",
        kind: "teaching",
        surfaceTarget: {},
        view: { composer: { text: "look at `C:\\attached\\folder`" } },
      });
    }
    assert.equal(app.dialogs.length, 1, opener);
    const dialog = app.dialogs[0]!;
    assert.equal(dialog.props.title, "Rederive this repo", opener);
    const dialogContainer = new FakeDocument().createElement("div");
    dialog.props.content(dialogContainer as unknown as HTMLElement, new AbortController().signal);
    const field = app.settingsRows.at(-1)!.rows[0] as { key: string; value: string };
    assert.equal(field.key, "source", opener);
    assert.equal(field.value, "", opener);
  }
});

test("starting from the panel dialog works as before and an open panel updates on the refresh notification", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  app.panelCalls[0]!.resolve({ repoName: null, problem: null, constraints: [], attempts: [], trail: [] });
  await settle();
  container.findAll("button").find((b) => b.textContent === "Rederive this repo")!.fire("click");
  const dialog = app.dialogs[0]!;
  const dialogContainer = new FakeDocument().createElement("div");
  dialog.props.content(dialogContainer as unknown as HTMLElement, new AbortController().signal);
  const field = app.settingsRows.at(-1)!.rows[0] as { value: string; onChange(value: string): void };
  const status = dialogContainer.findAll("p").find((p) => p.getAttribute("role") === "status")!;
  const startButton = () => dialogContainer.findAll("button").find((b) => b.textContent === "Start")!;

  startButton().fire("click");
  await settle();
  assert.equal(status.textContent, "Enter a folder path or git URL.");
  assert.equal(app.startCalls.length, 0);

  field.onChange("C:\\code\\tiny");
  startButton().fire("click");
  await settle();
  assert.equal(app.startCalls.length, 1);
  assert.deepEqual(app.startCalls[0]!.input, { chatId: "c1", source: "C:\\code\\tiny" });
  assert.equal(status.textContent, "Opening the repo…");
  app.startCalls[0]!.resolve({ repoName: "tiny", warning: null });
  await settle();
  assert.match(status.textContent, /Rederive mode is on for "tiny"\. Send any message to start fresh: a note is added in front of it, and the tutor builds a new decision map\./);
  assert.ok(dialogContainer.findAll("button").some((b) => b.textContent === "Close"));

  app.fireNotification({ pluginId: "rederive-lh", topic: PANEL_REFRESH_TOPIC, data: { chatId: "c1" } });
  assert.equal(app.panelCalls.length, 2);
  app.panelCalls[1]!.resolve({ repoName: "tiny", problem: null, constraints: [], attempts: [], trail: [] });
  await settle();
  assert.equal(footerOf(container).style.display, "");
  assert.equal(noRepoOf(container).style.display, "none");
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
  assert.match(block, /\.rederive-panel-trail-item\s*\{[^}]*min-width:\s*0/);
  assert.match(block, /\.rederive-panel-trail-entry\s*\{[^}]*min-width:\s*0/);
  assert.match(block, /\.rederive-panel-trail-entry\s*\{[^}]*border:\s*1px solid var\(--border/);
  assert.match(block, /\.rederive-panel-trail-entry\[data-state="current"\][^}]*background:\s*var\(--muted/);
  assert.match(block, /\.rederive-panel-trail-entry\[data-state="current"\][^}]*border-color:\s*var\(--primary/);
  assert.match(block, /\.rederive-panel-trail-entry\[data-state="skipped"\][^}]*border-color:\s*color-mix/);
  assert.doesNotMatch(block, /\.rederive-panel-trail-entry\[data-state="skipped"\]\s*\{[^}]*opacity/);
  assert.match(block, /\.rederive-panel-trail-entry\[data-state="skipped"\]\s+\.rederive-panel-trail-title\s*\{[^}]*color:\s*var\(--muted-foreground, #888\)/);
  assert.doesNotMatch(block, /\.rederive-panel-trail-entry\[data-state="skipped"\]\s+\.rederive-panel-trail-title\s*\{[^}]*opacity/);
  assert.match(block, /\.rederive-panel-trail-title\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(block, /\.rederive-panel-trail-state\s*\{[^}]*color:\s*var\(--muted-foreground/);
  assert.doesNotMatch(block, /\.rederive-panel-trail-entry\s*\{[^}]*color:\s*inherit/);
  assert.doesNotMatch(block, /\.rederive-panel-trail-entry\s*\{[^}]*max-width:\s*100%/);
  assert.match(block, /\.rederive-panel-footer\s*\{[^}]*flex-direction:\s*row/);
  assert.match(block, /\.rederive-panel-footer\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(block, /\.rederive-panel-footer\s*\{[^}]*gap:/);
  assert.match(block, /\.rederive-panel-norepo\s*\{/);
  assert.match(block, /\.rederive-popup\s*\{[^}]*max-width:/);
  assert.match(block, /\.rederive-popup\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(block, /\.rederive-popup\s*\{[^}]*color:\s*var\(--foreground/);
  assert.match(block, /\.rederive-popup\s*\{[^}]*font-family:\s*var\(--font-prose/);
  assert.match(block, /\.rederive-popup\s+ul\s*\{[^}]*list-style:\s*disc/);
  assert.match(block, /\.rederive-popup\s+ul\s*\{[^}]*min-width:\s*0/);
});
