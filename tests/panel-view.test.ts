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
  const ctx = {
    signal: new AbortController().signal,
    call: (operation: string, input?: unknown) => {
      if (operation === OPERATIONS.getUpdateNotice) return Promise.resolve(false);
      if (operation === OPERATIONS.getSettings) return Promise.resolve({ ...SETTINGS });
      if (operation === OPERATIONS.getPanel) {
        return new Promise<unknown>((resolve, reject) => panelCalls.push({ input, resolve, reject }));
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
    ui: {},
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
  // The old log button stays for now.
  assert.ok(app.actions.some((a) => a.name === "Show rederive log"));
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
  app.panelCalls[0]!.resolve({ repoName: null, problem: null, constraints: [], attempts: [] });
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
  });
  await settle();
  const text = collectText(container);
  assert.match(text, /Current problem/);
  assert.match(text, /Constraints so far/);
  assert.ok(text.includes("<b>Title</b>"), "title is literal text, not HTML");
  assert.ok(text.includes("<img src=x> Problem text"));
  assert.ok(text.includes("<i>Constraint</i> one"));
  assert.ok(text.includes("Constraint two"));
  assert.equal(container.findAll("b").length, 0);
  assert.equal(container.findAll("img").length, 0);
  assert.equal(container.findAll("i").length, 0);
});

test("the panel says no problem running, no constraints yet and no attempts yet when there are none", async () => {
  const app = activateFrontend();
  const { container } = app.mount("c1");
  app.panelCalls[0]!.resolve({ repoName: "tiny", problem: null, constraints: [], attempts: [] });
  await settle();
  const text = collectText(container);
  assert.match(text, /No problem running/);
  assert.match(text, /No constraints yet\./);
  assert.match(text, /Your attempts/);
  assert.match(text, /No attempts yet\./);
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
  });
  await settle();
  const buttons = container.findAll("button");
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
  });
  await settle();
  const first = container.findAll("button")[0]!;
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
  });
  await settle();
  const buttons = container.findAll("button");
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
  });
  await settle();
  const badge = container.findAll("span").find((s) => s.className === "rederive-panel-badge")!;
  assert.equal(badge.style.color, "var(--color-amber-500, #f59e0b)");
});

test("the panel refetches on this chat's record and turn changes and on resync", async () => {
  const app = activateFrontend();
  app.mount("c1");
  assert.equal(app.panelCalls.length, 1);
  app.panelCalls[0]!.resolve({ repoName: "tiny", problem: null, constraints: [], attempts: [] });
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
  app.panelCalls[0]!.resolve({ repoName: null, problem: null, constraints: [], attempts: [] });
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
  });
  await settle();
  assert.match(collectText(container), /Newer title/);
  app.panelCalls[0]!.resolve({
    repoName: "tiny",
    problem: { title: "Older title", text: "Older text" },
    constraints: [],
    attempts: [],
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
  });
  await settle();
  assert.doesNotMatch(collectText(container), /Late title/);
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
});
