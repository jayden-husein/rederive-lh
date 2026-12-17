// The settings page's save logic (main.ts), run against the stand-in DOM and a fake backend.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginFrontendContext, PluginSettingsRow } from "learnharness-plugin-api";
import { activate } from "../src/main.ts";
import { OPERATIONS } from "../src/names.ts";
import type { Settings } from "../src/settings.ts";
import { FakeDocument, type FakeElement } from "./fake-dom.ts";

const SAVED: Settings = { defaultMode: "auto", defaultRepo: "" };

/** Let every promise that is ready run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** Activate the frontend and open its settings page. Saves wait until the test answers them. */
async function openSettings() {
  const saves: { sent: Settings; resolve: (s: Settings) => void; reject: (e: Error) => void }[] = [];
  const calls: string[] = [];
  let rows: PluginSettingsRow[] = [];
  let mountSettings: (container: HTMLElement, signal: AbortSignal) => unknown = () => undefined;
  const widget = { update: () => undefined, dispose: () => undefined };
  const ctx = {
    signal: new AbortController().signal,
    call: (operation: string, input: unknown) => {
      calls.push(operation);
      if (operation === OPERATIONS.getSettings) return Promise.resolve({ ...SAVED });
      if (operation === OPERATIONS.saveSettings) {
        return new Promise<Settings>((resolve, reject) => saves.push({ sent: input as Settings, resolve, reject }));
      }
      return Promise.reject(new Error(`not faked: ${operation}`));
    },
    registerSettings: (mount: typeof mountSettings) => {
      mountSettings = mount;
    },
    ui: {
      mountSettingsRows: (_slot: unknown, props: { rows: PluginSettingsRow[] }) => {
        rows = props.rows;
        return { update: (next: { rows: PluginSettingsRow[] }) => void (rows = next.rows), dispose: () => undefined };
      },
      mountButton: () => widget,
    },
  };
  // Every other registration (cards, actions, notifications) is a no-op that returns an unregister.
  const anyCtx = new Proxy(ctx, { get: (target, key) => (key in target ? target[key as keyof typeof ctx] : () => () => undefined) });
  activate(anyCtx as unknown as PluginFrontendContext);
  const container = new FakeDocument().createElement("div");
  mountSettings(container as unknown as HTMLElement, new AbortController().signal);
  await settle();
  const change = (key: keyof Settings, value: unknown) => {
    const row = rows.find((r) => r.key === key) as { onChange(value: unknown): Promise<void> };
    return row.onChange(value);
  };
  const shown = () => Object.fromEntries(rows.map((r) => [r.key, (r as { value: unknown }).value]));
  const shownRow = (key: keyof Settings) => rows.find((r) => r.key === key);
  return { saves, calls, change, shown, shownRow, container };
}

/** Activate the frontend in a chat whose "Rederive this repo" press hasn't reached the tutor yet. */
function restartInterceptor() {
  const cleared: unknown[] = [];
  let intercept: (input: unknown, context: unknown) => Promise<unknown> = async () => undefined;
  const ctx = {
    signal: new AbortController().signal,
    call: (operation: string, input: unknown) => {
      if (operation === OPERATIONS.pendingStart) return Promise.resolve({ repoName: "kilo", stamp: "s1" });
      if (operation === OPERATIONS.clearStart) return Promise.resolve(void cleared.push(input));
      return Promise.reject(new Error(`not faked: ${operation}`));
    },
    registerSubmissionInterceptor: (definition: { intercept: typeof intercept }) => {
      intercept = definition.intercept;
    },
  };
  const anyCtx = new Proxy(ctx, { get: (target, key) => (key in target ? target[key as keyof typeof ctx] : () => () => undefined) });
  activate(anyCtx as unknown as PluginFrontendContext);
  const send = async (input: object, channels: string[]) => {
    const accepted: (() => unknown)[] = [];
    const context = { sessionKind: "teaching", sessionId: "c1", channels, signal: new AbortController().signal, onAccepted: (fn: () => unknown) => accepted.push(fn) };
    return { out: await intercept(input, context), accepted };
  };
  return { send, cleared };
}

