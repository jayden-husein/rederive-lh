// Backend entry: activated once per LearnHarness server while the plugin is enabled.
import { existsSync } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { writeFileAtomic } from "./atomic.ts";
import { proberInstructions, teacherInstructions } from "./instructions.ts";
import { MapStore } from "./map-store.ts";
import { emptyPanel, MAX_SOURCE_CHARS, OPERATIONS, PANEL_REFRESH_TOPIC, type BackgroundIdea, type LogView, type PanelView, type PendingStart, type StartRederiveResult } from "./names.ts";
import { createDesignQuestionType, createPickQuestionType } from "./grading.ts";
import { panelView } from "./panel.ts";
import { SessionStore } from "./sessions.ts";
import { SettingsStore, type Settings } from "./settings.ts";
import { createTools, openRepoForChat, type ToolDeps } from "./tools.ts";
import { createBuildMapWorker } from "./worker.ts";

/** Staging folders the old self-updater could leave beside dist/. */
const STAGE_PREFIX = ".update-";

/**
 * Remove staging folders a crashed or failed old update left beside dist/. Safe at
 * startup: the plugin is running from dist/, so none of them holds the only copy.
 */
export async function removeLeftoverStages(directory: string): Promise<void> {
  if (basename(directory) !== "dist") return;
  const parent = dirname(directory);
  const entries = await readdir(parent, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isDirectory() && entry.name.startsWith(STAGE_PREFIX)) {
      await rm(join(parent, entry.name), { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/** File in dataDirectory recording that the updates-moved notice was closed. Own file so settings saves can't overwrite it. */
const UPDATE_NOTICE_MARKER = "updates-notice-seen";

/** True when any of Rederive's own saved data exists; data/tasks belongs to the host. */
async function hasSavedData(dataDirectory: string): Promise<boolean> {
  for (const name of ["settings.json", "sessions.json", "repos"]) {
    try {
      await stat(join(dataDirectory, name));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return true;
    }
  }
  return false;
}

/**
 * Must run before activation writes anything: warming a corrupt session store moves its file
 * aside. A new install records the marker now so its second start isn't mistaken for an
 * existing install; marker read/write failures show no notice so they never block activation.
 */
async function decideUpdateNotice(directory: string, dataDirectory: string): Promise<boolean> {
  if (existsSync(join(dirname(directory), ".git"))) return false;
  const marker = join(dataDirectory, UPDATE_NOTICE_MARKER);
  try {
    await stat(marker);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
  }
  if (!(await hasSavedData(dataDirectory))) {
    try {
      await writeFileAtomic(marker, "");
    } catch {
      // A failed marker write must not block activation; a new user sees no notice anyway.
    }
    return false;
  }
  return true;
}

export interface StartRederiveInput {
  chatId: string;
  source: string;
}

export function parseStartRederive(value: unknown): StartRederiveInput {
  const v = asRecord(value);
  const chatId = parseChatId(value);
  if (typeof v.source !== "string" || !v.source.trim()) throw new Error("Enter a folder path or git URL.");
  if (v.source.length > MAX_SOURCE_CHARS) throw new Error("The path or URL is too long.");
  return { chatId, source: v.source.trim() };
}

function asRecord(value: unknown): Record<string, unknown> {
  return (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
}

function parseChatId(value: unknown): string {
  const v = asRecord(value);
  if (typeof v.chatId !== "string" || !v.chatId || v.chatId.length > 200) throw new Error("A chat id is required.");
  return v.chatId;
}

export async function activate(ctx: PluginBackendContext): Promise<void> {
  const showUpdateNotice = await decideUpdateNotice(ctx.directory, ctx.dataDirectory);
  // Read files first, so a failed read leaves nothing half-registered.
  const store = new SessionStore(ctx.dataDirectory);
  const settingsStore = new SettingsStore(ctx.dataDirectory);
  // Load chat state now so each turn's tool factory can read it synchronously.
  await store.warm();
  const settings = await settingsStore.get();
  if (ctx.signal.aborted) return;

  // Host disable/restart disposes the worker service and interrupts unfinished builds.
  ctx.workers.register(createBuildMapWorker());

  // Instructions are fixed text, so a settings change swaps the registration.
  let unregisterInstructions: (() => void)[] = [];
  const applyInstructions = (s: Settings) => {
    for (const off of unregisterInstructions) off();
    unregisterInstructions = [
      ctx.registerInstructions({ agents: ["prober"], text: proberInstructions(s) }),
      ctx.registerInstructions({ agents: ["teacher"], text: teacherInstructions(s) }),
    ];
  };
  applyInstructions(settings);

  const listTasks = () => ctx.workers.list();
  const maps = new MapStore(ctx.dataDirectory, listTasks);
  const deps: ToolDeps = {
    store,
    maps,
    dataDirectory: ctx.dataDirectory,
    signal: ctx.signal,
    listTasks,
    catalog: () => ctx.inference.catalog(),
    createBackgroundTool: (context, definition) => ctx.createBackgroundTool(context, definition),
  };
  ctx.registerTools({
    agents: ["prober", "teacher"],
    create: (context) => createTools(deps, context),
  });

  // The graded cards (teacher only): free-text design and option pick. Grading reads the
  // map through the chat id.
  const graderDeps = {
    store,
    maps,
    catalog: () => ctx.inference.catalog(),
    complete: (request: Parameters<typeof ctx.inference.complete>[0]) => ctx.inference.complete(request),
  };
  ctx.registerQuestionType(createDesignQuestionType(graderDeps));
  ctx.registerQuestionType(createPickQuestionType(graderDeps));

  // A staging folder left by the old updater that installed this version.
  void removeLeftoverStages(ctx.directory);

  // One-time notice: the frontend asks on activation and reports when the dialog closes.
  let noticePending = showUpdateNotice;
  ctx.handle(OPERATIONS.getUpdateNotice, () => noticePending);
  ctx.handle(OPERATIONS.dismissUpdateNotice, async () => {
    if (!noticePending) return null;
    noticePending = false;
    try {
      await writeFileAtomic(join(ctx.dataDirectory, UPDATE_NOTICE_MARKER), "");
    } catch {
      // A failed marker write must not fail closing; worst case the notice returns next start.
    }
    return null;
  });

  ctx.handle(OPERATIONS.getSettings, () => settingsStore.get());
  ctx.handle(OPERATIONS.saveSettings, async (input) => {
    const saved = await settingsStore.save(input);
    if (ctx.signal.aborted) return saved;
    applyInstructions(saved);
    return saved;
  });

  // Start action (panel button or shortcut): open the repo, switch this chat to rederive
  // and flag a restart. The frontend puts a note in front of the next message.
  // Closing the dialog while the repo opens cancels it, a running clone included.
  const opening = new Map<string, AbortController>();
  ctx.handle(OPERATIONS.startRederive, async (input): Promise<StartRederiveResult> => {
    const { chatId, source } = parseStartRederive(input);
    opening.get(chatId)?.abort();
    const cancel = new AbortController();
    opening.set(chatId, cancel);
    try {
      const signal = AbortSignal.any([ctx.signal, cancel.signal]);
      const opened = await openRepoForChat(deps, chatId, source, signal);
      // The repo is already recorded, even if the dialog was cancelled meanwhile: refresh panels.
      ctx.events.emit(PANEL_REFRESH_TOPIC, { chatId });
      // Cancelled after the repo was recorded: at least leave the mode and the restart alone.
      if (signal.aborted) throw new Error("Cancelled.");
      await store.requestStart(chatId);
      return { repoName: opened.details.repo.name, warning: opened.details.warning ?? null };
    } finally {
      if (opening.get(chatId) === cancel) opening.delete(chatId);
    }
  });
  ctx.handle(OPERATIONS.cancelStart, (input) => {
    opening.get(parseChatId(input))?.abort();
    return null;
  });

  // The first live Rederive card in a chat asks once to open the panel by itself.
  ctx.handle(OPERATIONS.claimPanelOpen, (input) => store.claimPanelOpen(parseChatId(input)));

  // The restart note: the frontend asks before each message in a teaching chat and
  // clears the start once the message carrying the note is accepted.
  ctx.handle(OPERATIONS.pendingStart, async (input): Promise<PendingStart | null> => store.pendingStart(parseChatId(input)));
  ctx.handle(OPERATIONS.clearStart, async (input) => {
    const stamp = asRecord(input).stamp;
    if (typeof stamp !== "string") throw new Error("A stamp is required.");
    await store.clearStart(parseChatId(input), stamp);
    return null;
  });

  // Log dialog: this chat's log, read-only. Adopting a finished map first means a rebuild's
  // carried-over log shows up even before the agent asks for a problem.
  ctx.handle(OPERATIONS.getLog, async (input): Promise<LogView> => {
    const { repo } = await store.getChat(parseChatId(input));
    if (!repo) return { repoName: null, path: null, text: "", archived: [] };
    return { repoName: repo.name, ...(await maps.logView(repo.id)) };
  });

  // The side panel: the current problem, constraints, attempts and the Trail.
  // Building maps and repos without a ready map show no problem or Trail; the result is built field by field.
  ctx.handle(OPERATIONS.getPanel, async (input): Promise<PanelView> => {
    const chatId = parseChatId(input);
    const state = await store.getChat(chatId);
    if (!state.repo) return emptyPanel(null);
    const course = await maps.course(state.repo.id);
    if (course.state !== "ready") return emptyPanel(state.repo.name);
    return panelView(ctx.learning.getSession(chatId), course, state.repo.name, state.repoChangedAt);
  });

  // "Good to know" on the graded cards: only the requested Problem's background ideas,
  // loaded from the map so the tutor cannot pass, reword or leave them out.
  ctx.handle(OPERATIONS.getBackgroundIdeas, async (input): Promise<BackgroundIdea[]> => {
    const chatId = parseChatId(input);
    const problemId = asRecord(input).problemId;
    if (typeof problemId !== "string" || !problemId) return [];
    const state = await store.getChat(chatId);
    if (!state.repo) return [];
    const course = await maps.course(state.repo.id);
    if (course.state !== "ready") return [];
    const ideas = course.problems.find((p) => p.decision.id === problemId)?.decision.backgroundIdeas;
    if (!Array.isArray(ideas)) return [];
    return ideas
      .filter((idea): idea is BackgroundIdea =>
        typeof idea?.name === "string" && idea.name.trim() !== ""
        && typeof idea?.explanation === "string" && idea.explanation.trim() !== "")
      .slice(0, 3)
      .map(({ name, explanation }) => ({ name, explanation }));
  });
}
