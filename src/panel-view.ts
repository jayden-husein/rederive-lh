// The Rederive side panel: the current problem, the constraints given so far and the
// learner's attempts. All text is plain text, styled with host theme tokens in one column.
import type { PluginFrontendContext, PluginSidePanelContext } from "learnharness-plugin-api";
import { TONE_COLORS } from "./design-view.ts";
import {
  errorMessage,
  NO_REPO_MESSAGE,
  OPERATIONS,
  PANEL_REFRESH_TOPIC,
  PANEL_TITLE,
  type PanelAttempt,
  type PanelView,
} from "./names.ts";

const PANEL_ID = "rederive-panel";

interface RenderState {
  expanded: Set<string>;
  buttons: Map<string, HTMLButtonElement>;
}

function muted(doc: Document, text: string): HTMLElement {
  const p = doc.createElement("p");
  p.className = "rederive-panel-muted";
  p.textContent = text;
  return p;
}

function panelRoot(container: HTMLElement): HTMLElement {
  const root = container.ownerDocument.createElement("div");
  root.className = "rederive-panel";
  return root;
}

function section(doc: Document, heading: string): HTMLElement {
  const s = doc.createElement("section");
  s.className = "rederive-panel-section";
  const h = doc.createElement("h2");
  h.className = "rederive-panel-heading";
  h.textContent = heading;
  s.append(h);
  return s;
}

function attemptButton(doc: Document, attempt: PanelAttempt, state: RenderState): HTMLButtonElement {
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "rederive-panel-attempt";
  const expanded = state.expanded.has(attempt.id);
  button.setAttribute("aria-expanded", expanded ? "true" : "false");
  button.addEventListener("click", () => {
    const next = !state.expanded.has(attempt.id);
    if (next) state.expanded.add(attempt.id);
    else state.expanded.delete(attempt.id);
    button.setAttribute("aria-expanded", next ? "true" : "false");
  });
  const badge = doc.createElement("span");
  badge.className = "rederive-panel-badge";
  badge.textContent = attempt.grade.badge;
  const color = TONE_COLORS[attempt.grade.tone];
  if (color) badge.style.color = color;
  const answer = doc.createElement("span");
  answer.className = "rederive-panel-answer";
  answer.textContent = attempt.letter ? `${attempt.letter}. ${attempt.text}` : attempt.text;
  button.append(badge, answer);
  if (attempt.grade.detail) {
    const detail = doc.createElement("span");
    detail.className = "rederive-panel-detail";
    detail.textContent = attempt.grade.detail;
    button.append(detail);
  }
  return button;
}

function renderView(container: HTMLElement, view: PanelView, state: RenderState): void {
  const doc = container.ownerDocument;
  const focusedId = [...state.buttons].find(([, button]) => button === doc.activeElement)?.[0] ?? null;
  const root = panelRoot(container);
  state.buttons.clear();

  if (view.repoName === null) {
    root.append(muted(doc, NO_REPO_MESSAGE));
    container.replaceChildren(root);
    return;
  }

  const current = section(doc, "Current problem");
  if (view.problem) {
    const title = doc.createElement("h3");
    title.className = "rederive-panel-title";
    title.textContent = view.problem.title;
    const text = doc.createElement("p");
    text.textContent = view.problem.text;
    current.append(title, text);
  } else {
    current.append(muted(doc, "No problem running"));
  }

  const constraints = section(doc, "Constraints so far");
  if (view.constraints.length === 0) {
    constraints.append(muted(doc, "No constraints yet."));
  } else {
    const list = doc.createElement("ul");
    list.className = "rederive-panel-list";
    for (const constraint of view.constraints) {
      const item = doc.createElement("li");
      item.textContent = constraint;
      list.append(item);
    }
    constraints.append(list);
  }

  const attemptsSection = section(doc, "Your attempts");
  if (view.attempts.length === 0) {
    attemptsSection.append(muted(doc, "No attempts yet."));
  } else {
    const list = doc.createElement("div");
    list.className = "rederive-panel-attempts";
    for (const attempt of view.attempts) {
      const button = attemptButton(doc, attempt, state);
      list.append(button);
      state.buttons.set(attempt.id, button);
    }
    attemptsSection.append(list);
  }
  root.append(current, constraints, attemptsSection);
  container.replaceChildren(root);
  if (focusedId !== null) state.buttons.get(focusedId)?.focus({ preventScroll: true });
}

function renderError(container: HTMLElement, message: string): void {
  const root = panelRoot(container);
  root.append(muted(container.ownerDocument, message));
  container.replaceChildren(root);
}

function mountPanel(ctx: PluginFrontendContext, container: HTMLElement, context: PluginSidePanelContext): () => void {
  const containerCleanup = () => container.replaceChildren();
  if (context.surface !== "session") {
    containerCleanup();
    return containerCleanup;
  }
  const chatId = context.sessionId;
  const signal = context.signal;
  let requestId = 0;
  let rendered = false;
  let disposed = false;
  const state: RenderState = { expanded: new Set(), buttons: new Map() };

  const refresh = async () => {
    const id = ++requestId;
    try {
      const view = await ctx.call<PanelView>(OPERATIONS.getPanel, { chatId });
      if (signal.aborted || disposed || id !== requestId) return;
      renderView(container, view, state);
      rendered = true;
    } catch (error) {
      if (signal.aborted || disposed || id !== requestId) return;
      if (!rendered) renderError(container, errorMessage(error));
    }
  };

  const loading = panelRoot(container);
  loading.append(muted(container.ownerDocument, "Loading…"));
  container.replaceChildren(loading);
  const offEvent = ctx.onAppEvent((event) => {
    if (event.type === "record-changed" || event.type === "turn-started" || event.type === "turn-settled") {
      if (event.chatId === chatId) void refresh();
    }
  });
  const offNotification = ctx.onNotification((event) => {
    if (event.topic !== PANEL_REFRESH_TOPIC) return;
    const data = typeof event.data === "object" && event.data !== null ? (event.data as { chatId?: unknown }) : null;
    if (data?.chatId === chatId) void refresh();
  });
  const offResync = ctx.onResync(() => void refresh());
  void refresh();

  return () => {
    disposed = true;
    offEvent();
    offNotification();
    offResync();
    containerCleanup();
  };
}

export function registerPanel(ctx: PluginFrontendContext, icon: string): () => void {
  const panel = ctx.registerSidePanel({
    id: PANEL_ID,
    title: PANEL_TITLE,
    mount: (container, context) => mountPanel(ctx, container, context),
  });
  ctx.registerAction({
    id: PANEL_ID,
    name: PANEL_TITLE,
    icon,
    disabled: (context) => !("kind" in context) || context.kind !== "teaching",
    run: (context) => {
      if (!("kind" in context) || context.surface !== "session" || context.kind !== "teaching") return;
      panel.open(context.surfaceTarget);
    },
  });
  ctx.placeAction({ id: `${PANEL_ID}-top-bar`, actionId: PANEL_ID, location: "top-bar", sessions: ["teaching"] });
  return () => {
    panel.open();
  };
}
