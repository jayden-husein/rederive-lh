// Ticket #7: the Rederive panel's backend operation, driven the way the frontend calls it
// (registered ops through a fake host context), with a saved chat, map and log.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import type { PluginBackendContext, PluginTaskSnapshot } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { OPERATIONS, PANEL_REFRESH_TOPIC } from "../src/names.ts";
import { removeDir, tempDir } from "./helpers.ts";

const dirs: string[] = [];
after(() => dirs.forEach(removeDir));

function temp(prefix: string): string {
  const dir = tempDir(prefix);
  dirs.push(dir);
  return dir;
}

const BUILT_AT = "2026-11-20T10:00:00.000Z";
const BUILT_MS = Date.parse(BUILT_AT);
const REPO = { id: "r1", name: "tiny", kind: "local", source: "C:\\tiny", path: "C:\\tiny", openedAt: "2026-11-19T10:00:00.000Z" };

/** A finished map where every hidden field of every problem has its own unique text. */
function hiddenMap() {
  const secret = (n: number, field: string) => `SECRET_D${n}_${field}`;
  const decision = (n: number, visible?: { title: string; problem: string; constraint: string }) => ({
    id: `D${n}`,
    title: visible?.title ?? secret(n, "TITLE"),
    problem: visible?.problem ?? secret(n, "PROBLEM"),
    given: secret(n, "GIVEN"),
    constraints: [
      { text: visible?.constraint ?? secret(n, "CONSTRAINT_1"), breaks: secret(n, "BREAK_1") },
      { text: secret(n, "CONSTRAINT_2"), breaks: secret(n, "BREAK_2") },
    ],
    decision: {
      technique: secret(n, "TECHNIQUE"),
      definition: secret(n, "DEFINITION"),
      inThisCode: secret(n, "IN_CODE"),
    },
    options: [
      { approach: secret(n, "OPTION_REAL"), tradeoff: secret(n, "TRADE_REAL"), real: true },
      { approach: secret(n, "OPTION_OTHER"), tradeoff: secret(n, "TRADE_OTHER"), real: false, failsAt: 1 },
    ],
    files: [`${secret(n, "FILE")}.c`],
    evidence: secret(n, "EVIDENCE"),
  });
  return {
    version: 1 as const,
    repoName: "tiny",
    builtFrom: "abc1234",
    builtAt: BUILT_AT,
    taskId: "t1",
    rootProblem: "SECRET_ROOT_PROBLEM",
    decisions: [
      decision(1, { title: "Problem title one", problem: "Problem text one", constraint: "Visible constraint one" }),
      decision(2, { title: "Second title", problem: "Second text", constraint: "Second constraint" }),
      decision(3),
      decision(4),
      decision(5),
    ],
  };
}

let nextMessageId = 0;
function cardMessage(timestamp: number, problemId: string, constraintsGiven: number, overrides: Record<string, unknown> = {}) {
  nextMessageId++;
  const entry = {
    pluginId: "rederive-lh",
    typeId: "rederive-design",
    questionId: `q-${nextMessageId}`,
    contractVersion: 2,
    input: { question: "Your design", payload: { problemId, constraintsGiven } },
    occurrence: { messageId: `m-${nextMessageId}`, contentIndex: 0, toolCallId: `t-${nextMessageId}`, toolName: "rederive_ask_design" },
    ...overrides,
  };
  return {
    id: `m-${nextMessageId}`,
    role: "assistant",
    timestamp,
    lhQuestions: { "0": entry },
  };
}

function toolResult(timestamp: number, toolName: string, details: unknown) {
  nextMessageId++;
  return { id: `m-${nextMessageId}`, role: "toolResult", toolName, details, isError: false, timestamp };
}

function oldAnswer(timestamp: number) {
  return toolResult(timestamp, "rederive_ask_design", {
    kind: "plugin-question",
    questionId: "q",
    answer: { design: "a queue", confidence: 50 },
    answeredAt: "2026-11-20T10:01:00.000Z",
  });
}

