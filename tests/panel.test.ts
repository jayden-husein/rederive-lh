// Ticket #7: the Rederive panel's backend operation, driven the way the frontend calls it
// (registered ops through a fake host context), with a saved chat, map and log.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import type { PluginBackendContext, PluginTaskSnapshot } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { OPERATIONS, PANEL_REFRESH_TOPIC } from "../src/names.ts";
import { repoId } from "../src/repo.ts";
import { removeDir, succeededTask, tempDir } from "./helpers.ts";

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
const ROOT_TITLE = "Find pages by a word";
const ROOT = { title: ROOT_TITLE, state: "root", popup: { kind: "text", text: "SECRET_ROOT_PROBLEM" }, cardIds: [] };

const textPopup = (text: string) => ({ kind: "text" as const, text });
const detailsPopup = (n: number, problem: string, files?: string[]) => ({
  kind: "details" as const,
  problem,
  technique: `SECRET_D${n}_TECHNIQUE`,
  definition: `SECRET_D${n}_DEFINITION`,
  inThisCode: `SECRET_D${n}_IN_CODE`,
  files: files ?? [`SECRET_D${n}_FILE.c`],
});
const currentBox = (title: string, scene: string, cardIds: string[] = []) => ({ title, state: "current", popup: textPopup(scene), cardIds });
const skippedBox = (title: string, scene: string, cardIds: string[] = []) => ({ title, state: "skipped", popup: textPopup(scene), cardIds });
const doneBox = (
  title: string,
  state: "finished" | "explained" | "current",
  n: number,
  problem: string,
  files?: string[],
  cardIds: string[] = [],
) => ({
  title,
  state,
  popup: detailsPopup(n, problem, files),
  cardIds,
});

