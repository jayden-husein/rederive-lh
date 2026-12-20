// Builds the real package once, then checks the runtime layout and the backend's
// registrations through a fake host context.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { before, test } from "node:test";
import { removeDir, tempDir } from "./helpers.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(root, "dist");

before(() => {
  execFileSync(process.execPath, [join(root, "scripts", "build.ts")], { cwd: root, stdio: "pipe" });
});

test("dist has the runtime layout LearnHarness expects", () => {
  for (const file of ["manifest.json", "backend.cjs", "main.js", "styles.css", "LICENSE", "THIRD_PARTY.md"]) {
    assert.ok(existsSync(join(dist, file)), `missing dist/${file}`);
  }
  assert.equal(existsSync(join(dist, "data")), false);
});

test("manifest matches the plugin id and package version", () => {
  const manifest = JSON.parse(readFileSync(join(dist, "manifest.json"), "utf8"));
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.equal(manifest.apiVersion, 1);
  assert.equal(manifest.id, "rederive-lh");
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.minAppVersion, "0.9.0");
  assert.equal(manifest.icon, "book-open");
  assert.equal(manifest.main, "main.js");
  assert.equal(manifest.backend, "backend.cjs");
  assert.equal(manifest.styles, "styles.css");
});

test("frontend bundle is an ES module exporting activate", () => {
  const source = readFileSync(join(dist, "main.js"), "utf8");
  assert.match(source, /export\s*\{[^}]*\bactivate\b/);
});