interface SetupOptions {
  record?: unknown;
  messages?: unknown[];
  repoChangedAt?: string;
  noRepo?: boolean;
  map?: ReturnType<typeof hiddenMap> | null;
  tasks?: PluginTaskSnapshot[];
}

/** Activate the backend against a saved chat, repo, map and log, and return its get-panel op. */
async function setup(options: SetupOptions = {}) {
  const base = temp("panel");
  const directory = join(base, "plugin", "dist");
  const dataDirectory = join(base, "plugin", "data");
  mkdirSync(directory, { recursive: true });
  mkdirSync(dataDirectory, { recursive: true });
  const chat: Record<string, unknown> = { mode: "rederive", updatedAt: "2026-11-20T09:00:00.000Z" };
  if (!options.noRepo) {
    chat.repoId = REPO.id;
    if (options.repoChangedAt !== undefined) chat.repoChangedAt = options.repoChangedAt;
  }
  writeFileSync(join(dataDirectory, "sessions.json"), JSON.stringify({
    version: 1,
    chats: { c1: chat },
    repos: { [REPO.id]: REPO },
  }));
  const map = options.map === undefined ? hiddenMap() : options.map;
  if (map) {
    mkdirSync(join(dataDirectory, "repos", REPO.id), { recursive: true });
    writeFileSync(join(dataDirectory, "repos", REPO.id, "map.json"), JSON.stringify(map));
  }
  const record = options.record !== undefined
    ? options.record
    : { id: "c1", title: "Chat", createdAt: "2026-11-20T09:00:00.000Z", updatedAt: "2026-11-20T09:00:00.000Z", messages: options.messages ?? [] };
  const handlers = new Map<string, (input: unknown) => unknown>();
  const emits: { topic: string; data: unknown }[] = [];
  const controller = new AbortController();
  await activate({
    manifest: { id: "rederive-lh", version: "0.3.3" },
    directory,
    dataDirectory,
    signal: controller.signal,
    cleanup: () => {},
    events: {
      emit: (topic: string, data?: unknown) => emits.push({ topic, data }),
      on: () => () => {},
    },
    learning: { getSession: (id: string) => (id === "c1" ? record : null) },
    inference: { catalog: async () => ({ slots: { cheap: null } }) },
    agents: {},
    workers: { register: () => () => {}, list: () => options.tasks ?? [] },
    createBackgroundTool: (_c: unknown, d: object) => ({ ...d, execute: async () => ({}) }),
    registerInstructions: () => () => {},
    registerTools: () => () => {},
    registerQuestionType: () => () => {},
    handle: (name: string, fn: (input: unknown) => unknown) => (handlers.set(name, fn), () => {}),
  } as unknown as PluginBackendContext);
  const call = (name: string, input?: unknown) => Promise.resolve(handlers.get(name)!(input)) as Promise<any>;
  const getPanel = (input: unknown = { chatId: "c1" }) => call(OPERATIONS.getPanel, input) as Promise<any>;
  return { getPanel, call, emits, dataDirectory, directory };
}

test("with no repo open the panel operation returns no repo and no problem", async () => {
  const { getPanel } = await setup({ noRepo: true });
  assert.deepEqual(await getPanel(), { repoName: null, problem: null, constraints: [] });
});

test("the operation validates the chat id", async () => {
  const { getPanel } = await setup();
  await assert.rejects(getPanel({}), /chat id is required/i);
  await assert.rejects(getPanel({ chatId: "" }), /chat id is required/i);
});

test("a posed card makes its problem current, whether answered or not, and loading it does not", async () => {
  const loaded = await setup({
    messages: [toolResult(BUILT_MS + 1000, "rederive_next_problem", { id: "D1", state: "loaded", revisit: false })],
  });
  assert.deepEqual(await loaded.getPanel(), { repoName: "tiny", problem: null, constraints: [] });

  const posed = await setup({ messages: [cardMessage(BUILT_MS + 1000, "D1", 1)] });
  assert.deepEqual(await posed.getPanel(), {
    repoName: "tiny",
    problem: { title: "Problem title one", text: "Problem text one" },
    constraints: ["Visible constraint one"],
  });

  const answered = await setup({ messages: [cardMessage(BUILT_MS + 1000, "D1", 1), oldAnswer(BUILT_MS + 2000)] });
  assert.deepEqual(await answered.getPanel(), {
    repoName: "tiny",
    problem: { title: "Problem title one", text: "Problem text one" },
    constraints: ["Visible constraint one"],
  });
});

