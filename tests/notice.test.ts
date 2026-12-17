// The one-time updates-moved notice decision and marker, through the backend's
// registered operations with a fake host context.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { OPERATIONS } from "../src/names.ts";
import { removeDir, tempDir } from "./helpers.ts";

const dirs: string[] = [];
after(() => dirs.forEach(removeDir));

function temp(prefix: string): string {
  const dir = tempDir(prefix);
  dirs.push(dir);
  return dir;
}

async function activateBackend(directory: string, dataDirectory: string) {
  const handlers = new Map<string, (input: unknown) => unknown>();
  const controller = new AbortController();
  await activate({
    manifest: { id: "rederive-lh", version: "0.3.2" },
    directory,
    dataDirectory,
    signal: controller.signal,
    cleanup: () => {},
    events: { emit: () => {}, on: () => () => {} },
    learning: {},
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
    notice: async () => (await call(OPERATIONS.getUpdateNotice)) === true,
    dismiss: async () => {
      await call(OPERATIONS.dismissUpdateNotice);
    },
    stillHasSettings: async () => (await call(OPERATIONS.getSettings)) !== undefined,
  };
}

/** A fresh plugin folder with dist/ and a saved settings file (so the notice applies). */
function existingInstall(): { directory: string; dataDirectory: string } {
  const base = temp("notice-plugin");
  const plugin = join(base, "rederive-lh");
  const directory = join(plugin, "dist");
  const dataDirectory = join(plugin, "data");
  mkdirSync(directory, { recursive: true });
  mkdirSync(dataDirectory, { recursive: true });
  writeFileSync(join(dataDirectory, "settings.json"), '{"defaultMode":"auto","defaultRepo":""}');
  return { directory, dataDirectory };
}

test("a source checkout never shows the notice", async () => {
  const { directory, dataDirectory } = existingInstall();
  mkdirSync(join(directory, "..", ".git"));
  assert.equal(await (await activateBackend(directory, dataDirectory)).notice(), false);
});

test("existing saved data shows the notice, and closing it keeps it away after a restart", async () => {
  const { directory, dataDirectory } = existingInstall();
  const first = await activateBackend(directory, dataDirectory);
  assert.equal(await first.notice(), true);
  await first.dismiss();
  assert.equal(await first.notice(), false);

  // A new backend activation on the same folder sees the marker.
  const restarted = await activateBackend(directory, dataDirectory);
  assert.equal(await restarted.notice(), false);
});

test("each kind of saved data counts: settings.json, sessions.json or repos/", async () => {
  for (const kind of ["settings.json", "sessions.json", "repos"] as const) {
    const base = temp("notice-kind");
    const directory = join(base, "dist");
    const dataDirectory = join(base, "data");
    mkdirSync(directory, { recursive: true });
    mkdirSync(dataDirectory, { recursive: true });
    if (kind === "repos") mkdirSync(join(dataDirectory, "repos"));
    else if (kind === "sessions.json") writeFileSync(join(dataDirectory, kind), '{"version":1,"chats":{},"repos":{}}');
    else writeFileSync(join(dataDirectory, kind), '{"defaultMode":"auto","defaultRepo":""}');
    assert.equal(await (await activateBackend(directory, dataDirectory)).notice(), true, kind);
  }
});

test("a new install gets no notice and writes the marker now, ignoring the host's tasks folder", async () => {
  for (const withTasks of [false, true]) {
    const base = temp("notice-new");
    const directory = join(base, "dist");
    const dataDirectory = join(base, "data");
    mkdirSync(directory, { recursive: true });
    mkdirSync(dataDirectory, { recursive: true });
    if (withTasks) mkdirSync(join(dataDirectory, "tasks"));
    const first = await activateBackend(directory, dataDirectory);
    assert.equal(await first.notice(), false);

    // If the learner then saves settings, the marker written at the first start keeps it away.
    writeFileSync(join(dataDirectory, "settings.json"), '{"defaultMode":"auto","defaultRepo":""}');
    const second = await activateBackend(directory, dataDirectory);
    assert.equal(await second.notice(), false, `withTasks=${withTasks}`);
  }
});

test("saved data is looked for before activation writes anything", async () => {
  const base = temp("notice-order");
  const directory = join(base, "dist");
  const dataDirectory = join(base, "data");
  mkdirSync(directory, { recursive: true });
  mkdirSync(dataDirectory, { recursive: true });
  // This corrupt sessions.json is the only saved data; warming the store moves it aside.
  writeFileSync(join(dataDirectory, "sessions.json"), "{not json");
  const backend = await activateBackend(directory, dataDirectory);
  assert.equal(await backend.notice(), true);
});

test("a failing marker write does not break activation", async () => {
  const base = temp("notice-fail");
  const real = join(base, "gone");
  const directory = join(base, "dist");
  const dataDirectory = join(base, "data");
  mkdirSync(real);
  mkdirSync(directory, { recursive: true });
  // A dangling junction/symlink: reads look like missing files, and writing the marker fails.
  try {
    symlinkSync(real, dataDirectory, "junction");
  } catch {
    rmSync(base, { recursive: true, force: true });
    return; // Creating links needs Developer Mode or admin on some Windows setups.
  }
  rmSync(real, { recursive: true, force: true });

  const backend = await activateBackend(directory, dataDirectory);
  assert.equal(await backend.notice(), false);
  assert.equal(await backend.stillHasSettings(), true);
  assert.equal(existsSync(join(dataDirectory, "updates-notice-seen")), false);
});