test("backend registers the worker, tools, instructions and frontend operations", async () => {
  const backend = createRequire(import.meta.url)(join(dist, "backend.cjs"));
  assert.equal(typeof backend.activate, "function");

  const registrations: { agents: string[]; create: (c: object) => any[] }[] = [];
  const workers: { id: string; tools?: unknown; validateResult?: unknown }[] = [];
  const instructions: { agents: string[]; text: string; active: boolean }[] = [];
  const handlers = new Map<string, (input: unknown) => unknown>();
  const questionTypes: { id: string; teach?: { toolName: string }; probe?: unknown; gradeAnswer?: unknown }[] = [];
  const controller = new AbortController();
  const data = tempDir("build-backend");
  const cleanups: (() => void)[] = [];
  // Activation must not reach GitHub for an update check.
  const realFetch = globalThis.fetch;
  const fetched: string[] = [];
  globalThis.fetch = (async (url: string) => {
    fetched.push(url);
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  // Activation must not register a timer either, even one with no cleanup.
  const realSetInterval = globalThis.setInterval;
  const intervals: unknown[] = [];
  globalThis.setInterval = ((...args: unknown[]) => {
    intervals.push(args);
    return { unref() {} };
  }) as unknown as typeof setInterval;
  try {
    await backend.activate({
      manifest: { id: "rederive-lh", version: "0.2.0" },
      directory: join(data, "dist"),
      events: { emit: () => {}, on: () => () => {} },
      cleanup: (fn: () => void) => cleanups.push(fn),
      signal: controller.signal,
      dataDirectory: data,
      registerTools: (r: any) => registrations.push(r),
      registerQuestionType: (q: any) => (questionTypes.push(q), () => {}),
      registerInstructions: (r: { agents: string[]; text: string }) => {
        const entry = { ...r, active: true };
        instructions.push(entry);
        return () => (entry.active = false);
      },
      handle: (name: string, fn: (input: unknown) => unknown) => (handlers.set(name, fn), () => {}),
      workers: { register: (d: any) => (workers.push(d), () => {}), list: () => [] },
      inference: { catalog: async () => ({ slots: { cheap: null } }) },
      createBackgroundTool: (_c: object, d: { name: string }) => ({ ...d, execute: async () => ({}) }),
    });
  } finally {
    globalThis.setInterval = realSetInterval;
  }

  const active = () => instructions.filter((i) => i.active);
  assert.deepEqual(active().map((i) => i.agents), [["prober"], ["teacher"]]);
  assert.match(active()[0]!.text, /Pick the mode from the learner's words/);
  assert.deepEqual([...handlers.keys()].sort(), [
    "cancel-start",
    "claim-panel-open",
    "clear-start",
    "dismiss-update-notice",
    "get-log",
    "get-panel",
    "get-settings",
    "get-update-notice",
    "pending-start",
    "save-settings",
    "start-rederive",
  ]);

  await new Promise((r) => setTimeout(r, 10));
  globalThis.fetch = realFetch;
  assert.deepEqual(fetched, [], "activation makes no network call");
  assert.equal(cleanups.length, 0, "no daily timer is registered");
  assert.deepEqual(intervals, [], "activation registers no interval timer");
  assert.deepEqual(await handlers.get("get-log")!({ chatId: "c" }), { repoName: null, path: null, text: "", archived: [] });
  assert.deepEqual(await handlers.get("get-panel")!({ chatId: "c" }), { repoName: null, problem: null, constraints: [], attempts: [] });
  assert.equal(await handlers.get("pending-start")!({ chatId: "c" }), null);
  await assert.rejects(Promise.resolve(handlers.get("clear-start")!({ chatId: "c" })), /stamp is required/);

  // Saving settings swaps the instructions for ones that follow the new default mode.
  assert.deepEqual(await handlers.get("get-settings")!(undefined), { defaultMode: "auto", defaultRepo: "" });
  await handlers.get("save-settings")!({ defaultMode: "never", defaultRepo: "" });
  assert.equal(active().length, 2);
  assert.match(active()[0]!.text, /set this plugin to manual/);
  await assert.rejects(Promise.resolve(handlers.get("save-settings")!({ defaultMode: "sometimes" })), /defaultMode must be one of/);

  // The action handler validates before touching anything.
  const start = handlers.get("start-rederive")!;
  await assert.rejects(Promise.resolve(start({ chatId: "c", source: "  " })), /Enter a folder path or git URL/);
  await assert.rejects(Promise.resolve(start({ source: "C:\\x" })), /chat id is required/);
  await assert.rejects(Promise.resolve(start({ chatId: "c", source: join(data, "missing") })), /Folder not found/);
  // Closing the dialog while the repo opens: nothing is recorded, the mode stays, no restart note waits.
  const opening = Promise.resolve(start({ chatId: "c", source: data }));
  assert.equal(await handlers.get("cancel-start")!({ chatId: "c" }), null);
  await assert.rejects(opening, /cancelled/i);
  assert.equal(await handlers.get("pending-start")!({ chatId: "c" }), null);
  assert.equal(((await handlers.get("get-log")!({ chatId: "c" })) as { repoName: string | null }).repoName, null);
  removeDir(data);

  assert.deepEqual(workers.map((w) => w.id), ["build-map"]);
  assert.equal(typeof workers[0]!.tools, "function");
  assert.equal(typeof workers[0]!.validateResult, "function");

  // The graded design card: teacher only, graded in the backend.
  assert.deepEqual(questionTypes.map((q) => [q.id, q.teach?.toolName, q.probe]), [
    ["rederive-design", "rederive_ask_design", undefined],
    ["rederive-pick", "rederive_ask_pick", undefined],
  ]);
  for (const q of questionTypes) assert.equal(typeof q.gradeAnswer, "function");

  assert.equal(registrations.length, 1);
  const registration = registrations[0]!;
  assert.deepEqual(registration.agents, ["prober", "teacher"]);
  // A chat with no repo gets only the routing tools; tools.test.ts covers the full set.
  const names = registration.create({ chatId: "chat-1", agent: "teacher" }).map((t) => t.name);
  assert.deepEqual(names, ["rederive_open_repo", "rederive_set_mode", "rederive_status", "rederive_set_authorship", "rederive_build_map"]);
  controller.abort();
  for (const fn of cleanups) fn();
});

/** Just enough DOM for the settings page and the Updates panel to mount in Node. */
function fakeElement(): any {
  const doc = { createElement: () => fakeElement() };
  return {
    ownerDocument: doc,
    style: {},
    children: [] as unknown[],
    append(...nodes: unknown[]) {
      this.children.push(...nodes);
    },
    replaceChildren() {
      this.children = [];
    },
    setAttribute() {},
  };
}

test("frontend registers the tool cards, settings page and the top-bar actions", async () => {
  const frontend = await import(pathToFileURL(join(dist, "main.js")).href);
  const renderers: string[] = [];
  const actions: { id: string; shortcut?: { defaultBinding?: string } }[] = [];
  const placements: { actionId: string; location: string; sessions?: string[] }[] = [];
  const sidePanels: { id: string; title: string }[] = [];
  let settingsMount: ((container: unknown, signal: AbortSignal) => unknown) | null = null;
  let settingsRows: { key: string }[] = [];
  const buttons: string[] = [];
  const interceptors: { id: string }[] = [];
  const questionRenderers: { id: string; supportedContractVersions: number[]; mountAnswered?: unknown }[] = [];
  frontend.activate({
    signal: new AbortController().signal,
    registerToolRenderer: (r: { toolName: string }) => (renderers.push(r.toolName), () => {}),
    registerQuestionRenderer: (r: any) => (questionRenderers.push(r), () => {}),
    registerAction: (a: any) => (actions.push(a), () => {}),
    placeAction: (p: any) => (placements.push(p), () => {}),
    registerSidePanel: (p: { id: string; title: string }) => (
      sidePanels.push(p), { open: () => ({ dispose: () => {} }), dispose: () => {} }
    ),
    registerSettings: (mount: any) => ((settingsMount = mount), () => {}),
    registerSubmissionInterceptor: (i: { id: string }) => (interceptors.push(i), () => {}),
    call: async (name: string) =>
      name === "get-update-notice" ? false : { defaultMode: "auto", defaultRepo: "" },
    onResync: () => () => {},
    onNotification: () => () => {},
    ui: {
      mountSettingsRows: (_c: unknown, props: { rows: { key: string }[] }) => (
        (settingsRows = props.rows), { update: (p: { rows: { key: string }[] }) => (settingsRows = p.rows), dispose: () => {} }
      ),
      mountButton: (_c: unknown, props: { label: string }) => (buttons.push(props.label), { update: () => {}, dispose: () => {} }),
      openDialog: () => ({ update: () => {}, dispose: () => {} }),
    },
  });
  assert.equal(typeof settingsMount, "function");
  settingsMount!(fakeElement(), new AbortController().signal);
  assert.deepEqual(settingsRows.map((r) => r.key), ["defaultMode", "defaultRepo"]);
  assert.deepEqual(buttons, []);
  assert.deepEqual(interceptors.map((i) => i.id), ["rederive-restart-note"]);
  assert.deepEqual(questionRenderers.map((r) => [r.id, r.supportedContractVersions]), [["rederive-design", [1, 2]], ["rederive-pick", [1, 2]]]);
  for (const r of questionRenderers) assert.equal(typeof r.mountAnswered, "function");
  assert.deepEqual(renderers.sort(), [
    "rederive_build_map",
    "rederive_log_problem",
    "rederive_next_problem",
    "rederive_set_authorship",
    "rederive_set_mode",
    "rederive_skip_problem",
    "rederive_status",
  ]);
  assert.deepEqual(actions.map((a) => [a.id, a.shortcut?.defaultBinding]), [
    ["rederive-repo", "mod+shift+r"],
    ["rederive-log", undefined],
    ["rederive-panel", undefined],
  ]);
  assert.deepEqual(placements.map((p) => [p.actionId, p.location, p.sessions]), [
    ["rederive-repo", "top-bar", ["teaching"]],
    ["rederive-log", "top-bar", ["teaching"]],
    ["rederive-panel", "top-bar", ["teaching"]],
  ]);
  assert.deepEqual(sidePanels.map((p) => [p.id, p.title]), [["rederive-panel", "Rederive panel"]]);
});

test("after the button, the next teaching message gets the restart note, cleared once accepted", async () => {
  const frontend = await import(pathToFileURL(join(dist, "main.js")).href);
  let interceptor: any;
  const calls: [string, any][] = [];
  let pending: object | null = { repoName: "dali-challenge", stamp: "s1" };
  let failLookup = false;
  frontend.activate({
    signal: new AbortController().signal,
    registerToolRenderer: () => () => {},
    registerQuestionRenderer: () => () => {},
    registerAction: () => () => {},
    placeAction: () => () => {},
    registerSidePanel: () => ({ open: () => ({ dispose: () => {} }), dispose: () => {} }),
    registerSettings: () => () => {},
    onNotification: () => () => {},
    registerSubmissionInterceptor: (i: any) => ((interceptor = i), () => {}),
    call: async (name: string, input: any) => {
      calls.push([name, input]);
      if (name === "pending-start") {
        if (failLookup) throw new Error("backend down");
        return pending;
      }
      return name === "get-settings" ? { defaultMode: "auto", defaultRepo: "" } : null;
    },
    onResync: () => () => {},
  });
  const accepted: (() => unknown)[] = [];
  const context = (sessionKind = "teaching") => ({
    sessionId: "chat-1",
    sessionKind,
    channels: ["content"],
    signal: new AbortController().signal,
    onAccepted: (cb: () => unknown) => accepted.push(cb),
  });
  const message = { type: "text", content: { text: "start", images: [] } };

  const out = await interceptor.intercept(message, context());
  assert.equal(out.content.text, "(Rederive this repo: start fresh with dali-challenge.)\n\nstart");
  assert.equal(calls.some(([n]) => n === "clear-start"), false, "not cleared before acceptance");
  await accepted[0]!();
  assert.deepEqual(calls.at(-1), ["clear-start", { chatId: "chat-1", stamp: "s1" }]);

  // Practice chats, an answer with no thinking box, no pending start, or a failed lookup: unchanged.
  assert.equal(await interceptor.intercept(message, context("practice")), undefined);
  assert.equal(await interceptor.intercept({ type: "answer" }, { ...context(), channels: ["answer"] }), undefined);
  pending = null;
  assert.equal(await interceptor.intercept(message, context()), undefined);
  failLookup = true;
  assert.equal(await interceptor.intercept(message, context()), undefined);
});

test("frontend bundle contains no Node-only modules", () => {
  const source = readFileSync(join(dist, "main.js"), "utf8");
  assert.doesNotMatch(source, /node:|require\(/);
});