/** A finished map where every hidden field of every problem has its own unique text. */
function hiddenMap() {
  const secret = (n: number, field: string) => `SECRET_D${n}_${field}`;
  const decision = (n: number, visible?: { title: string; problem: string; scene: string; constraint: string }) => ({
    id: `D${n}`,
    title: visible?.title ?? secret(n, "TITLE"),
    problem: visible?.problem ?? secret(n, "PROBLEM"),
    scene: visible?.scene ?? secret(n, "SCENE"),
    question: secret(n, "QUESTION"),
    backgroundIdeas: [{ name: secret(n, "IDEA_NAME"), explanation: secret(n, "IDEA_LINE") }],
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
    rootTitle: ROOT_TITLE,
    rootProblem: "SECRET_ROOT_PROBLEM",
    decisions: [
      decision(1, { title: "Problem title one", problem: "Problem text one", scene: "Scene one", constraint: "Visible constraint one" }),
      decision(2, { title: "Second title", problem: "Second text", scene: "Second scene", constraint: "Second constraint" }),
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

function questionIdOf(card: Record<string, unknown>): string {
  return (card.lhQuestions as Record<string, { questionId: string }>)["0"]!.questionId;
}

function answerResult(
  timestamp: number,
  toolName: string,
  questionId: string | undefined,
  details: unknown,
  overrides: Record<string, unknown> = {},
) {
  nextMessageId++;
  const detailRecord = typeof details === "object" && details !== null ? (details as Record<string, unknown>) : null;
  const merged = detailRecord && questionId !== undefined ? { ...detailRecord, questionId } : details;
  return {
    id: `m-${nextMessageId}`,
    role: "toolResult",
    toolName,
    details: merged,
    isError: false,
    timestamp,
    ...overrides,
  };
}

function answeredDetails(answer: unknown, extra: Record<string, unknown> = {}) {
  return {
    kind: "plugin-question",
    questionId: "q",
    answer,
    answeredAt: "2026-11-20T10:01:00.000Z",
    ...extra,
  };
}

function graded(verdict: "holds" | "partly" | "breaks", failedAt: number | null, constraint: string | null) {
  return { result: { verdict, failedAt, constraint, gradedBy: "model" } };
}

function doneSection(id: string, title: string, extra: string[] = []) {
  return [
    `## ${id}. ${title}`,
    "struggled with: s",
    "found on their own: f",
    "did well: w",
    "did ok: o",
    ...extra,
    "",
  ].join("\n");
}

function skipSection(id: string, title: string) {
  return `## ${id}. ${title}\nskipped\n`;
}

interface SetupOptions {
  record?: unknown;
  messages?: unknown[];
  repoChangedAt?: string;
  noRepo?: boolean;
  map?: ReturnType<typeof hiddenMap> | null;
  tasks?: PluginTaskSnapshot[];
  log?: string;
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
  if (options.log !== undefined) {
    mkdirSync(join(dataDirectory, "repos", REPO.id), { recursive: true });
    writeFileSync(join(dataDirectory, "repos", REPO.id, "log.md"), options.log);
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
  assert.deepEqual(await getPanel(), { repoName: null, problem: null, constraints: [], attempts: [], trail: [] });
});

test("the operation validates the chat id", async () => {
  const { getPanel } = await setup();
  await assert.rejects(getPanel({}), /chat id is required/i);
  await assert.rejects(getPanel({ chatId: "" }), /chat id is required/i);
});

test("background ideas load by chat and Problem, and only return that Problem's ideas", async () => {
  const { call } = await setup();
  const getIdeas = (input: unknown) => call(OPERATIONS.getBackgroundIdeas, input) as Promise<any>;
  await assert.rejects(getIdeas({}), /chat id is required/i);
  assert.deepEqual(await getIdeas({ chatId: "c1", problemId: 42 }), []);

  const d1 = await getIdeas({ chatId: "c1", problemId: "D1" });
  assert.deepEqual(d1, [{ name: "SECRET_D1_IDEA_NAME", explanation: "SECRET_D1_IDEA_LINE" }]);
  assert.deepEqual(Object.keys(d1[0]!).sort(), ["explanation", "name"]);
  assert.deepEqual(await getIdeas({ chatId: "c1", problemId: "D2" }), [
    { name: "SECRET_D2_IDEA_NAME", explanation: "SECRET_D2_IDEA_LINE" },
  ]);

  // An unknown Problem, and an older map with no ideas, return nothing.
  assert.deepEqual(await getIdeas({ chatId: "c1", problemId: "D9" }), []);
  const old = hiddenMap();
  for (const d of old.decisions) Reflect.deleteProperty(d, "backgroundIdeas");
  const oldSetup = await setup({ map: old as ReturnType<typeof hiddenMap> });
  assert.deepEqual((await oldSetup.call(OPERATIONS.getBackgroundIdeas, { chatId: "c1", problemId: "D1" })) as unknown, []);

  // No hidden map text beyond the requested Problem's ideas is returned.
  const text = JSON.stringify(d1);
  for (const secret of [
    "SECRET_D1_TECHNIQUE", "SECRET_D1_DEFINITION", "SECRET_D1_IN_CODE", "SECRET_D1_PROBLEM", "SECRET_D1_QUESTION",
    "SECRET_D1_GIVEN", "SECRET_D1_CONSTRAINT", "SECRET_D1_OPTION", "SECRET_D1_TRADE", "SECRET_D1_EVIDENCE",
    "SECRET_D1_FILE", "SECRET_ROOT_PROBLEM", "SECRET_D2_IDEA_NAME", "SECRET_D2_IDEA_LINE", "SECRET_D2_TECHNIQUE",
  ]) {
    assert.equal(text.includes(secret), false, `background ideas leaked ${secret}`);
  }
});

test("background ideas are empty with no repo, no map, or a build in progress", async () => {
  const input = { chatId: "c1", problemId: "D1" };
  const noRepo = await setup({ noRepo: true });
  assert.deepEqual((await noRepo.call(OPERATIONS.getBackgroundIdeas, input)) as unknown, []);

  const noMap = await setup({ map: null });
  assert.deepEqual((await noMap.call(OPERATIONS.getBackgroundIdeas, input)) as unknown, []);

  const running = {
    version: 1, id: "build-running", definitionId: "build-map", status: "running", requestId: "x",
    input: { repoId: REPO.id, repoName: "tiny", repoPath: "unused", builtFrom: "abc1234" },
    prompt: "", model: { provider: "p", id: "m" }, purpose: "background", maxTurns: 30,
    createdAt: BUILT_AT, updatedAt: BUILT_AT, messages: [], turns: 0,
  } as unknown as PluginTaskSnapshot;
  const building = await setup({ tasks: [running] });
  assert.deepEqual((await building.call(OPERATIONS.getBackgroundIdeas, input)) as unknown, []);
});

test("blank or malformed background ideas in a stored map are left out", async () => {
  const map = hiddenMap();
  Reflect.set(map.decisions[0]!, "backgroundIdeas", [
    { name: "", explanation: "Blank name." },
    { name: "   ", explanation: "Blank name." },
    { name: "Keep", explanation: "   " },
    null,
    { name: 42, explanation: "Wrong type." },
    "not an object",
    { name: "First", explanation: "First valid line." },
    { name: "Second", explanation: "Second valid line." },
    { name: "Third", explanation: "Third valid line." },
    { name: "Fourth", explanation: "Over the limit." },
  ]);
  const { call } = await setup({ map });
  assert.deepEqual(await call(OPERATIONS.getBackgroundIdeas, { chatId: "c1", problemId: "D1" }), [
    { name: "First", explanation: "First valid line." },
    { name: "Second", explanation: "Second valid line." },
    { name: "Third", explanation: "Third valid line." },
  ]);
});

test("a posed card makes its problem current, whether answered or not, and loading it does not", async () => {
  const loaded = await setup({
    messages: [toolResult(BUILT_MS + 1000, "rederive_next_problem", { id: "D1", state: "loaded", revisit: false })],
  });
  assert.deepEqual(await loaded.getPanel(), { repoName: "tiny", problem: null, constraints: [], attempts: [], trail: [] });

  const posedCard = cardMessage(BUILT_MS + 1000, "D1", 1);
  const posed = await setup({ messages: [posedCard] });
  assert.deepEqual(await posed.getPanel(), {
    repoName: "tiny",
    problem: { title: "Problem title one", text: "Scene one" },
    constraints: ["Visible constraint one"],
    attempts: [],
    trail: [ROOT, currentBox("Problem title one", "Scene one", [questionIdOf(posedCard)])],
  });

  const answeredCard = cardMessage(BUILT_MS + 1000, "D1", 1);
  const answered = await setup({ messages: [answeredCard, oldAnswer(BUILT_MS + 2000)] });
  assert.deepEqual(await answered.getPanel(), {
    repoName: "tiny",
    problem: { title: "Problem title one", text: "Scene one" },
    constraints: ["Visible constraint one"],
    attempts: [],
    trail: [ROOT, currentBox("Problem title one", "Scene one", [questionIdOf(answeredCard)])],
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
  const nextCard = cardMessage(BUILT_MS + 2000, "D2", 1);
  const next = await setup({
    messages: [
      cardMessage(BUILT_MS + 1000, "D1", 2),
      nextCard,
    ],
  });
  assert.deepEqual(await next.getPanel(), {
    repoName: "tiny",
    problem: { title: "Second title", text: "Second scene" },
    constraints: ["Second constraint"],
    attempts: [],
    trail: [ROOT, currentBox("Second title", "Second scene", [questionIdOf(nextCard)])],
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
    assert.deepEqual(await getPanel(), { repoName: "tiny", problem: null, constraints: [], attempts: [], trail: [] }, toolName);
  }

  // The next card brings a problem back.
  const again = await setup({
    messages: [
      cardMessage(BUILT_MS + 1000, "D1", 1),
      toolResult(BUILT_MS + 2000, "rederive_log_problem", { id: "D1", skipped: false, nextProblemId: "D2" }),
      cardMessage(BUILT_MS + 3000, "D2", 1),
    ],
  });
  assert.deepEqual((await again.getPanel()).problem, { title: "Second title", text: "Second scene" });

  // A log result for a different problem leaves the current one alone.
  const other = await setup({
    messages: [
      cardMessage(BUILT_MS + 1000, "D2", 1),
      toolResult(BUILT_MS + 2000, "rederive_log_problem", { id: "D1", skipped: false, nextProblemId: "D3" }),
    ],
  });
  assert.deepEqual((await other.getPanel()).problem, { title: "Second title", text: "Second scene" });
});

test("cards from before the current map was built are ignored", async () => {
  const { getPanel } = await setup({
    messages: [
      cardMessage(BUILT_MS - 5000, "D1", 1),
      toolResult(BUILT_MS - 4000, "rederive_log_problem", { id: "D1", skipped: false, nextProblemId: "D2" }),
    ],
  });
  assert.deepEqual(await getPanel(), { repoName: "tiny", problem: null, constraints: [], attempts: [], trail: [] });

  const fresh = await setup({ messages: [cardMessage(BUILT_MS + 1000, "D1", 1)] });
  assert.deepEqual((await fresh.getPanel()).problem, { title: "Problem title one", text: "Scene one" });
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
  assert.deepEqual(await getPanel(), { repoName: "tiny", problem: null, constraints: [], attempts: [], trail: [] });

  const after = await setup({
    repoChangedAt: switchedAt,
    messages: [cardMessage(switchedMs + 1000, "D1", 1)],
  });
  assert.deepEqual((await after.getPanel()).problem, { title: "Problem title one", text: "Scene one" });

  // Existing sessions.json without the repo-change time still loads and cards after the map count.
  const old = await setup({ messages: [cardMessage(BUILT_MS + 1000, "D1", 1)] });
  assert.deepEqual((await old.getPanel()).problem, { title: "Problem title one", text: "Scene one" });
});

test("while a map is being built or missing, and with no repo, nothing shows and both lists stay empty", async () => {
  const running = {
    version: 1, id: "build-running", definitionId: "build-map", status: "running", requestId: "x",
    input: { repoId: REPO.id, repoName: "tiny", repoPath: "unused", builtFrom: "abc1234" },
    prompt: "", model: { provider: "p", id: "m" }, purpose: "background", maxTurns: 30,
    createdAt: BUILT_AT, updatedAt: BUILT_AT, messages: [], turns: 0,
  } as unknown as PluginTaskSnapshot;
  const log = doneSection("D1", "Problem title one") + "\n" + skipSection("D2", "Second title");
  const { getPanel } = await setup({
    tasks: [running],
    messages: [cardMessage(BUILT_MS + 1000, "D1", 1)],
    log,
  });
  assert.deepEqual(await getPanel(), { repoName: "tiny", problem: null, constraints: [], attempts: [], trail: [] });

  const noMap = await setup({ map: null, messages: [cardMessage(BUILT_MS + 1000, "D1", 1)], log });
  assert.deepEqual(await noMap.getPanel(), { repoName: "tiny", problem: null, constraints: [], attempts: [], trail: [] });

  const noRepo = await setup({ noRepo: true, log });
  assert.deepEqual(await noRepo.getPanel(), { repoName: null, problem: null, constraints: [], attempts: [], trail: [] });
});

test("the Trail lists every finished problem from the repo log, earlier chats included, in latest-entry order after the root", async () => {
  const log = doneSection("D2", "Second title") + "\n" + doneSection("D1", "Problem title one");
  const { getPanel } = await setup({ log, messages: [] });
  const result = await getPanel();
  assert.deepEqual(result.trail, [
    ROOT,
    doneBox("Second title", "finished", 2, "Second text"),
    doneBox("Problem title one", "finished", 1, "Problem text one"),
  ]);
});

test("a finished or skipped Problem sits where its latest log entry puts it", async () => {
  const log =
    skipSection("D1", "Problem title one") + "\n" +
    doneSection("D2", "Second title") + "\n" +
    skipSection("D3", "SECRET_D3_TITLE") + "\n" +
    doneSection("D1", "Problem title one");
  const { getPanel } = await setup({ log });
  assert.deepEqual((await getPanel()).trail, [
    ROOT,
    doneBox("Second title", "finished", 2, "Second text"),
    skippedBox("SECRET_D3_TITLE", "SECRET_D3_SCENE"),
    doneBox("Problem title one", "finished", 1, "Problem text one"),
  ]);
});

test("re-skipping a Problem moves it to the end of the Trail", async () => {
  const log =
    skipSection("D1", "Problem title one") + "\n" +
    skipSection("D2", "Second title") + "\n" +
    skipSection("D1", "Problem title one");
  const { getPanel } = await setup({ log });
  assert.deepEqual((await getPanel()).trail, [
    ROOT,
    skippedBox("Second title", "Second scene"),
    skippedBox("Problem title one", "Scene one"),
  ]);
});

test("a rebuild with keepProgress keeps matching log entries on the Trail", async () => {
  const built = hiddenMap();
  const task = succeededTask("t2", REPO.id, "2026-11-21T10:00:00.000Z", {
    rootTitle: "Rebuilt root",
    rootProblem: built.rootProblem,
    decisions: built.decisions,
  });
  const keepTask = {
    ...task,
    input: { ...(task.input as Record<string, unknown>), keepProgress: true },
  } as PluginTaskSnapshot;
  const log =
    doneSection("D1", "Problem title one", ["how: explained to them, not derived"]) + "\n" +
    skipSection("D2", "Second title");
  const { getPanel } = await setup({ tasks: [keepTask], log, messages: [] });
  assert.deepEqual((await getPanel()).trail, [
    { title: "Rebuilt root", state: "root", popup: textPopup("SECRET_ROOT_PROBLEM"), cardIds: [] },
    doneBox("Problem title one", "explained", 1, "Problem text one"),
    skippedBox("Second title", "Second scene"),
  ]);
});

test("a repo switch follows the new repo's log and not both repos' Trails", async () => {
  const { getPanel, call, dataDirectory } = await setup({ log: doneSection("D1", "Problem title one") });
  assert.deepEqual((await getPanel()).trail, [ROOT, doneBox("Problem title one", "finished", 1, "Problem text one")]);

  const other = temp("other-repo");
  const rid = repoId({ kind: "local", path: other });
  const otherMap = hiddenMap();
  const repoDir = join(dataDirectory, "repos", rid);
  mkdirSync(repoDir, { recursive: true });
  writeFileSync(join(repoDir, "map.json"), JSON.stringify({
    ...otherMap,
    rootTitle: "Other root title",
    decisions: otherMap.decisions.map((d, i) => ({ ...d, title: `Other problem ${i + 1}` })),
  }));
  writeFileSync(join(repoDir, "log.md"), doneSection("D2", "Other problem 2"));
  await call(OPERATIONS.startRederive, { chatId: "c1", source: other });
  const switched = await getPanel();
  assert.deepEqual(switched.trail, [
    { title: "Other root title", state: "root", popup: textPopup("SECRET_ROOT_PROBLEM"), cardIds: [] },
    doneBox("Other problem 2", "finished", 2, "Second text"),
  ]);
  const text = JSON.stringify(switched);
  assert.equal(text.includes("Problem title one"), false);
  assert.equal(text.includes(ROOT_TITLE), false);
});

test("the Trail stays empty before the first Problem opens and after a fresh rebuild", async () => {
  const before = await setup({ messages: [] });
  const beforeResult = await before.getPanel();
  assert.deepEqual(beforeResult.trail, []);
  const beforeText = JSON.stringify(beforeResult);
  assert.equal(beforeText.includes(ROOT_TITLE), false, "the root title is not shown before the first Problem opens");
  assert.equal(beforeText.includes("SECRET_ROOT_PROBLEM"), false, "the root popup text is not returned while the Trail is empty");
  assert.equal(beforeText.includes("SECRET_D"), false, "no untouched Problem title is returned");

  const freshBuild = succeededTask("t2", REPO.id, "2026-11-21T10:00:00.000Z");
  const fresh = await setup({ log: doneSection("D1", "Problem title one"), tasks: [freshBuild] });
  assert.deepEqual((await fresh.getPanel()).trail, []);
});

test("a Problem opened and left without being logged or skipped is not on the Trail until it opens again", async () => {
  const leftCards = [cardMessage(BUILT_MS + 1000, "D1", 1), cardMessage(BUILT_MS + 2000, "D2", 1)];
  const left = await setup({ messages: leftCards });
  assert.deepEqual(
    (await left.getPanel()).trail,
    [ROOT, currentBox("Second title", "Second scene", [questionIdOf(leftCards[1]!)])],
  );

  const againCards = [
    cardMessage(BUILT_MS + 1000, "D1", 1),
    cardMessage(BUILT_MS + 2000, "D2", 1),
    cardMessage(BUILT_MS + 3000, "D1", 1),
  ];
  const again = await setup({ messages: againCards });
  assert.deepEqual(
    (await again.getPanel()).trail,
    [ROOT, currentBox("Problem title one", "Scene one", [questionIdOf(againCards[0]!), questionIdOf(againCards[2]!)])],
  );
});

test("a stored map without a root title still loads and its root box says The root problem", async () => {
  const oldMap = hiddenMap() as { rootTitle?: string };
  delete oldMap.rootTitle;
  const { getPanel } = await setup({
    map: oldMap as ReturnType<typeof hiddenMap>,
    log: doneSection("D1", "Problem title one"),
  });
  assert.deepEqual((await getPanel()).trail, [
    { title: "The root problem", state: "root", popup: textPopup("SECRET_ROOT_PROBLEM"), cardIds: [] },
    doneBox("Problem title one", "finished", 1, "Problem text one"),
  ]);
});

test("log entries whose ids are not in the map are left out of the Trail", async () => {
  const log =
    doneSection("D9", "Unknown done") + "\n" +
    skipSection("D8", "Unknown skipped") + "\n" +
    doneSection("D1", "Problem title one") + "\n" +
    skipSection("D2", "Second title");
  const { getPanel } = await setup({ log });
  const result = await getPanel();
  assert.deepEqual(result.trail, [
    ROOT,
    doneBox("Problem title one", "finished", 1, "Problem text one"),
    skippedBox("Second title", "Second scene"),
  ]);
  assert.equal(JSON.stringify(result).includes("Unknown"), false);
});

test("explained problems are marked, and notes that only contain the wording are not", async () => {
  const log =
    doneSection("D1", "Problem title one", ["how: explained to them, not derived"]) + "\n" +
    doneSection("D2", "Second title", ["did ok: how: explained to them, not derived"]);
  const { getPanel } = await setup({ log });
  assert.deepEqual((await getPanel()).trail, [
    ROOT,
    doneBox("Problem title one", "explained", 1, "Problem text one"),
    doneBox("Second title", "finished", 2, "Second text"),
  ]);
});

test("logs from earlier versions and logs with Windows line endings read correctly", async () => {
  const oldLog = ["## D2. Second title", "struggled with: s", "found on their own: f", "did well: w", "did ok: o", ""].join("\n");
  const old = await setup({ log: oldLog });
  const oldResult = await old.getPanel();
  assert.deepEqual(oldResult.trail, [ROOT, doneBox("Second title", "finished", 2, "Second text")]);

  const crlfLog = [
    "## D1. Problem title one",
    "struggled with: s",
    "found on their own: f",
    "did well: w",
    "did ok: o",
    "how: explained to them, not derived",
    "confidence: 90% on the last answer",
    "",
    "## D2. Second title",
    "skipped",
    "",
  ].join("\r\n");
  const crlf = await setup({ log: crlfLog });
  const crlfResult = await crlf.getPanel();
  assert.deepEqual(crlfResult.trail, [
    ROOT,
    doneBox("Problem title one", "explained", 1, "Problem text one"),
    skippedBox("Second title", "Second scene"),
  ]);
});

test("a skipped problem on the Trail moves to the end when it comes back; a finished one run again keeps its place as current", async () => {
  const skippedLog = skipSection("D1", "Problem title one") + "\n" + skipSection("D2", "Second title");
  const skipped = await setup({ log: skippedLog });
  assert.deepEqual((await skipped.getPanel()).trail, [
    ROOT,
    skippedBox("Problem title one", "Scene one"),
    skippedBox("Second title", "Second scene"),
  ]);

  const currentCard = cardMessage(BUILT_MS + 1000, "D1", 1);
  const current = await setup({ log: skippedLog, messages: [currentCard] });
  const currentResult = await current.getPanel();
  assert.equal(currentResult.problem?.title, "Problem title one");
  assert.deepEqual(currentResult.trail, [
    ROOT,
    skippedBox("Second title", "Second scene"),
    currentBox("Problem title one", "Scene one", [questionIdOf(currentCard)]),
  ]);

  const finished = await setup({ log: skippedLog + "\n" + doneSection("D1", "Problem title one") });
  const finishedResult = await finished.getPanel();
  assert.deepEqual(finishedResult.trail, [
    ROOT,
    skippedBox("Second title", "Second scene"),
    doneBox("Problem title one", "finished", 1, "Problem text one"),
  ]);

  const rerunCard = cardMessage(BUILT_MS + 1000, "D1", 1);
  const rerun = await setup({
    log: doneSection("D1", "Problem title one") + "\n" + doneSection("D2", "Second title"),
    messages: [rerunCard],
  });
  const rerunResult = await rerun.getPanel();
  assert.equal(rerunResult.problem?.title, "Problem title one");
  assert.deepEqual(rerunResult.trail, [
    ROOT,
    doneBox("Problem title one", "current", 1, "Problem text one", undefined, [questionIdOf(rerunCard)]),
    doneBox("Second title", "finished", 2, "Second text"),
  ]);
});

test("a map rebuilt after the repo was opened uses the later map build time", async () => {
  const openedAt = "2026-11-20T09:00:00.000Z";
  const openedMs = Date.parse(openedAt);
  const stale = await setup({
    repoChangedAt: openedAt,
    messages: [cardMessage(openedMs + 1000, "D1", 1)],
  });
  assert.deepEqual(await stale.getPanel(), { repoName: "tiny", problem: null, constraints: [], attempts: [], trail: [] });

  const fresh = await setup({
    repoChangedAt: openedAt,
    messages: [cardMessage(BUILT_MS + 1000, "D1", 1)],
  });
  assert.equal((await fresh.getPanel()).problem?.title, "Problem title one");
});

test("a first card with constraintsGiven 0 shows the problem and no constraints", async () => {
  const card = cardMessage(BUILT_MS + 1000, "D1", 0);
  const { getPanel } = await setup({ messages: [card] });
  assert.deepEqual(await getPanel(), {
    repoName: "tiny",
    problem: { title: "Problem title one", text: "Scene one" },
    constraints: [],
    attempts: [],
    trail: [ROOT, currentBox("Problem title one", "Scene one", [questionIdOf(card)])],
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
    problem: { title: "Problem title one", text: "Scene one" },
    constraints: ["Visible constraint one"],
    attempts: [],
    trail: [ROOT, currentBox("Problem title one", "Scene one", [questionIdOf(pick)])],
  });
});

test("a skipped problem that comes back starts its constraints again", async () => {
  const before = cardMessage(BUILT_MS + 1000, "D1", 2);
  const after = cardMessage(BUILT_MS + 3000, "D1", 1);
  const { getPanel } = await setup({
    messages: [
      before,
      toolResult(BUILT_MS + 2000, "rederive_skip_problem", { id: "D1", skipped: true, nextProblemId: "D2" }),
      after,
    ],
  });
  assert.deepEqual(await getPanel(), {
    repoName: "tiny",
    problem: { title: "Problem title one", text: "Scene one" },
    constraints: ["Visible constraint one"],
    attempts: [],
    trail: [ROOT, currentBox("Problem title one", "Scene one", [questionIdOf(before), questionIdOf(after)])],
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
    problem: { title: "Problem title one", text: "Scene one" },
    constraints: ["Visible constraint one"],
    attempts: [],
    trail: [ROOT, currentBox("Problem title one", "Scene one", [questionIdOf(good)])],
  });

  for (const record of [null, { messages: "not an array" }, 42]) {
    const bad = await setup({ record });
    assert.deepEqual(await bad.getPanel(), { repoName: "tiny", problem: null, constraints: [], attempts: [], trail: [] });
  }
});

test("a graded design answer becomes an attempt with the answered card's verdict, detail and confidence", async () => {
  const card = cardMessage(BUILT_MS + 1000, "D1", 1);
  const id = questionIdOf(card);
  const answer = answerResult(
    BUILT_MS + 2000,
    "rederive_ask_design",
    id,
    answeredDetails(
      { design: "keep a list of pages", confidence: 90 },
      { grading: graded("breaks", 1, "Visible constraint one") },
    ),
  );
  const { getPanel } = await setup({ messages: [card, answer] });
  assert.deepEqual((await getPanel()).attempts, [{
    id,
    text: "keep a list of pages",
    letter: null,
    grade: { badge: "Breaks · 90% sure", tone: "bad", detail: "Breaks on: Visible constraint one" },
  }]);
});

test("an ungraded attempt reads Not graded", async () => {
  const card = cardMessage(BUILT_MS + 1000, "D1", 1);
  const id = questionIdOf(card);
  const answer = answerResult(
    BUILT_MS + 2000,
    "rederive_ask_design",
    id,
    answeredDetails(
      { design: "a queue", confidence: 30 },
      { grading: { error: "No cheap model is configured." } },
    ),
  );
  const { getPanel } = await setup({ messages: [card, answer] });
  assert.deepEqual((await getPanel()).attempts[0]!.grade, { badge: "Not graded · 30% sure", tone: "none", detail: null });
});

test("an attempt saved without a confidence has no confidence text", async () => {
  const card = cardMessage(BUILT_MS + 1000, "D1", 1);
  const id = questionIdOf(card);
  const answer = answerResult(
    BUILT_MS + 2000,
    "rederive_ask_design",
    id,
    answeredDetails({ design: "a queue" }, { grading: graded("holds", null, null) }),
  );
  const { getPanel } = await setup({ messages: [card, answer] });
  assert.deepEqual((await getPanel()).attempts[0], {
    id,
    text: "a queue",
    letter: null,
    grade: { badge: "Holds up so far", tone: "good", detail: null },
  });
});

test("a pick attempt shows the picked option's letter and text from its card", async () => {
  const card = cardMessage(BUILT_MS + 1000, "D1", 1, {
    typeId: "rederive-pick",
    questionId: "q-pick",
    input: {
      question: "Pick one",
      payload: {
        problemId: "D1",
        constraintsGiven: 1,
        options: [
          { letter: "A", text: "one big table" },
          { letter: "B", text: "a table per word" },
        ],
      },
    },
    occurrence: { messageId: "m-pick", contentIndex: 0, toolCallId: "t-pick", toolName: "rederive_ask_pick" },
  });
  const answer = answerResult(
    BUILT_MS + 2000,
    "rederive_ask_pick",
    "q-pick",
    answeredDetails({ choice: "B", confidence: 70 }, { grading: graded("holds", null, null) }),
  );
  const { getPanel } = await setup({ messages: [card, answer] });
  assert.deepEqual((await getPanel()).attempts, [{
    id: "q-pick",
    text: "a table per word",
    letter: "B",
    grade: { badge: "Holds up so far · 70% sure", tone: "good", detail: null },
  }]);
});

test("a Help request on either card is listed as Asked for help with no grade or confidence", async () => {
  for (const kind of ["design", "pick"] as const) {
    const card = kind === "pick"
      ? cardMessage(BUILT_MS + 1000, "D1", 1, {
          contractVersion: 3,
          typeId: "rederive-pick",
          input: {
            question: "Pick one",
            payload: {
              problemId: "D1",
              constraintsGiven: 1,
              options: [{ letter: "A", text: "one big table" }, { letter: "B", text: "a table per word" }],
            },
          },
        })
      : cardMessage(BUILT_MS + 1000, "D1", 1, { contractVersion: 3 });
    const id = questionIdOf(card);
    const answer = answerResult(
      BUILT_MS + 2000,
      kind === "pick" ? "rederive_ask_pick" : "rederive_ask_design",
      id,
      answeredDetails({ help: true }, { grading: { result: { help: true } } }),
    );
    const { getPanel } = await setup({ messages: [card, answer] });
    assert.deepEqual((await getPanel()).attempts, [{
      id,
      text: "",
      letter: null,
      grade: { badge: "Asked for help", tone: "none", detail: null },
    }], kind);
  }
});

test("the panel keeps the old solve wording for cards before version 3 and says answer on new cards", async () => {
  const attempt = async (contractVersion: number) => {
    const card = cardMessage(BUILT_MS + 1000, "D1", 1, { contractVersion });
    const answer = answerResult(
      BUILT_MS + 2000,
      "rederive_ask_design",
      questionIdOf(card),
      answeredDetails({ design: "a queue", confidence: 50 }, { grading: graded("breaks", 0, null) }),
    );
    const { getPanel } = await setup({ messages: [card, answer] });
    return (await getPanel()).attempts[0].grade;
  };
  assert.equal((await attempt(2)).detail, "Doesn't solve the problem yet.");
  assert.equal((await attempt(3)).detail, "Doesn't answer the question yet.");
});

test("a closed or unanswered card is not an attempt", async () => {
  const closed = cardMessage(BUILT_MS + 1000, "D1", 1);
  const closedId = questionIdOf(closed);
  const unanswered = cardMessage(BUILT_MS + 3000, "D1", 1);
  const dismissed = answerResult(BUILT_MS + 2000, "rederive_ask_design", closedId, {
    kind: "plugin-question-cancelled",
    questionId: "q",
    reason: "dismissed",
  });
  const { getPanel } = await setup({ messages: [closed, dismissed, unanswered] });
  assert.deepEqual(await getPanel(), {
    repoName: "tiny",
    problem: { title: "Problem title one", text: "Scene one" },
    constraints: ["Visible constraint one"],
    attempts: [],
    trail: [ROOT, currentBox("Problem title one", "Scene one", [closedId, questionIdOf(unanswered)])],
  });
});

test("attempts are listed newest first", async () => {
  const first = cardMessage(BUILT_MS + 1000, "D1", 1);
  const second = cardMessage(BUILT_MS + 3000, "D1", 1);
  const { getPanel } = await setup({
    messages: [
      first,
      answerResult(BUILT_MS + 2000, "rederive_ask_design", questionIdOf(first), answeredDetails({ design: "first attempt" })),
      second,
      answerResult(BUILT_MS + 4000, "rederive_ask_design", questionIdOf(second), answeredDetails({ design: "second attempt" })),
    ],
  });
  const attempts = (await getPanel()).attempts;
  assert.deepEqual(attempts.map((attempt: { text: string }) => attempt.text), ["second attempt", "first attempt"]);
  assert.deepEqual(attempts.map((attempt: { id: string }) => attempt.id), [questionIdOf(second), questionIdOf(first)]);
});

test("logging or skipping the current problem clears its attempts", async () => {
  for (const toolName of ["rederive_log_problem", "rederive_skip_problem"]) {
    const card = cardMessage(BUILT_MS + 1000, "D1", 1);
    const answer = answerResult(BUILT_MS + 2000, "rederive_ask_design", questionIdOf(card), answeredDetails({ design: "an attempt" }));
    const log = toolResult(BUILT_MS + 3000, toolName, { id: "D1", skipped: toolName === "rederive_skip_problem", nextProblemId: "D2" });
    const { getPanel } = await setup({ messages: [card, answer, log] });
    assert.deepEqual(await getPanel(), { repoName: "tiny", problem: null, constraints: [], attempts: [], trail: [] }, toolName);
  }
});

test("a skipped problem that comes back, or a problem run again, starts with no attempts", async () => {
  const first = cardMessage(BUILT_MS + 1000, "D1", 1);
  const skipped = await setup({
    messages: [
      first,
      answerResult(BUILT_MS + 2000, "rederive_ask_design", questionIdOf(first), answeredDetails({ design: "old attempt" })),
      toolResult(BUILT_MS + 3000, "rederive_skip_problem", { id: "D1", skipped: true, nextProblemId: "D2" }),
      cardMessage(BUILT_MS + 4000, "D1", 1),
    ],
  });
  assert.deepEqual((await skipped.getPanel()).attempts, []);

  const runAgain = await setup({
    messages: [
      first,
      answerResult(BUILT_MS + 2000, "rederive_ask_design", questionIdOf(first), answeredDetails({ design: "old attempt" })),
      cardMessage(BUILT_MS + 3000, "D2", 1),
      cardMessage(BUILT_MS + 4000, "D1", 1),
    ],
  });
  assert.deepEqual((await runAgain.getPanel()).attempts, []);
});

test("attempts from before the current map or repo switch never show", async () => {
  const oldMapCard = cardMessage(BUILT_MS - 5000, "D1", 1);
  const oldMapAnswer = answerResult(
    BUILT_MS - 4000,
    "rederive_ask_design",
    questionIdOf(oldMapCard),
    answeredDetails({ design: "old map attempt" }, { grading: graded("holds", null, null) }),
  );
  const beforeMap = await setup({
    messages: [oldMapCard, oldMapAnswer, cardMessage(BUILT_MS + 1000, "D1", 1)],
  });
  assert.deepEqual((await beforeMap.getPanel()).attempts, []);

  const switchedAt = "2026-11-21T10:00:00.000Z";
  const switchedMs = Date.parse(switchedAt);
  const oldRepoCard = cardMessage(BUILT_MS + 1000, "D1", 1);
  const oldRepoAnswer = answerResult(
    BUILT_MS + 2000,
    "rederive_ask_design",
    questionIdOf(oldRepoCard),
    answeredDetails({ design: "old repo attempt" }, { grading: graded("holds", null, null) }),
  );
  const beforeSwitch = await setup({
    repoChangedAt: switchedAt,
    messages: [oldRepoCard, oldRepoAnswer, cardMessage(switchedMs + 1000, "D1", 1)],
  });
  assert.deepEqual((await beforeSwitch.getPanel()).attempts, []);
});

test("malformed answers and missing questionIds are skipped and never throw", async () => {
  const good = cardMessage(BUILT_MS + 1000, "D1", 1);
  const goodId = questionIdOf(good);
  const goodAnswer = answerResult(
    BUILT_MS + 2000,
    "rederive_ask_design",
    goodId,
    answeredDetails({ design: "kept", confidence: 50 }, { grading: graded("holds", null, null) }),
  );
  const noIdCard = cardMessage(BUILT_MS + 3000, "D1", 1, {
    questionId: undefined,
    occurrence: { messageId: "m-noid", contentIndex: 0, toolCallId: "t-noid", toolName: "rederive_ask_design" },
  });
  const noIdAnswer = answerResult(BUILT_MS + 4000, "rederive_ask_design", undefined, {
    kind: "plugin-question",
    answer: { design: "no question id" },
    answeredAt: "2026-11-20T10:01:00.000Z",
  });
  const badCard = cardMessage(BUILT_MS + 5000, "D1", 1, { questionId: "q-bad" });
  const badAnswer = answerResult(BUILT_MS + 6000, "rederive_ask_design", "q-bad", answeredDetails({ design: 42 }));
  const nullDetails = answerResult(BUILT_MS + 7000, "rederive_ask_design", "q-bad", null);
  const missingQuestionId = toolResult(BUILT_MS + 8000, "rederive_ask_design", {
    kind: "plugin-question",
    answer: { design: "no qid" },
    answeredAt: "2026-11-20T10:01:00.000Z",
  });
  const { getPanel } = await setup({
    messages: [good, goodAnswer, noIdCard, noIdAnswer, badCard, badAnswer, nullDetails, missingQuestionId],
  });
  const attempts = (await getPanel()).attempts;
  assert.deepEqual(attempts.map((attempt: { id: string }) => attempt.id), [goodId]);
  assert.equal(attempts[0].text, "kept");
});

test("a saved confidence outside the stops is ignored like the answered card", async () => {
  const card = cardMessage(BUILT_MS + 1000, "D1", 1);
  const id = questionIdOf(card);
  const answer = answerResult(
    BUILT_MS + 2000,
    "rederive_ask_design",
    id,
    answeredDetails({ design: "a queue", confidence: 42 }, { grading: graded("holds", null, null) }),
  );
  const { getPanel } = await setup({ messages: [card, answer] });
  assert.deepEqual((await getPanel()).attempts, [{
    id,
    text: "a queue",
    letter: null,
    grade: { badge: "Holds up so far", tone: "good", detail: null },
  }]);
});

test("one bad option elsewhere on a pick card does not drop the picked attempt", async () => {
  const card = cardMessage(BUILT_MS + 1000, "D1", 1, {
    typeId: "rederive-pick",
    questionId: "q-bad-opt",
    input: {
      question: "Pick one",
      payload: {
        problemId: "D1",
        constraintsGiven: 1,
        options: [{ letter: "A", text: 123 }, null, { letter: "B", text: "a table per word" }],
      },
    },
  });
  const answer = answerResult(
    BUILT_MS + 2000,
    "rederive_ask_pick",
    "q-bad-opt",
    answeredDetails({ choice: "B" }, { grading: graded("holds", null, null) }),
  );
  const { getPanel } = await setup({ messages: [card, answer] });
  assert.deepEqual((await getPanel()).attempts, [{
    id: "q-bad-opt",
    text: "a table per word",
    letter: "B",
    grade: { badge: "Holds up so far", tone: "good", detail: null },
  }]);
});

test("a late answer to a cleared problem is not shown under the next one", async () => {
  for (const clear of ["rederive_log_problem", "rederive_skip_problem"]) {
    const oldCard = cardMessage(BUILT_MS + 1000, "D1", 1);
    const newCard = cardMessage(BUILT_MS + 3000, "D2", 1);
    const lateAnswer = answerResult(
      BUILT_MS + 4000,
      "rederive_ask_design",
      questionIdOf(oldCard),
      answeredDetails({ design: "late old answer" }, { grading: graded("holds", null, null) }),
    );
    const { getPanel } = await setup({
      messages: [
        oldCard,
        toolResult(BUILT_MS + 2000, clear, { id: "D1", skipped: clear === "rederive_skip_problem", nextProblemId: "D2" }),
        newCard,
        lateAnswer,
      ],
    });
    assert.deepEqual((await getPanel()).attempts, [], clear);
  }

  const d1 = cardMessage(BUILT_MS + 1000, "D1", 1);
  const d2 = cardMessage(BUILT_MS + 2000, "D2", 1);
  const lateAnswer = answerResult(
    BUILT_MS + 3000,
    "rederive_ask_design",
    questionIdOf(d1),
    answeredDetails({ design: "late old answer" }, { grading: graded("holds", null, null) }),
  );
  const { getPanel } = await setup({ messages: [d1, d2, lateAnswer] });
  assert.deepEqual((await getPanel()).attempts, []);
});

test("a card from before the cutoff does not accept a later answer", async () => {
  const oldMapCard = cardMessage(BUILT_MS - 5000, "D1", 1);
  const lateMapAnswer = answerResult(
    BUILT_MS + 2000,
    "rederive_ask_design",
    questionIdOf(oldMapCard),
    answeredDetails({ design: "late map answer" }, { grading: graded("holds", null, null) }),
  );
  const mapCutoff = await setup({
    messages: [oldMapCard, cardMessage(BUILT_MS + 1000, "D1", 1), lateMapAnswer],
  });
  const mapResult = await mapCutoff.getPanel();
  assert.equal(mapResult.problem?.title, "Problem title one");
  assert.deepEqual(mapResult.attempts, []);

  const switchedAt = "2026-11-21T10:00:00.000Z";
  const switchedMs = Date.parse(switchedAt);
  const oldRepoCard = cardMessage(BUILT_MS + 1000, "D1", 1);
  const lateRepoAnswer = answerResult(
    switchedMs + 2000,
    "rederive_ask_design",
    questionIdOf(oldRepoCard),
    answeredDetails({ design: "late repo answer" }, { grading: graded("holds", null, null) }),
  );
  const repoCutoff = await setup({
    repoChangedAt: switchedAt,
    messages: [oldRepoCard, cardMessage(switchedMs + 1000, "D1", 1), lateRepoAnswer],
  });
  const repoResult = await repoCutoff.getPanel();
  assert.equal(repoResult.problem?.title, "Problem title one");
  assert.deepEqual(repoResult.attempts, []);
});

test("cards reusing a tool-call id each keep their own attempt by question id", async () => {
  const call0 = (timestamp: number, problemId: string, messageId: string) =>
    cardMessage(timestamp, problemId, 1, {
      occurrence: { messageId, contentIndex: 0, toolCallId: "call_0", toolName: "rederive_ask_design" },
    });
  const first = call0(BUILT_MS + 1000, "D1", "m-reuse-1");
  const second = call0(BUILT_MS + 3000, "D1", "m-reuse-2");
  const within = await setup({
    messages: [
      first,
      answerResult(BUILT_MS + 2000, "rederive_ask_design", questionIdOf(first), answeredDetails({ design: "first attempt" })),
      second,
      answerResult(BUILT_MS + 4000, "rederive_ask_design", questionIdOf(second), answeredDetails({ design: "second attempt" })),
    ],
  });
  const attempts = (await within.getPanel()).attempts;
  assert.deepEqual(attempts.map((attempt: { id: string }) => attempt.id), [questionIdOf(second), questionIdOf(first)]);
  assert.deepEqual(attempts.map((attempt: { text: string }) => attempt.text), ["second attempt", "first attempt"]);

  const acrossFirst = call0(BUILT_MS + 1000, "D1", "m-reuse-d1");
  const acrossSecond = call0(BUILT_MS + 3000, "D2", "m-reuse-d2");
  const d1Only = await setup({
    messages: [
      acrossFirst,
      answerResult(BUILT_MS + 2000, "rederive_ask_design", questionIdOf(acrossFirst), answeredDetails({ design: "D1 attempt" })),
    ],
  });
  assert.deepEqual((await d1Only.getPanel()).attempts.map((attempt: { text: string }) => attempt.text), ["D1 attempt"]);
  const across = await setup({
    messages: [
      acrossFirst,
      answerResult(BUILT_MS + 2000, "rederive_ask_design", questionIdOf(acrossFirst), answeredDetails({ design: "D1 attempt" })),
      acrossSecond,
      answerResult(BUILT_MS + 4000, "rederive_ask_design", questionIdOf(acrossSecond), answeredDetails({ design: "D2 attempt" })),
    ],
  });
  const acrossAttempts = (await across.getPanel()).attempts;
  assert.deepEqual(acrossAttempts.map((attempt: { id: string }) => attempt.id), [questionIdOf(acrossSecond)]);
  assert.deepEqual(acrossAttempts.map((attempt: { text: string }) => attempt.text), ["D2 attempt"]);
});

test("a grade naming a constraint not in the panel's list drops that detail", async () => {
  const card = cardMessage(BUILT_MS + 1000, "D1", 1);
  const id = questionIdOf(card);
  const answer = answerResult(
    BUILT_MS + 2000,
    "rederive_ask_design",
    id,
    answeredDetails(
      { design: "a queue" },
      { grading: graded("breaks", 2, "SECRET_D1_CONSTRAINT_2") },
    ),
  );
  const { getPanel } = await setup({ messages: [card, answer] });
  const result = await getPanel();
  assert.deepEqual(result.attempts[0].grade, { badge: "Breaks", tone: "bad", detail: null });
  assert.equal(JSON.stringify(result).includes("SECRET_D1_CONSTRAINT_2"), false);
});

test("the result never contains hidden map text, only allowed fields", async () => {
  const map = hiddenMap();
  const visibleCard = cardMessage(BUILT_MS + 1000, "D1", 1);
  const visibleId = questionIdOf(visibleCard);
  const visibleAnswer = answerResult(
    BUILT_MS + 2000,
    "rederive_ask_design",
    visibleId,
    answeredDetails(
      { design: "keep a list of pages", confidence: 90 },
      {
        grading: graded("breaks", 1, map.decisions[0]!.constraints[0]!.text),
        thinking: "SECRET_THINKING_NOTE",
        readingThinking: "SECRET_READING_NOTE",
      },
    ),
    { content: "SECRET_TOOL_TEXT" },
  );
  const hiddenGradeCard = cardMessage(BUILT_MS + 3000, "D1", 1);
  const hiddenGradeId = questionIdOf(hiddenGradeCard);
  const hiddenGradeAnswer = answerResult(
    BUILT_MS + 4000,
    "rederive_ask_design",
    hiddenGradeId,
    answeredDetails(
      { design: "another answer" },
      {
        grading: {
          result: {
            verdict: "breaks",
            failedAt: 2,
            constraint: map.decisions[0]!.constraints[1]!.text,
            gradedBy: "model",
            notes: "SECRET_GRADE_EXTRA",
          },
        },
      },
    ),
  );
  const log = skipSection("D2", "Second title");
  const { getPanel } = await setup({ messages: [visibleCard, visibleAnswer, hiddenGradeCard, hiddenGradeAnswer], log });
  const result = await getPanel();
  assert.deepEqual(Object.keys(result).sort(), ["attempts", "constraints", "problem", "repoName", "trail"]);
  assert.deepEqual(Object.keys(result.problem).sort(), ["text", "title"]);
  assert.equal(result.repoName, map.repoName);
  assert.deepEqual(result.problem, { title: map.decisions[0]!.title, text: map.decisions[0]!.scene });
  assert.deepEqual(result.constraints, [map.decisions[0]!.constraints[0]!.text]);
  assert.deepEqual(result.trail, [
    { title: map.rootTitle, state: "root", popup: { kind: "text", text: map.rootProblem }, cardIds: [] },
    { title: map.decisions[1]!.title, state: "skipped", popup: { kind: "text", text: map.decisions[1]!.scene }, cardIds: [] },
    {
      title: map.decisions[0]!.title,
      state: "current",
      popup: { kind: "text", text: map.decisions[0]!.scene },
      cardIds: [visibleId, hiddenGradeId],
    },
  ]);
  assert.equal(result.attempts.length, 2);
  for (const attempt of result.attempts) {
    assert.deepEqual(Object.keys(attempt).sort(), ["grade", "id", "letter", "text"]);
    assert.deepEqual(Object.keys(attempt.grade).sort(), ["badge", "detail", "tone"]);
  }
  for (const entry of result.trail) {
    assert.deepEqual(Object.keys(entry).sort(), ["cardIds", "popup", "state", "title"]);
    assert.deepEqual(Object.keys(entry.popup).sort(), ["kind", "text"]);
  }
  assert.equal(result.attempts[0].id, hiddenGradeId);
  assert.equal(result.attempts[0].grade.detail, null);
  assert.equal(result.attempts[1].id, visibleId);
  assert.equal(result.attempts[1].grade.detail, "Breaks on: Visible constraint one");

  const hidden = [
    "SECRET_THINKING_NOTE",
    "SECRET_READING_NOTE",
    "SECRET_TOOL_TEXT",
    "SECRET_GRADE_EXTRA",
    ...map.decisions.flatMap((d) => {
      const titleVisible = d.id === "D1" || d.id === "D2";
      const sceneVisible = d.id === "D1" || d.id === "D2";
      const visible = d.id === "D1";
      return [
        ...(titleVisible ? [] : [d.title]),
        d.problem,
        ...(sceneVisible ? [] : [d.scene]),
        d.question,
        ...d.backgroundIdeas.flatMap((idea) => [idea.name, idea.explanation]),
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
  for (const id of map.decisions.map((d) => d.id)) {
    assert.equal(text.includes(id), false, `result leaked problem id ${id}`);
  }
  assert.equal(text.includes('"scene":'), false, "result leaked a scene property");
  for (const fieldName of ["rootProblem", "rootTitle", "decision", "options", "evidence", "files", "given", "breaks", "question", "backgroundIdeas", "thinking", "readingThinking", "grading", "gradedBy", "notes", "todo", "remaining", "count", "total", "problemId"]) {
    assert.equal(text.includes(fieldName), false, `result leaked ${fieldName}`);
  }
});

test("an older map without Scene fields loads and uses Problem text in its popups", async () => {
  const old = hiddenMap();
  Reflect.deleteProperty(old, "rootTitle");
  for (const d of old.decisions) {
    Reflect.deleteProperty(d, "scene");
    Reflect.deleteProperty(d, "question");
  }
  Reflect.deleteProperty(old.decisions[1]!, "files");
  const card = cardMessage(BUILT_MS + 1000, "D1", 1);
  const { getPanel } = await setup({
    map: old,
    messages: [card],
    log: doneSection("D2", "Second title") + "\n" + skipSection("D3", "SECRET_D3_TITLE"),
  });
  const result = await getPanel();
  assert.equal(result.problem?.title, "Problem title one");
  assert.equal(result.problem?.text, "Problem text one");
  assert.deepEqual(result.trail, [
    { title: "The root problem", state: "root", popup: textPopup("SECRET_ROOT_PROBLEM"), cardIds: [] },
    doneBox("Second title", "finished", 2, "Second text", []),
    skippedBox("SECRET_D3_TITLE", "SECRET_D3_PROBLEM"),
    currentBox("Problem title one", "Problem text one", [questionIdOf(card)]),
  ]);
});

test("Trail entries carry the question IDs of that Problem's cards in this chat, oldest first; the root has none", async () => {
  const d2Card = cardMessage(BUILT_MS + 1000, "D2", 1, { questionId: "q-d2-1" });
  const d1First = cardMessage(BUILT_MS + 2000, "D1", 1, { questionId: "q-d1-1" });
  const d1Pick = cardMessage(BUILT_MS + 3000, "D1", 2, {
    typeId: "rederive-pick",
    questionId: "q-d1-2",
    input: { question: "Pick one", payload: { problemId: "D1", constraintsGiven: 2, options: [{ letter: "A", text: "one" }] } },
  });
  const log = skipSection("D2", "Second title") + "\n" + doneSection("D3", "SECRET_D3_TITLE");
  const { getPanel } = await setup({ messages: [d2Card, d1First, d1Pick], log });
  assert.deepEqual((await getPanel()).trail, [
    ROOT,
    skippedBox("Second title", "Second scene", ["q-d2-1"]),
    doneBox("SECRET_D3_TITLE", "finished", 3, "SECRET_D3_PROBLEM"),
    currentBox("Problem title one", "Scene one", ["q-d1-1", "q-d1-2"]),
  ]);

  const oldCard = cardMessage(BUILT_MS - 5000, "D1", 1, { questionId: "q-old-map" });
  const fresh = await setup({ messages: [oldCard, cardMessage(BUILT_MS + 1000, "D1", 1, { questionId: "q-new" })] });
  assert.deepEqual((await fresh.getPanel()).trail, [ROOT, currentBox("Problem title one", "Scene one", ["q-new"])]);

  const loggedCard = cardMessage(BUILT_MS + 1000, "D1", 1, { questionId: "q-logged" });
  const logged = await setup({
    messages: [
      loggedCard,
      toolResult(BUILT_MS + 2000, "rederive_log_problem", { id: "D1", skipped: false, nextProblemId: "D2" }),
    ],
    log: doneSection("D1", "Problem title one"),
  });
  assert.deepEqual((await logged.getPanel()).trail, [
    ROOT,
    doneBox("Problem title one", "finished", 1, "Problem text one", undefined, ["q-logged"]),
  ]);
});