/** Activate the frontend and answer the backend's updates-notice question with `show`. */
async function activateWithNotice(show: boolean | "error") {
  const calls: string[] = [];
  const dialogs: { props: any; disposed: number }[] = [];
  const buttons: { label: string; onClick: () => unknown }[] = [];
  const ctx = {
    signal: new AbortController().signal,
    call: (operation: string) => {
      calls.push(operation);
      if (operation === OPERATIONS.getUpdateNotice) {
        return show === "error" ? Promise.reject(new Error("backend down")) : Promise.resolve(show);
      }
      if (operation === OPERATIONS.dismissUpdateNotice) return Promise.resolve(null);
      if (operation === OPERATIONS.getSettings) return Promise.resolve({ ...SAVED });
      return Promise.reject(new Error(`not faked: ${operation}`));
    },
    ui: {
      openDialog: (props: any) => {
        const entry = { props, disposed: 0 };
        dialogs.push(entry);
        return { update: () => undefined, dispose: () => void entry.disposed++ };
      },
      mountButton: (_slot: unknown, props: { label: string; onClick: () => unknown }) => {
        buttons.push(props);
        return { update: () => undefined, dispose: () => undefined };
      },
    },
  };
  const anyCtx = new Proxy(ctx, { get: (target, key) => (key in target ? target[key as keyof typeof ctx] : () => () => undefined) });
  activate(anyCtx as unknown as PluginFrontendContext);
  await settle();
  const open = () => {
    assert.equal(dialogs.length, 1);
    return dialogs[0]!;
  };
  const mount = (dialog = open()): FakeElement => {
    const container = new FakeDocument().createElement("div");
    (dialog.props.content as (c: HTMLElement, s: AbortSignal) => unknown)(container as unknown as HTMLElement, new AbortController().signal);
    return container;
  };
  return { calls, dialogs, buttons, open, mount };
}

function collectText(node: FakeElement): string {
  return node.textContent + node.children.map(collectText).join("\n");
}

const NOTE = "(Rederive this repo: start fresh with kilo.)";
const empty = { text: "", images: [] };

test("the restart note goes in front of the learner's next message and is cleared once accepted", async () => {
  const { send, cleared } = restartInterceptor();
  const { out, accepted } = await send({ type: "text", content: { text: "go", images: [] } }, ["content"]);
  assert.deepEqual(out, { type: "text", content: { text: `${NOTE}\n\ngo`, images: [] } });
  await accepted[0]!();
  assert.deepEqual(cleared, [{ chatId: "c1", stamp: "s1" }]);
});

test("with a card waiting, the restart note rides on the thinking sent with the answer", async () => {
  const { send } = restartInterceptor();
  const answer = { type: "plugin-question-answer", answer: { design: "a queue" }, answerImages: [], thinking: empty, readingThinking: { text: "hmm", images: [] } };
  const design = await send(answer, ["answer", "readingThinking"]);
  assert.deepEqual(design.out, { ...answer, readingThinking: { text: `${NOTE}\n\nhmm`, images: [] } });
  assert.equal(design.accepted.length, 1);
  const pick = await send({ ...answer, readingThinking: empty }, ["answer", "thinking"]);
  assert.deepEqual(pick.out, { ...answer, readingThinking: empty, thinking: { text: NOTE, images: [] } });
  // No thinking box on the card: the answer goes out unchanged and the note waits.
  const bare = await send(answer, ["answer"]);
  assert.equal(bare.out, undefined);
  assert.equal(bare.accepted.length, 0);
});