test("constraints appear with the highest count used by the problem's cards since it became current", async () => {
  const one = await setup({ messages: [cardMessage(BUILT_MS + 1000, "D1", 1)] });
  assert.deepEqual((await one.getPanel()).constraints, ["Visible constraint one"]);

  const two = await setup({
    messages: [
      cardMessage(BUILT_MS + 1000, "D1", 1),
      cardMessage(BUILT_MS + 2000, "D1", 2),
      cardMessage(BUILT_MS + 3000, "D1", 1),
    ],
  });
  assert.deepEqual((await two.getPanel()).constraints, ["Visible constraint one", "SECRET_D1_CONSTRAINT_2"]);

  // A card for another problem resets the count to that card's constraints.
  const next = await setup({
    messages: [
      cardMessage(BUILT_MS + 1000, "D1", 2),
      cardMessage(BUILT_MS + 2000, "D2", 1),
    ],
  });
  assert.deepEqual(await next.getPanel(), {
    repoName: "tiny",
    problem: { title: "Second title", text: "Second text" },
    constraints: ["Second constraint"],
  });
});

test("logging or skipping the current problem clears it until the next card", async () => {
  for (const toolName of ["rederive_log_problem", "rederive_skip_problem"]) {
    const { getPanel } = await setup({
      messages: [
        cardMessage(BUILT_MS + 1000, "D1", 1),
        toolResult(BUILT_MS + 2000, toolName, { id: "D1", skipped: toolName === "rederive_skip_problem", nextProblemId: "D2" }),
      ],
    });
    assert.deepEqual(await getPanel(), { repoName: "tiny", problem: null, constraints: [] }, toolName);
  }

  // The next card brings a problem back.
  const again = await setup({
    messages: [
      cardMessage(BUILT_MS + 1000, "D1", 1),
      toolResult(BUILT_MS + 2000, "rederive_log_problem", { id: "D1", skipped: false, nextProblemId: "D2" }),
      cardMessage(BUILT_MS + 3000, "D2", 1),
    ],
  });
  assert.deepEqual((await again.getPanel()).problem, { title: "Second title", text: "Second text" });

  // A log result for a different problem leaves the current one alone.
  const other = await setup({
    messages: [
      cardMessage(BUILT_MS + 1000, "D2", 1),
      toolResult(BUILT_MS + 2000, "rederive_log_problem", { id: "D1", skipped: false, nextProblemId: "D3" }),
    ],
  });
  assert.deepEqual((await other.getPanel()).problem, { title: "Second title", text: "Second text" });
});

test("cards from before the current map was built are ignored", async () => {
  const { getPanel } = await setup({
    messages: [
      cardMessage(BUILT_MS - 5000, "D1", 1),
      toolResult(BUILT_MS - 4000, "rederive_log_problem", { id: "D1", skipped: false, nextProblemId: "D2" }),
    ],
  });
  assert.deepEqual(await getPanel(), { repoName: "tiny", problem: null, constraints: [] });

  const fresh = await setup({ messages: [cardMessage(BUILT_MS + 1000, "D1", 1)] });
  assert.deepEqual((await fresh.getPanel()).problem, { title: "Problem title one", text: "Problem text one" });
});

