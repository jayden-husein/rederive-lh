// Works out the panel's current problem, the constraints given so far and the learner's
// attempts from the saved chat, the decision map and the session's repo-change time. The chat
// record is untrusted input: an unexpected or missing field skips that card, never throws.
import {
  DESIGN_QUESTION,
  PICK_QUESTION,
  gradeView,
  readConfidence,
  readGrade,
  type Confidence,
  type DesignGrade,
} from "./design-card.ts";
import type { StoredMap } from "./map.ts";
import { TOOL_NAMES, type PanelAttempt, type PanelView } from "./names.ts";

const PLUGIN_ID = "rederive-lh";

interface Card {
  typeId: string;
  problemId: string;
  constraintsGiven: number;
  payload: Record<string, unknown>;
  toolCallId: string | null;
}

interface RawAttempt {
  id: string;
  text: string;
  letter: string | null;
  confidence: Confidence | null;
  outcome: GradingOutcome;
}

type GradingOutcome = { result: unknown } | { error: string } | undefined;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function isoMs(value: string): number | null {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** Chat events before either bound belong to an older map or an earlier repo and are ignored. */
function cutoffMs(mapBuiltAt: string, repoChangedAt: string | null): number {
  const built = isoMs(mapBuiltAt);
  const changed = repoChangedAt === null ? null : isoMs(repoChangedAt);
  if (built !== null && changed !== null) return Math.max(built, changed);
  return built ?? changed ?? Number.NEGATIVE_INFINITY;
}

function cardPayload(entry: unknown): Card | null {
  const e = asRecord(entry);
  if (!e || e.pluginId !== PLUGIN_ID || (e.typeId !== DESIGN_QUESTION.typeId && e.typeId !== PICK_QUESTION.typeId)) return null;
  const input = asRecord(e.input);
  const payload = input ? asRecord(input.payload) : null;
  if (!payload) return null;
  const { problemId, constraintsGiven } = payload;
  if (typeof problemId !== "string" || !problemId) return null;
  if (typeof constraintsGiven !== "number" || !Number.isInteger(constraintsGiven) || constraintsGiven < 0) return null;
  const occurrence = asRecord(e.occurrence);
  const toolCallId = occurrence && typeof occurrence.toolCallId === "string" && occurrence.toolCallId ? occurrence.toolCallId : null;
  return { typeId: e.typeId, problemId, constraintsGiven, payload, toolCallId };
}

/** Cards in one assistant message, in content-index order. */
function cardsIn(message: Record<string, unknown>): unknown[] {
  const questions = asRecord(message.lhQuestions);
  if (!questions) return [];
  return Object.keys(questions)
    .sort((a, b) => {
      const na = Number(a);
      const nb = Number(b);
      return Number.isFinite(na) && Number.isFinite(nb) ? na - nb : a.localeCompare(b);
    })
    .map((key) => questions[key]);
}

/** The saved grading outcome, rebuilt from its allowed fields; never the raw grading object. */
function parseOutcome(value: unknown): GradingOutcome {
  const grading = asRecord(value);
  if (!grading) return undefined;
  if ("result" in grading) return { result: grading.result };
  if (typeof grading.error === "string") return { error: grading.error };
  return undefined;
}

function cardOptions(payload: Record<string, unknown>): { letter: string; text: string }[] | null {
  const raw = payload.options;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const options: { letter: string; text: string }[] = [];
  for (const item of raw) {
    const option = asRecord(item);
    if (!option || typeof option.letter !== "string" || !option.letter || typeof option.text !== "string" || !option.text) return null;
    options.push({ letter: option.letter, text: option.text });
  }
  return options;
}

/** The learner's answer from one matched result, or null when it isn't a valid saved answer. */
function parseAnswer(card: Card, details: Record<string, unknown>): { text: string; letter: string | null; confidence: Confidence | null } | null {
  const answer = asRecord(details.answer);
  if (!answer) return null;
  const confidence = readConfidence(answer);
  if (answer.confidence !== undefined && answer.confidence !== null && confidence === null) return null;
  const rawOptions = card.payload.options;
  const hasOptions = card.typeId === PICK_QUESTION.typeId || (Array.isArray(rawOptions) && rawOptions.length > 0);
  if (hasOptions) {
    const options = cardOptions(card.payload);
    if (!options || typeof answer.choice !== "string" || !answer.choice) return null;
    const picked = options.find((option) => option.letter === answer.choice);
    if (!picked) return null;
    return { text: picked.text, letter: picked.letter, confidence };
  }
  if (typeof answer.design !== "string" || !answer.design.trim()) return null;
  return { text: answer.design, letter: null, confidence };
}

export function panelView(record: unknown, map: StoredMap, repoName: string, repoChangedAt: string | null): PanelView {
  const cutoff = cutoffMs(map.builtAt, repoChangedAt);
  const decisions = new Map(map.decisions.map((decision) => [decision.id, decision]));
  const chat = asRecord(record);
  const messages = chat && Array.isArray(chat.messages) ? chat.messages : [];
  let currentId: string | null = null;
  let constraintsUsed = 0;
  let rawAttempts: RawAttempt[] = [];
  // A card is matched to its answer by tool-call id. Reused or missing ids can't be matched safely.
  const pending = new Map<string, Card>();
  const seenCardIds = new Set<string>();
  const repeatedCardIds = new Set<string>();

  const clearCurrent = () => {
    currentId = null;
    constraintsUsed = 0;
    rawAttempts = [];
    pending.clear();
  };

  for (const raw of messages) {
    const message = asRecord(raw);
    if (!message) continue;
    const timestamp = typeof message.timestamp === "number" && Number.isFinite(message.timestamp) ? message.timestamp : null;
    if (timestamp === null || timestamp < cutoff) continue;

    if (message.role === "assistant") {
      for (const entry of cardsIn(message)) {
        const card = cardPayload(entry);
        if (!card || !decisions.has(card.problemId)) continue;
        if (currentId !== card.problemId) {
          clearCurrent();
          currentId = card.problemId;
          constraintsUsed = card.constraintsGiven;
        } else {
          constraintsUsed = Math.max(constraintsUsed, card.constraintsGiven);
        }
        if (card.toolCallId === null) continue;
        if (seenCardIds.has(card.toolCallId)) {
          repeatedCardIds.add(card.toolCallId);
          pending.delete(card.toolCallId);
        } else {
          seenCardIds.add(card.toolCallId);
          pending.set(card.toolCallId, card);
        }
      }
    } else if (
      message.role === "toolResult"
      && (message.toolName === TOOL_NAMES.logProblem || message.toolName === TOOL_NAMES.skipProblem)
    ) {
      const details = asRecord(message.details);
      if (!details || typeof details.id !== "string") continue;
      if (currentId !== null && details.id === currentId) clearCurrent();
    } else if (
      message.role === "toolResult"
      && (message.toolName === DESIGN_QUESTION.toolName || message.toolName === PICK_QUESTION.toolName)
    ) {
      const toolCallId = typeof message.toolCallId === "string" && message.toolCallId ? message.toolCallId : null;
      if (toolCallId === null || repeatedCardIds.has(toolCallId)) continue;
      const card = pending.get(toolCallId);
      if (!card) continue;
      const expectedTool = card.typeId === PICK_QUESTION.typeId ? PICK_QUESTION.toolName : DESIGN_QUESTION.toolName;
      if (message.toolName !== expectedTool) continue;
      pending.delete(toolCallId);
      if (message.isError === true) continue;
      const details = asRecord(message.details);
      if (!details || details.kind !== "plugin-question") continue;
      const parsed = parseAnswer(card, details);
      if (!parsed) continue;
      rawAttempts.push({
        id: toolCallId,
        text: parsed.text,
        letter: parsed.letter,
        confidence: parsed.confidence,
        outcome: parseOutcome(details.grading),
      });
    }
  }

  if (currentId === null) return { repoName, problem: null, constraints: [], attempts: [] };
  const decision = decisions.get(currentId)!;
  const count = Math.min(constraintsUsed, decision.constraints.length);
  const constraints = decision.constraints.slice(0, count).map((constraint) => constraint.text);
  const attempts: PanelAttempt[] = rawAttempts
    .slice()
    .reverse()
    .map((attempt) => {
      const view = gradeView(attempt.outcome, attempt.confidence);
      const grade: DesignGrade | null = attempt.outcome && "result" in attempt.outcome ? readGrade(attempt.outcome.result) : null;
      const filtered = grade?.constraint && !constraints.includes(grade.constraint) ? { ...view, detail: null } : view;
      return {
        id: attempt.id,
        text: attempt.text,
        letter: attempt.letter,
        confidence: attempt.confidence,
        grade: filtered,
      };
    });
  return {
    repoName,
    problem: { title: decision.title, text: decision.problem },
    constraints,
    attempts,
  };
}
