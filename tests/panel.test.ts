// Ticket #7: the Rederive panel's backend operation, driven the way the frontend calls it
// (registered ops through a fake host context), with a saved chat, map and log.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import type { PluginBackendContext, PluginTaskSnapshot } from "learnharness-plugin-api";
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

const BUILT_AT = "2026-11-20T10:00:00.000Z";
const BUILT_MS = Date.parse(BUILT_AT);
const REPO = { id: "r1", name: "tiny", kind: "local", source: "C:\\tiny", path: "C:\\tiny", openedAt: "2026-11-19T10:00:00.000Z" };

/** A finished map with distinct hidden text, so a spoiler test can search for each piece. */
function hiddenMap() {
  return {
    version: 1 as const,
    repoName: "tiny",
    builtFrom: "abc1234",
    builtAt: BUILT_AT,
    taskId: "t1",
    rootProblem: "SECRET_ROOT_PROBLEM",
    decisions: [
      {
        id: "D1",
        title: "Problem title one",
        problem: "Problem text one",
        given: "SECRET_GIVEN",
        constraints: [
          { text: "Visible constraint one", breaks: "SECRET_BREAK_ONE" },
          { text: "Hidden constraint two", breaks: "SECRET_BREAK_TWO" },
        ],
        decision: { technique: "SECRET_TECHNIQUE", definition: "SECRET_DEFINITION", inThisCode: "SECRET_IN_CODE" },
        options: [
          { approach: "SECRET_REAL_OPTION", tradeoff: "SECRET_TRADE", real: true },
          { approach: "SECRET_OTHER_OPTION", tradeoff: "SECRET_TRADE_TWO", real: false, failsAt: 1 },
        ],
        files: ["SECRET_FILE.c"],
        evidence: "SECRET_EVIDENCE",
      },
      {
        id: "D2",
        title: "Second title",
        problem: "Second text",
        given: "given",
        constraints: [{ text: "Second constraint", breaks: "breaks" }],
        decision: { technique: "second technique", definition: "def", inThisCode: "code" },
        options: [
          { approach: "real", tradeoff: "good", real: true },
          { approach: "other", tradeoff: "worse", real: false, failsAt: 1 },
        ],
        files: ["second.c"],
        evidence: "code only",
      },
      {
        id: "D3",
        title: "SECRET_LATER_TITLE",
        problem: "SECRET_LATER_TEXT",
        given: "given",
        constraints: [{ text: "Third constraint", breaks: "breaks" }],
        decision: { technique: "third technique", definition: "def", inThisCode: "code" },
        options: [
          { approach: "real", tradeoff: "good", real: true },
          { approach: "other", tradeoff: "worse", real: false, failsAt: 1 },
        ],
        files: ["third.c"],
        evidence: "code only",
      },
      {
        id: "D4",
        title: "Fourth title",
        problem: "Fourth text",
        given: "given",
        constraints: [{ text: "Fourth constraint", breaks: "breaks" }],
        decision: { technique: "fourth technique", definition: "def", inThisCode: "code" },
        options: [
          { approach: "real", tradeoff: "good", real: true },
          { approach: "other", tradeoff: "worse", real: false, failsAt: 1 },
        ],
        files: ["fourth.c"],
        evidence: "code only",
      },
      {
        id: "D5",
        title: "Fifth title",
        problem: "Fifth text",
        given: "given",
        constraints: [{ text: "Fifth constraint", breaks: "breaks" }],
        decision: { technique: "fifth technique", definition: "def", inThisCode: "code" },
        options: [
          { approach: "real", tradeoff: "good", real: true },
          { approach: "other", tradeoff: "worse", real: false, failsAt: 1 },
        ],
        files: ["fifth.c"],
        evidence: "code only",
      },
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
  const controller = new AbortController();
  await activate({
    manifest: { id: "rederive-lh", version: "0.3.3" },
    directory,
    dataDirectory,
    signal: controller.signal,
    cleanup: () => {},
    events: { emit: () => {}, on: () => () => {} },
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
  const getPanel = (input: unknown = { chatId: "c1" }) =>
    Promise.resolve(handlers.get(OPERATIONS.getPanel)!(input)) as Promise<any>;
  return { getPanel, dataDirectory, directory };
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
  assert.deepEqual((await two.getPanel()).constraints, ["Visible constraint one", "Hidden constraint two"]);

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
  const { getPanel } = await setup({ messages: [cardMessage(BUILT_MS + 1000, "D1", 1)] });
  const result = await getPanel();
  assert.deepEqual(Object.keys(result).sort(), ["constraints", "problem", "repoName"]);
  assert.deepEqual(Object.keys(result.problem).sort(), ["text", "title"]);
  assert.deepEqual(result.constraints, ["Visible constraint one"]);
  const text = JSON.stringify(result);
  for (const secret of [
    "SECRET_ROOT_PROBLEM", "SECRET_TECHNIQUE", "SECRET_DEFINITION", "SECRET_IN_CODE", "SECRET_GIVEN",
    "SECRET_REAL_OPTION", "SECRET_OTHER_OPTION", "SECRET_TRADE", "SECRET_FILE", "SECRET_EVIDENCE",
    "SECRET_BREAK_ONE", "SECRET_BREAK_TWO", "Hidden constraint two", "SECRET_LATER_TITLE", "SECRET_LATER_TEXT",
    "Second title", "Third constraint", "rootProblem", "decision", "options", "evidence", "files",
  ]) {
    assert.equal(text.includes(secret), false, `result leaked ${secret}`);
  }
});
