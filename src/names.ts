// Names and small rules shared by the backend and the browser bundle. Keep this file free of imports so
// the frontend never pulls in Node-only modules.

export const TOOL_NAMES = {
  openRepo: "rederive_open_repo",
  setMode: "rederive_set_mode",
  status: "rederive_status",
  setAuthorship: "rederive_set_authorship",
  buildMap: "rederive_build_map",
  nextProblem: "rederive_next_problem",
  logProblem: "rederive_log_problem",
  skipProblem: "rederive_skip_problem",
  /** The graded design card's teach tool: a host-built question tool, not one of ours to execute. */
  askDesign: "rederive_ask_design",
  /** The graded pick card's teach tool, also host-built. */
  askPick: "rederive_ask_pick",
} as const;

/** The side panel's button, tab title and accessible name. */
export const PANEL_TITLE = "Rederive panel";

/** Backend notification: this chat's repo changed, so open panels for it refetch. Data: { chatId }. */
export const PANEL_REFRESH_TOPIC = "panel-refresh";

/** Shown in the panel and the log dialog when this chat has no repo open. */
export const NO_REPO_MESSAGE = "No repo is open in this chat.";

/** The "Rederive this repo" button puts this, then the repo name and ".)", in front of the next message. */
export const RESTART_NOTE_PREFIX = "(Rederive this repo: start fresh with";

export function restartNote(repoName: string): string {
  return `${RESTART_NOTE_PREFIX} ${repoName}.)`;
}

/** The URL without "user:token@": the form to store, show and hash. Only the clone gets the rest. */
export function withoutCredentials(url: string): string {
  // Up to the last "@" before the path: a token may hold an unescaped "@" itself.
  return url.replace(/^(https:\/\/)[^/]*@/i, "$1");
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Why a default repo with a token is refused: by the settings field as typed, and by the backend on save. */
export const DEFAULT_REPO_HAS_TOKEN =
  "The default repo's URL holds a password or token. Remove it: the default repo is shown to the model on every turn.";

/** Longest repo path or URL accepted from settings or the start dialog. */
export const MAX_SOURCE_CHARS = 1000;

/** What the start-rederive operation returns to the action's dialog. */
export interface StartRederiveResult {
  repoName: string;
  warning: string | null;
}

/** Frontend → backend operation names (ctx.handle / ctx.call). */
export const OPERATIONS = {
  getSettings: "get-settings",
  saveSettings: "save-settings",
  startRederive: "start-rederive",
  cancelStart: "cancel-start",
  getLog: "get-log",
  getPanel: "get-panel",
  getBackgroundIdeas: "get-background-ideas",
  claimPanelOpen: "claim-panel-open",
  pendingStart: "pending-start",
  clearStart: "clear-start",
  getUpdateNotice: "get-update-notice",
  dismissUpdateNotice: "dismiss-update-notice",
} as const;

/** A button press whose restart note has not reached the agent yet. */
export interface PendingStart {
  repoName: string;
  /** When the button was pressed; clearing checks it so a newer press survives. */
  stamp: string;
}

/** One background idea, shown under "Good to know" on a graded card. */
export interface BackgroundIdea {
  name: string;
  explanation: string;
}

/** The answered card's badge wording, tone and constraint line. */
export interface GradeView {
  badge: string;
  tone: "good" | "mid" | "bad" | "none";
  detail: string | null;
}

/** One learner attempt on the current problem, built field by field from its saved card and answer. */
export interface PanelAttempt {
  /** Stable key from the saved question id, so an expanded attempt stays expanded across refetches. */
  id: string;
  /** The learner's design, or the picked option's text; empty for a Help request. */
  text: string;
  /** The picked option's letter; null for a design answer. */
  letter: string | null;
  /** The answered card's badge wording, tone and constraint line (only when the constraint is in the panel). */
  grade: GradeView;
}

/** Where a Trail entry sits: the root, the current Problem, or how a logged Problem ended. */
export type TrailState = "root" | "current" | "finished" | "explained" | "skipped";

/**
 * What a Trail box's popup may show. Only a finished or explained Problem (including one
 * run again) carries its technique, definition, repo details and files; an unfinished one
 * carries only its Scene, or the Problem text for an older map, and the root carries the
 * root problem.
 */
export type TrailPopup =
  | {
      kind: "details";
      problem: string;
      technique: string;
      definition: string;
      inThisCode: string;
      files: string[];
    }
  | { kind: "text"; text: string };

/** One box on the Trail, with its short title, state and what its popup may show. */
export interface TrailEntry {
  /** Short title, or "The root problem" for a map built before root titles. */
  title: string;
  state: TrailState;
  popup: TrailPopup;
  /** Host question IDs of this Problem's cards in this chat, oldest first; empty for the root. */
  cardIds: string[];
}

/** What the side panel shows of the current problem; only learner-visible text. */
export interface PanelView {
  /** Null when this chat has no repo open. */
  repoName: string | null;
  /** The current problem's title and its Scene, or its Problem text for an older map. */
  problem: { title: string; text: string } | null;
  /** The problem's first N constraints, where N is the highest used by its cards since it became current. */
  constraints: string[];
  /** The current problem's attempts, newest first. */
  attempts: PanelAttempt[];
  /**
   * The Trail: the root first when there is any Problem entry, then each finished or
   * skipped Problem where its latest log entry puts it. The current Problem is last,
   * unless it was already finished, when it keeps its place.
   */
  trail: TrailEntry[];
}

/** A panel with nothing to show for `repoName`. */
export function emptyPanel(repoName: string | null): PanelView {
  return { repoName, problem: null, constraints: [], attempts: [], trail: [] };
}

/** What the get-log operation returns to the log dialog. */
export interface LogView {
  /** Null when this chat has no repo open. */
  repoName: string | null;
  /** Full path of log.md, which may not exist yet. */
  path: string | null;
  /** The log text; "" when nothing is logged yet. */
  text: string;
  /** Logs set aside by earlier map rebuilds, newest first (file names only). */
  archived: string[];
}