test("cards from before the chat switched to its current repo are ignored; old session files load unchanged", async () => {
  const switchedAt = "2026-11-21T10:00:00.000Z";
  const switchedMs = Date.parse(switchedAt);
  const { getPanel } = await setup({
    repoChangedAt: switchedAt,
    messages: [
      cardMessage(BUILT_MS + 1000, "D1", 1), // after the map, before the repo switch
    ],
  });
  assert.deepEqual(await getPanel(), { repoName: "tiny", problem: null, constraints: [] });

  const after = await setup({
    repoChangedAt: switchedAt,
    messages: [cardMessage(switchedMs + 1000, "D1", 1)],
  });
  assert.deepEqual((await after.getPanel()).problem, { title: "Problem title one", text: "Problem text one" });

  // Existing sessions.json without the repo-change time still loads and cards after the map count.
  const old = await setup({ messages: [cardMessage(BUILT_MS + 1000, "D1", 1)] });
  assert.deepEqual((await old.getPanel()).problem, { title: "Problem title one", text: "Problem text one" });
});

test("while a map is being built no problem is shown, even with an older map and cards", async () => {
  const running = {
    version: 1, id: "build-running", definitionId: "build-map", status: "running", requestId: "x",
    input: { repoId: REPO.id, repoName: "tiny", repoPath: "unused", builtFrom: "abc1234" },
    prompt: "", model: { provider: "p", id: "m" }, purpose: "background", maxTurns: 30,
    createdAt: BUILT_AT, updatedAt: BUILT_AT, messages: [], turns: 0,
  } as unknown as PluginTaskSnapshot;
  const { getPanel } = await setup({
    tasks: [running],
    messages: [cardMessage(BUILT_MS + 1000, "D1", 1)],
  });
  assert.deepEqual(await getPanel(), { repoName: "tiny", problem: null, constraints: [] });

  const noMap = await setup({ map: null, messages: [cardMessage(BUILT_MS + 1000, "D1", 1)] });
  assert.deepEqual(await noMap.getPanel(), { repoName: "tiny", problem: null, constraints: [] });
});

test("a map rebuilt after the repo was opened uses the later map build time", async () => {
  const openedAt = "2026-11-20T09:00:00.000Z";
  const openedMs = Date.parse(openedAt);
  const stale = await setup({
    repoChangedAt: openedAt,
    messages: [cardMessage(openedMs + 1000, "D1", 1)],
  });
  assert.deepEqual(await stale.getPanel(), { repoName: "tiny", problem: null, constraints: [] });

  const fresh = await setup({
    repoChangedAt: openedAt,
    messages: [cardMessage(BUILT_MS + 1000, "D1", 1)],
  });
  assert.equal((await fresh.getPanel()).problem?.title, "Problem title one");
});

test("a first card with constraintsGiven 0 shows the problem and no constraints", async () => {
  const { getPanel } = await setup({ messages: [cardMessage(BUILT_MS + 1000, "D1", 0)] });
  assert.deepEqual(await getPanel(), {
    repoName: "tiny",
    problem: { title: "Problem title one", text: "Problem text one" },
    constraints: [],
  });
});

test("pick cards make their problem current too", async () => {
  const pick = cardMessage(BUILT_MS + 1000, "D1", 1, {
    typeId: "rederive-pick",
    input: {
      question: "Pick one",
      payload: { problemId: "D1", constraintsGiven: 1, options: [{ letter: "A", text: "SECRET_OPTION_TEXT" }] },
    },
  });
  const { getPanel } = await setup({ messages: [pick] });
  assert.deepEqual(await getPanel(), {
    repoName: "tiny",
    problem: { title: "Problem title one", text: "Problem text one" },
    constraints: ["Visible constraint one"],
  });
});

test("a skipped problem that comes back starts its constraints again", async () => {
  const { getPanel } = await setup({
    messages: [
      cardMessage(BUILT_MS + 1000, "D1", 2),
      toolResult(BUILT_MS + 2000, "rederive_skip_problem", { id: "D1", skipped: true, nextProblemId: "D2" }),
      cardMessage(BUILT_MS + 3000, "D1", 1),
    ],
  });
  assert.deepEqual(await getPanel(), {
    repoName: "tiny",
    problem: { title: "Problem title one", text: "Problem text one" },
    constraints: ["Visible constraint one"],
  });
});

