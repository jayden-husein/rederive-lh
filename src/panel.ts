// Works out the panel's current problem and the constraints given so far from the saved chat,
// the decision map and the session's repo-change time. The chat record is untrusted input:
// an unexpected or missing field skips that card, never throws.
import { DESIGN_QUESTION, PICK_QUESTION } from "./design-card.ts";
import type { StoredMap } from "./map.ts";
import { TOOL_NAMES, type PanelView } from "./names.ts";

const PLUGIN_ID = "rederive-lh";

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function isoMs(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** Chat events before either bound belong to an older map or an earlier repo and are ignored. */
function cutoffMs(mapBuiltAt: unknown, repoChangedAt: unknown): number {
  const built = isoMs(mapBuiltAt);
  const changed = isoMs(repoChangedAt);
  if (built !== null && changed !== null) return Math.max(built, changed);
  return built ?? changed ?? Number.NEGATIVE_INFINITY;
}

function cardPayload(entry: unknown): { problemId: string; constraintsGiven: number } | null {
  const e = asRecord(entry);
  if (!e || e.pluginId !== PLUGIN_ID || (e.typeId !== DESIGN_QUESTION.typeId && e.typeId !== PICK_QUESTION.typeId)) return null;
  const input = asRecord(e.input);
  const payload = input ? asRecord(input.payload) : null;
  if (!payload) return null;
  const { problemId, constraintsGiven } = payload;
  if (typeof problemId !== "string" || !problemId) return null;
  if (typeof constraintsGiven !== "number" || !Number.isInteger(constraintsGiven) || constraintsGiven < 0) return null;
  return { problemId, constraintsGiven };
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

export function panelView(record: unknown, map: StoredMap, repoName: string, repoChangedAt: string | null): PanelView {
  const cutoff = cutoffMs(map.builtAt, repoChangedAt);
  const decisions = new Map(map.decisions.map((decision) => [decision.id, decision]));
  const chat = asRecord(record);
  const messages = chat && Array.isArray(chat.messages) ? chat.messages : [];
  let currentId: string | null = null;
  let constraintsUsed = 0;

  for (const raw of messages) {
    const message = asRecord(raw);
    if (!message) continue;
    const timestamp = typeof message.timestamp === "number" && Number.isFinite(message.timestamp) ? message.timestamp : null;
    if (timestamp === null || timestamp < cutoff) continue;

    if (message.role === "assistant") {
      for (const entry of cardsIn(message)) {
        const card = cardPayload(entry);
        if (!card || !decisions.has(card.problemId)) continue;
        if (currentId === card.problemId) {
          constraintsUsed = Math.max(constraintsUsed, card.constraintsGiven);
        } else {
          currentId = card.problemId;
          constraintsUsed = card.constraintsGiven;
        }
      }
    } else if (
      message.role === "toolResult"
      && (message.toolName === TOOL_NAMES.logProblem || message.toolName === TOOL_NAMES.skipProblem)
    ) {
      const details = asRecord(message.details);
      if (!details || typeof details.id !== "string") continue;
      if (currentId !== null && details.id === currentId) {
        currentId = null;
        constraintsUsed = 0;
      }
    }
  }

  if (currentId === null) return { repoName, problem: null, constraints: [] };
  const decision = decisions.get(currentId);
  if (
    !decision
    || !Array.isArray(decision.constraints)
    || typeof decision.title !== "string"
    || typeof decision.problem !== "string"
  ) {
    return { repoName, problem: null, constraints: [] };
  }
  const count = Math.min(constraintsUsed, decision.constraints.length);
  return {
    repoName,
    problem: { title: decision.title, text: decision.problem },
    constraints: decision.constraints.slice(0, count).flatMap((constraint) => (
      typeof constraint?.text === "string" ? [constraint.text] : []
    )),
  };
}