test("the settings page shows the Updates text and link, without buttons or network calls", async () => {
  const { container, calls } = await openSettings();
  const heading = container.findAll("h3").find((h) => h.textContent === "Updates");
  assert.ok(heading, "an Updates heading");
  const text = collectText(container);
  assert.match(text, /Rederive now updates through LearnHarness\./);
  assert.match(text, /If Rederive's settings page says "Installed manually" or "Modified locally", reinstall it once from Browse to keep getting updates\./);
  assert.match(text, /Turn on Automatic updates on this page to get new versions by themselves\./);
  const link = container.findAll("a").find((a) => a.textContent === "Show me how");
  assert.ok(link, "the Show me how link");
  const attributes = link as unknown as { href: string; target: string; rel: string };
  assert.equal(attributes.href, "https://github.com/jayden-husein/rederive-lh#updating");
  assert.equal(attributes.target, "_blank");
  assert.equal(attributes.rel, "noopener noreferrer");
  assert.equal(container.findAll("button").length, 0);
  // Only the settings load (the notice question is expected to fail in this fake); no update calls.
  assert.deepEqual(calls.filter((c) => c !== OPERATIONS.getSettings && c !== OPERATIONS.getUpdateNotice), []);
});

test("the default repo field refuses a token as it is typed, and accepts the URL without it", async () => {
  const { shownRow } = await openSettings();
  const validate = (shownRow("defaultRepo") as { validate(value: string): string | undefined }).validate;
  assert.match(validate("https://me:token@example.com/x") ?? "", /password or token/);
  assert.equal(validate("https://example.com/x"), undefined);
  assert.equal(validate(""), undefined);
  assert.equal(validate("x".repeat(1001)), "Too long.");
});

test("a second settings change made before the first returns builds on it", async () => {
  const { saves, change, shown } = await openSettings();
  assert.deepEqual(shown(), SAVED);
  const first = change("defaultMode", "ask");
  const second = change("defaultRepo", "C:\\code\\tse");
  assert.deepEqual(saves[1]!.sent, { defaultMode: "ask", defaultRepo: "C:\\code\\tse" });
  saves[0]!.resolve(saves[0]!.sent);
  saves[1]!.resolve(saves[1]!.sent);
  await Promise.all([first, second]);
  assert.deepEqual(shown(), { defaultMode: "ask", defaultRepo: "C:\\code\\tse" });
});

test("a refused save takes back only its own change", async () => {
  const { saves, change, shown } = await openSettings();
  const mode = change("defaultMode", "always");
  const repo = change("defaultRepo", "https://me:token@example.com/x");
  saves[1]!.reject(new Error("The default repo's URL holds a password or token."));
  await assert.rejects(repo, /password or token/);
  assert.deepEqual(shown(), { defaultMode: "always", defaultRepo: "" });
  saves[0]!.resolve(saves[0]!.sent);
  await mode;
  assert.deepEqual(shown(), { defaultMode: "always", defaultRepo: "" });
});

test("the updates notice dialog opens only when the backend says so", async () => {
  for (const show of [false, "error"] as const) {
    const app = await activateWithNotice(show);
    assert.equal(app.dialogs.length, 0, String(show));
    assert.ok(app.calls.includes(OPERATIONS.getUpdateNotice));
  }
  const app = await activateWithNotice(true);
  assert.equal(app.dialogs.length, 1);
  assert.equal(app.open().props.title, "Rederive updates have moved");
});

test("Got it and a user close both report the notice; Show me how does not", async () => {
  const gotIt = await activateWithNotice(true);
  const dialog = gotIt.open();
  const container = gotIt.mount(dialog);
  const text = collectText(container);
  assert.match(text, /Rederive now updates through LearnHarness\./);
  assert.match(text, /"Installed manually" or "Modified locally"/);
  assert.match(text, /Don't delete the rederive-lh\/data folder: it holds your maps and logs\./);
  const link = container.findAll("a")[0]!;
  const attributes = link as unknown as { href: string; target: string; rel: string };
  assert.equal(link.textContent, "Show me how");
  assert.equal(attributes.href, "https://github.com/jayden-husein/rederive-lh#updating");
  assert.equal(attributes.target, "_blank");
  assert.equal(attributes.rel, "noopener noreferrer");
  link.fire("click");
  await settle();
  assert.equal(gotIt.calls.includes(OPERATIONS.dismissUpdateNotice), false);
  assert.equal(dialog.disposed, 0);
  const gotItButton = gotIt.buttons.find((b) => b.label === "Got it");
  assert.ok(gotItButton);
  await gotItButton.onClick();
  await settle();
  assert.equal(gotIt.calls.filter((c) => c === OPERATIONS.dismissUpdateNotice).length, 1);
  assert.equal(dialog.disposed, 1);

  const closed = await activateWithNotice(true);
  const closedDialog = closed.open();
  closed.mount(closedDialog);
  await closedDialog.props.onClose();
  await settle();
  assert.equal(closed.calls.filter((c) => c === OPERATIONS.dismissUpdateNotice).length, 1);
});
