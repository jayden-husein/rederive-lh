// Ticket #10: the Rederive panel opens by itself once per chat. Backend claims through
// the registered operations and live cards through the frontend's activation.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import type {
  PluginBackendContext,
  PluginFrontendContext,
  PluginQuestionAnswerState,
  PluginQuestionEditorHandle,
  PluginQuestionEditorProps,
  PluginQuestionRenderer,
} from "learnharness-plugin-api";
import { activate as activateBackend } from "../src/backend.ts";
import { DESIGN_QUESTION, PICK_QUESTION } from "../src/design-card.ts";
import { activate as activateFrontend } from "../src/main.ts";
import { OPERATIONS } from "../src/names.ts";
import { FakeDocument } from "./fake-dom.ts";
import { removeDir, tempDir } from "./helpers.ts";

const dirs: string[] = [];
after(() => dirs.forEach(removeDir));

interface PluginFolder {
  directory: string;
  dataDirectory: string;
}

function newPluginFolder(): PluginFolder {
  const base = tempDir("panel-open");
  dirs.push(base);
  const plugin = join(base, "rederive-lh");
  const directory = join(plugin, "dist");
  const dataDirectory = join(plugin, "data");
  mkdirSync(directory, { recursive: true });
  mkdirSync(dataDirectory, { recursive: true });
  return { directory, dataDirectory };
}

async function activateBackendFolder(folder: PluginFolder) {
  const handlers = new Map<string, (input: unknown) => unknown>();
  const controller = new AbortController();
  await activateBackend({
    manifest: { id: "rederive-lh", version: "0.3.3" },
    directory: folder.directory,
    dataDirectory: folder.dataDirectory,
    signal: controller.signal,
    cleanup: () => {},
    events: { emit: () => {}, on: () => () => {} },
    learning: { getSession: () => null },
    inference: { catalog: async () => ({ slots: { cheap: null } }) },
    agents: {},
    workers: { register: () => () => {}, list: () => [] },
    createBackgroundTool: (_c: unknown, d: object) => ({ ...d, execute: async () => ({}) }),
    registerInstructions: () => () => {},
    registerTools: () => () => {},
    registerQuestionType: () => () => {},
    handle: (name: string, fn: (input: unknown) => unknown) => (handlers.set(name, fn), () => {}),
  } as unknown as PluginBackendContext);
  const call = (name: string, input?: unknown) => Promise.resolve(handlers.get(name)!(input));
  return {
    claim: async (chatId = "c1") => (await call(OPERATIONS.claimPanelOpen, { chatId })) as boolean,
  };
}

test("the first panel-open claim for each chat is true, the next false, and two at once give one true", async () => {
  const backend = await activateBackendFolder(newPluginFolder());
  assert.equal(await backend.claim("c1"), true);
  assert.equal(await backend.claim("c1"), false);
  assert.equal(await backend.claim("c2"), true);
  assert.equal(await backend.claim("c2"), false);

  const simultaneous = await activateBackendFolder(newPluginFolder());
  const results = await Promise.all([simultaneous.claim("c1"), simultaneous.claim("c1")]);
  assert.equal(results.filter(Boolean).length, 1);
});

test("a claimed chat stays claimed after a backend restart on the same data folder", async () => {
  const folder = newPluginFolder();
  const first = await activateBackendFolder(folder);
  assert.equal(await first.claim("c1"), true);
  const saved = JSON.parse(readFileSync(join(folder.dataDirectory, "sessions.json"), "utf8"));
  assert.equal(saved.chats.c1.panelAutoOpened, true, "the claim is saved before true is returned");

  const restarted = await activateBackendFolder(folder);
  assert.equal(await restarted.claim("c1"), false);
});

test("an existing session file without the field loads unchanged and keeps its mode, repo and parts", async () => {
  const folder = newPluginFolder();
  const original = `${JSON.stringify({
    version: 1,
    chats: {
      c1: {
        mode: "rederive",
        repoId: "r1",
        parts: ["querier", "common/index.c"],
        updatedAt: "2026-11-01T00:00:00.000Z",
      },
    },
    repos: {
      r1: {
        id: "r1",
        name: "tiny",
        kind: "local",
        source: "C:\\tiny",
        path: "C:\\tiny",
        openedAt: "2026-11-01T00:00:00.000Z",
      },
    },
  }, null, 2)}\n`;
  const sessionFile = join(folder.dataDirectory, "sessions.json");
  writeFileSync(sessionFile, original);

  const backend = await activateBackendFolder(folder);
  assert.equal(readFileSync(sessionFile, "utf8"), original, "loading does not rewrite the file");
  assert.equal(await backend.claim("c1"), true);
  const saved = JSON.parse(readFileSync(sessionFile, "utf8"));
  assert.equal(saved.chats.c1.mode, "rederive");
  assert.equal(saved.chats.c1.repoId, "r1");
  assert.deepEqual(saved.chats.c1.parts, ["querier", "common/index.c"]);
  assert.deepEqual(saved.repos, JSON.parse(original).repos);
  assert.equal(saved.chats.c1.panelAutoOpened, true);
});

