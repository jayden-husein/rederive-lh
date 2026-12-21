// The graded cards (design and pick), shared by the backend and the browser bundle: names, the
// payload/answer/grade shapes, and what the answered card shows. Imports only names.ts,
// so the frontend never pulls in Node or schema code.
import { TOOL_NAMES, type GradeView } from "./names.ts";

export type { GradeView } from "./names.ts";

/**
 * Version 2 added the confidence picker; version 3 added a Help request to the answer.
 * The browser still shows older cards and keeps a card left open during an update on its
 * original contract; the backend answers only the current version, as the host requires.
 */
export const CARD_CONTRACT_VERSION = 3;
/** Version 2 added the confidence picker. */
export const CONFIDENCE_CONTRACT_VERSION = 2;
/** Version 3 added the Help request. */
export const HELP_CONTRACT_VERSION = 3;
export const SHOWN_CONTRACT_VERSIONS = [1, CONFIDENCE_CONTRACT_VERSION, CARD_CONTRACT_VERSION];

export const DESIGN_QUESTION = {
  typeId: "rederive-design",
  label: "Your design",
  toolName: TOOL_NAMES.askDesign,
  contractVersion: CARD_CONTRACT_VERSION,
} as const;

/** The pick card: the problem's options, with the host thinking box for the learner's reasoning. */
export const PICK_QUESTION = {
  typeId: "rederive-pick",
  label: "Your pick",
  toolName: TOOL_NAMES.askPick,
  contractVersion: CARD_CONTRACT_VERSION,
} as const;

/** Longest free-text design: the answer schema refuses more, so the box stops there too. */
export const MAX_DESIGN_CHARS = 4000;

/**
 * The host confidence picker's stops: how sure the learner is that their answer holds up,
 * in percent. 50 is a coin flip and the resting value, so an untouched picker records 50.
 */
export const CONFIDENCE_STOPS = [0, 30, 50, 70, 90, 100] as const;
export type Confidence = (typeof CONFIDENCE_STOPS)[number];
export const DEFAULT_CONFIDENCE: Confidence = 50;

/** The stop `delta` stops away from `stop`, held at the ends (← and → anywhere on the card). */
export function stepConfidence(stop: Confidence, delta: number): Confidence {
  const at = CONFIDENCE_STOPS.indexOf(stop);
  return CONFIDENCE_STOPS[Math.min(CONFIDENCE_STOPS.length - 1, Math.max(0, at + delta))]!;
}

/** A saved confidence, or null when the answer has none (a version 1 card). */
export function readConfidence(answer: unknown): Confidence | null {
  const value = typeof answer === "object" && answer !== null ? (answer as { confidence?: unknown }).confidence : undefined;
  return typeof value === "number" && (CONFIDENCE_STOPS as readonly number[]).includes(value) ? (value as Confidence) : null;
}

/** The card's input. No answer key: grading reads the map through the chat id. */
export interface DesignPayload {
  problemId: string;
  /** How many of the problem's constraints the learner has been given so far. */
  constraintsGiven: number;
  /** Pick cards (and design cards saved before the pick card existed): the learner picks one. */
  options?: { letter: string; text: string }[];
}

/** The learner says they're lost (version 3 cards): no design, choice or confidence. */
export type HelpAnswer = { help: true };

/** True when a saved or draft answer is a Help request. */
export function isHelpAnswer(answer: unknown): answer is HelpAnswer {
  return typeof answer === "object" && answer !== null && (answer as { help?: unknown }).help === true;
}

/**
 * A pick or a free-text design, with how sure the learner is (version 2 cards), or a Help
 * request (version 3 cards). `why` only on picks saved before the pick card had the host
 * thinking box.
 */
export type DesignAnswer = (({ choice: string; why?: string } | { design: string }) & { confidence?: Confidence }) | HelpAnswer;

export type Verdict = "holds" | "partly" | "breaks";

/** What gradeAnswer returns. `constraint` is map text for a constraint already given. */
export interface DesignGrade {
  verdict: Verdict;
  /** The constraint it fails (1-based), 0 for the bare problem, null when it holds or none was named. */
  failedAt: number | null;
  constraint: string | null;
  gradedBy: "map" | "model";
}

const VERDICTS: readonly string[] = ["holds", "partly", "breaks"];

/** A saved grade, or null if it isn't one (an older or broken result). */
export function readGrade(value: unknown): DesignGrade | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.verdict !== "string" || !VERDICTS.includes(v.verdict)) return null;
  const failedAt = typeof v.failedAt === "number" && Number.isInteger(v.failedAt) && v.failedAt >= 0 ? v.failedAt : null;
  const constraint = typeof v.constraint === "string" && v.constraint.trim() ? v.constraint : null;
  return { verdict: v.verdict as Verdict, failedAt, constraint, gradedBy: v.gradedBy === "map" ? "map" : "model" };
}

const NOT_GRADED: GradeView = { badge: "Not graded", tone: "none", detail: null };
export const HELP_VIEW: GradeView = { badge: "Asked for help", tone: "none", detail: null };

/**
 * The answered card's badge and line. Any grading error reads "Not graded": the teacher
 * judges it. With a confidence, the badge says how sure they were: "Breaks · 90% sure".
 * A Help request is neutral and ignores confidence. Cards before version 3 keep the
 * old "solve the problem" wording for a model grade that failed the problem itself.
 */
export function gradeView(outcome: unknown, confidence: Confidence | null = null, contractVersion: number = CARD_CONTRACT_VERSION): GradeView {
  if (outcomeHasHelp(outcome)) return HELP_VIEW;
  const view = verdictView(outcome, contractVersion);
  return confidence === null ? view : { ...view, badge: `${view.badge} · ${confidence}% sure` };
}

function outcomeHasHelp(outcome: unknown): boolean {
  const result = typeof outcome === "object" && outcome !== null && "result" in outcome
    ? (outcome as { result: unknown }).result
    : null;
  return typeof result === "object" && result !== null && (result as { help?: unknown }).help === true;
}

function verdictView(outcome: unknown, contractVersion: number): GradeView {
  const grade = typeof outcome === "object" && outcome !== null && "result" in outcome
    ? readGrade((outcome as { result: unknown }).result)
    : null;
  if (!grade) return NOT_GRADED;
  if (grade.verdict === "holds") return { badge: "Holds up so far", tone: "good", detail: null };
  const partly = grade.verdict === "partly";
  const oldWording = contractVersion < HELP_CONTRACT_VERSION;
  const detail = grade.constraint
    ? `${partly ? "Doesn't fully handle" : "Breaks on"}: ${grade.constraint}`
    : grade.failedAt === 0
      ? oldWording || grade.gradedBy === "map"
        ? partly ? "Doesn't fully solve the problem yet." : "Doesn't solve the problem yet."
        : partly ? "Doesn't fully answer the question yet." : "Doesn't answer the question yet."
      : null;
  return { badge: partly ? "Partly holds" : "Breaks", tone: partly ? "mid" : "bad", detail };
}

/** The learner's answer as Markdown: the picked option, or their design. Empty for a Help request. */
export function answerText(payload: DesignPayload, answer: DesignAnswer): string {
  if (isHelpAnswer(answer)) return "";
  if ("choice" in answer) {
    const option = payload.options?.find((o) => o.letter === answer.choice);
    const pick = option ? `**${option.letter}.** ${option.text}` : answer.choice;
    return answer.why?.trim() ? `${pick}\n\nWhy: ${answer.why.trim()}` : pick;
  }
  return answer.design;
}