test("start-rederive notifies open panels of that chat after the repo is recorded", async () => {
  const { call, emits, dataDirectory } = await setup({ noRepo: true });
  await assert.rejects(
    call(OPERATIONS.startRederive, { chatId: "c1", source: join(dataDirectory, "missing") }),
    /Folder not found/,
  );
  assert.deepEqual(emits, []);

  const folder = join(dataDirectory, "project");
  mkdirSync(folder);
  await call(OPERATIONS.startRederive, { chatId: "c1", source: folder });
  assert.deepEqual(emits, [{ topic: PANEL_REFRESH_TOPIC, data: { chatId: "c1" } }]);
});

test("malformed chat records skip that card and never throw", async () => {
  const good = cardMessage(BUILT_MS + 1000, "D1", 1);
  const malformed = [
    { role: "assistant", timestamp: BUILT_MS + 2000, lhQuestions: null },
    { role: "assistant", timestamp: BUILT_MS + 2000, lhQuestions: { "0": null } },
    { role: "assistant", timestamp: BUILT_MS + 2000, lhQuestions: { "0": { pluginId: "other", typeId: "rederive-design", input: { payload: { problemId: "D2", constraintsGiven: 1 } } } } },
    { role: "assistant", timestamp: BUILT_MS + 2000, lhQuestions: { "0": { pluginId: "rederive-lh", typeId: "rederive-design", input: null } } },
    { role: "assistant", timestamp: BUILT_MS + 2000, lhQuestions: { "0": { pluginId: "rederive-lh", typeId: "rederive-design", input: { payload: { problemId: "D2", constraintsGiven: "1" } } } } },
    { role: "assistant", lhQuestions: { "0": { pluginId: "rederive-lh", typeId: "rederive-design", input: { payload: { problemId: "D2", constraintsGiven: 1 } } } } },
    { role: "toolResult", timestamp: BUILT_MS + 3000, toolName: "rederive_log_problem", details: null },
  ];
  const { getPanel } = await setup({ messages: [good, ...malformed] });
  assert.deepEqual(await getPanel(), {
    repoName: "tiny",
    problem: { title: "Problem title one", text: "Problem text one" },
    constraints: ["Visible constraint one"],
  });

  for (const record of [null, { messages: "not an array" }, 42]) {
    const bad = await setup({ record });
    assert.deepEqual(await bad.getPanel(), { repoName: "tiny", problem: null, constraints: [] });
  }
});

test("the result never contains hidden map text, only allowed fields", async () => {
  const map = hiddenMap();
  const { getPanel } = await setup({ messages: [cardMessage(BUILT_MS + 1000, "D1", 1)] });
  const result = await getPanel();
  assert.deepEqual(Object.keys(result).sort(), ["constraints", "problem", "repoName"]);
  assert.deepEqual(Object.keys(result.problem).sort(), ["text", "title"]);
  assert.equal(result.repoName, map.repoName);
  assert.deepEqual(result.problem, { title: map.decisions[0]!.title, text: map.decisions[0]!.problem });
  assert.deepEqual(result.constraints, [map.decisions[0]!.constraints[0]!.text]);

  const hidden = [
    map.rootProblem,
    ...map.decisions.flatMap((d) => {
      const visible = d.id === "D1";
      return [
        ...(visible ? [] : [d.title, d.problem]),
        d.given,
        ...d.constraints.flatMap((c, i) => [
          ...(visible && i === 0 ? [] : [c.text]),
          c.breaks,
        ]),
        d.decision.technique,
        d.decision.definition,
        d.decision.inThisCode,
        ...d.options.flatMap((o) => [o.approach, o.tradeoff]),
        ...d.files,
        d.evidence,
      ];
    }),
  ];
  assert.equal(new Set(hidden).size, hidden.length, "every hidden field has its own text");
  const text = JSON.stringify(result);
  for (const secret of hidden) {
    assert.equal(text.includes(secret), false, `result leaked ${secret}`);
  }
  for (const fieldName of ["rootProblem", "decision", "options", "evidence", "files", "given", "breaks"]) {
    assert.equal(text.includes(fieldName), false, `result leaked ${fieldName}`);
  }
});