test("a later false claim does not write the session file again", async () => {
  const folder = newPluginFolder();
  const backend = await activateBackendFolder(folder);
  assert.equal(await backend.claim("c1"), true);
  const sessionFile = join(folder.dataDirectory, "sessions.json");
  const changed = JSON.stringify({ version: 1, chats: {}, repos: {}, marker: "untouched" });
  writeFileSync(sessionFile, changed);
  assert.equal(await backend.claim("c1"), false);
  assert.equal(readFileSync(sessionFile, "utf8"), changed);
});

test("a failed session save rejects and does not use up the claim", async () => {
  const folder = newPluginFolder();
  const backend = await activateBackendFolder(folder);
  const sessionFile = join(folder.dataDirectory, "sessions.json");
  mkdirSync(sessionFile); // A directory at the target path makes the atomic rename fail.
  await assert.rejects(backend.claim("c1"));
  rmSync(sessionFile, { recursive: true, force: true });
  assert.equal(await backend.claim("c1"), true);
});

test("the claim operation validates the chat id", async () => {
  const backend = await activateBackendFolder(newPluginFolder());
  await assert.rejects(backend.claim(""), /chat id is required/i);
});

interface PendingClaim {
  input: unknown;
  resolve: (value: boolean) => void;
  reject: (error: Error) => void;
}

/** Let every promise that is ready run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

const OPTIONS = [
  { letter: "A", text: "one big table" },
  { letter: "B", text: "a table per word" },
];

/** Activate the frontend with fake host registries, capturing the panel and card renderers. */
function activateFrontendApp(options: { throwOnOpen?: boolean } = {}) {
  const renderers = new Map<string, PluginQuestionRenderer>();
  const opened: unknown[] = [];
  const claimCalls: PendingClaim[] = [];
  const widget = { update: () => undefined, dispose: () => undefined };
  const ctx = {
    signal: new AbortController().signal,
    call: (operation: string, input?: unknown) => {
      if (operation === OPERATIONS.getUpdateNotice) return Promise.resolve(false);
      if (operation === OPERATIONS.getSettings) return Promise.resolve({ defaultMode: "auto", defaultRepo: "" });
      if (operation === OPERATIONS.claimPanelOpen) {
        return new Promise<boolean>((resolve, reject) => claimCalls.push({ input, resolve, reject }));
      }
      return Promise.reject(new Error(`not faked: ${operation}`));
    },
    registerQuestionRenderer: (renderer: PluginQuestionRenderer) => {
      renderers.set(renderer.id, renderer);
      return () => undefined;
    },
    registerSidePanel: () => ({
      open: (target?: unknown) => {
        opened.push(target);
        if (options.throwOnOpen) throw new Error("panel could not open");
        return { dispose: () => undefined };
      },
      dispose: () => undefined,
    }),
    registerAction: () => () => undefined,
    placeAction: () => () => undefined,
    registerSettings: () => () => undefined,
    registerSubmissionInterceptor: () => () => undefined,
    registerToolRenderer: () => () => undefined,
    onAppEvent: () => () => undefined,
    onNotification: () => () => undefined,
    onResync: () => () => undefined,
    ui: {
      mountConfidencePicker: () => ({ ...widget, focus: () => undefined }),
      mountMarkdown: () => ({ ...widget }),
      mountBadge: () => ({ ...widget }),
    },
  };
  activateFrontend(ctx as unknown as PluginFrontendContext);
  const renderer = (typeId: string) => {
    const found = renderers.get(typeId);
    assert.ok(found, `renderer registered for ${typeId}`);
    return found!;
  };
  const mountCard = (
    kind: "design" | "pick",
    overrides: { chatId?: string; contractVersion?: number; withOptions?: boolean } = {},
  ) => {
    const typeId = kind === "pick" ? PICK_QUESTION.typeId : DESIGN_QUESTION.typeId;
    const doc = new FakeDocument();
    const container = doc.createElement("div");
    const controller = new AbortController();
    const states: PluginQuestionAnswerState[] = [];
    const withOptions = kind === "pick" || overrides.withOptions === true;
    const payload = withOptions
      ? { problemId: "D1", constraintsGiven: 0, options: OPTIONS }
      : { problemId: "D1", constraintsGiven: 0 };
    const props = {
      chatId: overrides.chatId ?? "c1",
      questionId: "q1",
      contractVersion: overrides.contractVersion ?? 2,
      active: true,
      answer: { status: "empty" },
      input: { question: "Your question", payload },
      variant: "teach",
      signal: controller.signal,
      onChange: (state: PluginQuestionAnswerState) => states.push(state),
    } as unknown as PluginQuestionEditorProps;
    const handle = renderer(typeId).mountAnswerEditor(
      container as unknown as HTMLElement,
      props,
    ) as PluginQuestionEditorHandle;
    const box = container.findAll("textarea")[0];
    const radios = container.findAll("input").filter((input) => input.type === "radio");
    const type = (text: string) => {
      box!.value = text;
      box!.fire("input");
    };
    const pick = (index: number) => {
      radios.forEach((radio, i) => (radio.checked = i === index));
      radios[index]!.fire("change");
    };
    return { container, controller, states, handle, box, radios, type, pick };
  };
  const mountAnswered = (typeId: string) => {
    const container = new FakeDocument().createElement("div");
    const pick = typeId === PICK_QUESTION.typeId;
    renderer(typeId).mountAnswered!(container as unknown as HTMLElement, {
      chatId: "c1",
      questionId: "q-old",
      contractVersion: 2,
      variant: "teach",
      signal: new AbortController().signal,
      input: {
        question: "Old question",
        payload: { problemId: "D1", constraintsGiven: 0, ...(pick ? { options: OPTIONS } : {}) },
      },
      answer: pick ? { choice: "A", confidence: 50 } : { design: "old answer", confidence: 50 },
      grading: { result: { verdict: "holds", failedAt: null, constraint: null, gradedBy: "model" } },
    } as never);
  };
  return { opened, claimCalls, mountCard, mountAnswered };
}

