// Works out the panel's current problem, the constraints given so far, the learner's
// attempts and the Trail from the saved chat, the course and the session's repo-change
// time. The chat record is untrusted input: an unexpected or missing field skips that
// card, never throws.
import {
  DESIGN_QUESTION,
  HELP_VIEW,
  PICK_QUESTION,
  gradeView,
  isHelpAnswer,
  readConfidence,
  readGrade,
  type Confidence,
} from "./design-card.ts";
import type { Decision } from "./map.ts";
import type { ReadyCourse } from "./map-store.ts";
import { emptyPanel, TOOL_NAMES, type PanelAttempt, type PanelView, type TrailEntry, type TrailPopup } from "./names.ts";

const PLUGIN_ID = "rederive-lh";
const ROOT_TITLE_FALLBACK = "The root problem";

interface Card {
  typeId: string;
  problemId: string;
  constraintsGiven: number;
  payload: Record<string, unknown>;
  questionId: string | null;
  /** Version 3 added Help requests; older cards keep the old detail wording. */
  contractVersion: number;
}

interface RawAttempt {
  id: string;
  text: string;
  letter: string | null;
  confidence: Confidence | null;
  help: boolean;
  contractVersion: number;
  outcome: Record<string, unknown> | null;
}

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
  const questionId = typeof e.questionId === "string" && e.questionId ? e.questionId : null;
  // Cards saved before 0.5.0 predate contractVersion 3; a missing field is old.
  const contractVersion = typeof e.contractVersion === "number" ? e.contractVersion : 1;
  return { typeId: e.typeId, problemId, constraintsGiven, payload, questionId, contractVersion };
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

/** The learner's answer from one matched result, or null when it isn't a valid saved answer. */
function parseAnswer(card: Card, details: Record<string, unknown>): { text: string; letter: string | null; confidence: Confidence | null; help: boolean } | null {
  const answer = asRecord(details.answer);
  if (!answer) return null;
  if (isHelpAnswer(answer)) return { text: "", letter: null, confidence: null, help: true };
  const confidence = readConfidence(answer);
  const rawOptions = card.payload.options;
  const isPick = card.typeId === PICK_QUESTION.typeId || (Array.isArray(rawOptions) && rawOptions.length > 0);
  if (isPick) {
    if (typeof answer.choice !== "string" || !answer.choice) return null;
    const picked = Array.isArray(rawOptions)
      ? rawOptions.map((item) => asRecord(item)).find((option) => option?.letter === answer.choice)
      : null;
    if (!picked || typeof picked.text !== "string" || !picked.text) return null;
    return { text: picked.text, letter: answer.choice, confidence, help: false };
  }
  if (typeof answer.design !== "string" || !answer.design.trim()) return null;
  return { text: answer.design, letter: null, confidence, help: false };
}

export function panelView(record: unknown, course: ReadyCourse, repoName: string, repoChangedAt: string | null): PanelView {
  const { map, progress } = course;
  const cutoff = cutoffMs(map.builtAt, repoChangedAt);
  const decisions = new Map(map.decisions.map((decision) => [decision.id, decision]));
  const chat = asRecord(record);
  const messages = chat && Array.isArray(chat.messages) ? chat.messages : [];
  let currentId: string | null = null;
  let constraintsUsed = 0;
  let rawAttempts: RawAttempt[] = [];
  // A card is matched to its answer by question id; the host makes it unique.
  const pending = new Map<string, Card>();
  // The IDs of each Problem's cards in this chat, oldest first.
  const cardIdsByProblem = new Map<string, string[]>();
  const cardIdsFor = (problemId: string): string[] => [...(cardIdsByProblem.get(problemId) ?? [])];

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
        if (card.questionId !== null) {
          const ids = cardIdsByProblem.get(card.problemId) ?? [];
          if (!ids.includes(card.questionId)) ids.push(card.questionId);
          cardIdsByProblem.set(card.problemId, ids);
        }
        if (currentId === card.problemId) {
          constraintsUsed = Math.max(constraintsUsed, card.constraintsGiven);
        } else {
          clearCurrent();
          currentId = card.problemId;
          constraintsUsed = card.constraintsGiven;
        }
        if (card.questionId !== null) pending.set(card.questionId, card);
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
      const details = asRecord(message.details);
      if (!details || typeof details.questionId !== "string") continue;
      const card = pending.get(details.questionId);
      if (!card) continue;
      pending.delete(details.questionId);
      if (message.isError === true || details.kind !== "plugin-question") continue;
      const parsed = parseAnswer(card, details);
      if (!parsed) continue;
      rawAttempts.push({
        id: details.questionId,
        text: parsed.text,
        letter: parsed.letter,
        confidence: parsed.confidence,
        help: parsed.help,
        contractVersion: card.contractVersion,
        outcome: asRecord(details.grading),
      });
    }
  }

  const unfinishedPopup = (decision: Decision): TrailPopup => ({
    kind: "text",
    text: decision.scene || decision.problem,
  });
  const detailsPopup = (decision: Decision): TrailPopup => ({
    kind: "details",
    problem: decision.problem,
    technique: decision.decision.technique,
    definition: decision.decision.definition,
    inThisCode: decision.decision.inThisCode,
    files: decision.files ?? [],
  });
  const trailProblems: TrailEntry[] = [];
  for (const id of progress.order) {
    const decision = decisions.get(id);
    if (!decision) continue;
    if (!progress.done.has(id)) {
      if (id !== currentId) {
        trailProblems.push({ title: decision.title, state: "skipped", popup: unfinishedPopup(decision), cardIds: cardIdsFor(id) });
      }
    } else {
      trailProblems.push({
        title: decision.title,
        state: id === currentId ? "current" : progress.explained.has(id) ? "explained" : "finished",
        // A finished Problem that is run again stays highlighted as current but keeps its details.
        popup: detailsPopup(decision),
        cardIds: cardIdsFor(id),
      });
    }
  }
  if (currentId !== null && !progress.done.has(currentId)) {
    const decision = decisions.get(currentId)!;
    trailProblems.push({ title: decision.title, state: "current", popup: unfinishedPopup(decision), cardIds: cardIdsFor(currentId) });
  }
  const trail: TrailEntry[] = trailProblems.length === 0
    ? []
    : [
        { title: map.rootTitle ?? ROOT_TITLE_FALLBACK, state: "root", popup: { kind: "text", text: map.rootProblem }, cardIds: [] },
        ...trailProblems,
      ];

  if (currentId === null) return { ...emptyPanel(repoName), trail };
  const decision = decisions.get(currentId)!;
  const count = Math.min(constraintsUsed, decision.constraints.length);
  const constraints = decision.constraints.slice(0, count).map((constraint) => constraint.text);
  const attempts: PanelAttempt[] = rawAttempts
    .slice()
    .reverse()
    .map((attempt) => {
      if (attempt.help) return { id: attempt.id, text: "", letter: null, grade: HELP_VIEW };
      const view = gradeView(attempt.outcome, attempt.confidence, attempt.contractVersion);
      const grade = attempt.outcome && "result" in attempt.outcome ? readGrade(attempt.outcome.result) : null;
      const filtered = grade?.constraint && !constraints.includes(grade.constraint) ? { ...view, detail: null } : view;
      return {
        id: attempt.id,
        text: attempt.text,
        letter: attempt.letter,
        grade: filtered,
      };
    });
  return {
    repoName,
    problem: { title: decision.title, text: decision.scene || decision.problem },
    constraints,
    attempts,
    trail,
  };
}