test("a live design card, pick card and legacy design card each claim for their chat and open the panel once", async () => {
  for (const kind of ["design", "pick", "legacy-design"] as const) {
    const app = activateFrontendApp();
    const card = kind === "legacy-design"
      ? app.mountCard("design", { contractVersion: 1, withOptions: true })
      : app.mountCard(kind);
    assert.ok(card.container.children.length > 0, `${kind} mounts at once`);
    assert.equal(app.claimCalls.length, 1, kind);
    assert.deepEqual(app.claimCalls[0]!.input, { chatId: "c1" }, kind);
    assert.equal(app.opened.length, 0, `${kind} waits for the backend's answer`);
    app.claimCalls[0]!.resolve(true);
    await settle();
    assert.deepEqual(app.opened, [undefined], kind);
  }
});

test("a false claim does not open the panel", async () => {
  const app = activateFrontendApp();
  app.mountCard("design", { chatId: "c2" });
  assert.deepEqual(app.claimCalls[0]!.input, { chatId: "c2" });
  app.claimCalls[0]!.resolve(false);
  await settle();
  assert.equal(app.opened.length, 0);
});

test("looking at old answered cards, or having no Rederive cards, never asks or opens the panel", async () => {
  const app = activateFrontendApp();
  await settle();
  assert.equal(app.claimCalls.length, 0);
  assert.equal(app.opened.length, 0);

  app.mountAnswered(DESIGN_QUESTION.typeId);
  app.mountAnswered(PICK_QUESTION.typeId);
  await settle();
  assert.equal(app.claimCalls.length, 0);
  assert.equal(app.opened.length, 0);
});

test("a card disposed or aborted before the backend answers does not open the panel", async () => {
  for (const kind of ["design", "pick", "legacy-design"] as const) {
    const disposed = activateFrontendApp();
    const card = kind === "legacy-design"
      ? disposed.mountCard("design", { contractVersion: 1, withOptions: true })
      : disposed.mountCard(kind);
    card.handle.dispose();
    disposed.claimCalls[0]!.resolve(true);
    await settle();
    assert.equal(disposed.opened.length, 0, `${kind} disposed`);

    const aborted = activateFrontendApp();
    const abortedCard = kind === "legacy-design"
      ? aborted.mountCard("design", { contractVersion: 1, withOptions: true })
      : aborted.mountCard(kind);
    abortedCard.controller.abort();
    aborted.claimCalls[0]!.resolve(true);
    await settle();
    assert.equal(aborted.opened.length, 0, `${kind} aborted`);
  }
});

test("a rejected claim leaves the design card mounting, answering and submitting", async () => {
  const app = activateFrontendApp();
  const card = app.mountCard("design");
  assert.ok(card.box, "the card mounts at once, before the claim settles");
  card.type("a queue of pages");
  assert.deepEqual(card.states.at(-1), { status: "ready", value: { design: "a queue of pages", confidence: 50 } });

  app.claimCalls[0]!.reject(new Error("backend down"));
  await settle();
  assert.equal(app.opened.length, 0);
  card.type("a queue of pages and a lock");
  assert.deepEqual(card.states.at(-1), { status: "ready", value: { design: "a queue of pages and a lock", confidence: 50 } });
});

test("a throwing open leaves the pick card mounting, answering and submitting", async () => {
  const app = activateFrontendApp({ throwOnOpen: true });
  const card = app.mountCard("pick");
  assert.equal(card.radios.length, 2, "the card mounts at once, before the claim settles");
  card.pick(1);
  assert.deepEqual(card.states.at(-1), { status: "ready", value: { choice: "B", confidence: 50 } });

  app.claimCalls[0]!.resolve(true);
  await settle();
  assert.equal(app.opened.length, 1, "the open was attempted");
  card.pick(0);
  assert.deepEqual(card.states.at(-1), { status: "ready", value: { choice: "A", confidence: 50 } });
});
