// The Rederive side panel: the current problem, the constraints given so far, the
// learner's attempts, finished and skipped problems, and the log dialog button. All text
// is plain text, styled with host theme tokens in one column.
import type {
  PluginButtonProps,
  PluginFrontendContext,
  PluginSidePanelContext,
  PluginWidgetHandle,
} from "learnharness-plugin-api";
import { TONE_COLORS } from "./design-view.ts";
import {
  errorMessage,
  NO_REPO_MESSAGE,
  OPERATIONS,
  PANEL_REFRESH_TOPIC,
  PANEL_TITLE,
  type LogView,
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

function textList(doc: Document, items: string[]): HTMLUListElement {
  const list = doc.createElement("ul");
  list.className = "rederive-panel-list";
  for (const item of items) {
    const li = doc.createElement("li");
    li.textContent = item;
    list.append(li);
  }
  return list;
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

function renderView(
  content: HTMLElement,
  view: PanelView,
  state: RenderState,
  setLogButton: (visible: boolean) => void,
): void {
  const doc = content.ownerDocument;
  const focusedId = [...state.buttons].find(([, button]) => button === doc.activeElement)?.[0] ?? null;
  state.buttons.clear();

  if (view.repoName === null) {
    content.replaceChildren(muted(doc, NO_REPO_MESSAGE));
    setLogButton(false);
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
    constraints.append(textList(doc, view.constraints));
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

  const finished = section(doc, "Finished");
  if (view.finished.length === 0) {
    finished.append(muted(doc, "No finished problems yet."));
  } else {
    const list = doc.createElement("ul");
    list.className = "rederive-panel-list";
    for (const problem of view.finished) {
      const item = doc.createElement("li");
      item.textContent = problem.title;
      if (problem.explained) {
        const mark = doc.createElement("span");
        mark.className = "rederive-panel-explained";
        mark.textContent = " explained";
        item.append(mark);
      }
      list.append(item);
    }
    finished.append(list);
  }

  const skipped = section(doc, "Skipped");
  if (view.skipped.length === 0) {
    skipped.append(muted(doc, "No skipped problems yet."));
  } else {
    skipped.append(textList(doc, view.skipped));
  }

  content.replaceChildren(current, constraints, attemptsSection, finished, skipped);
  setLogButton(true);
  if (focusedId !== null) state.buttons.get(focusedId)?.focus({ preventScroll: true });
}

function renderError(content: HTMLElement, message: string, setLogButton: (visible: boolean) => void): void {
  content.replaceChildren(muted(content.ownerDocument, message));
  setLogButton(false);
}

/** Read-only dialog with this chat's log: its path, a copy button and the text. */
function openLogDialog(ctx: PluginFrontendContext, chatId: string): void {
  const dialog = ctx.ui.openDialog(
    {
      title: "Rederive log",
      content: (container, signal) => {
        const doc = container.ownerDocument;
        const heading = doc.createElement("h2");
        heading.textContent = "Rederive log";
        const where = doc.createElement("p");
        // Long Windows paths have no spaces to break at. Small and muted, like a native caption.
        where.style.cssText = "overflow-wrap:anywhere;font-size:0.875rem;color:var(--muted-foreground)";
        const body = doc.createElement("pre");
        // The dialog inherits the UI font (JetBrains Mono), which read as bold for a page of notes
        // (in-app test, 2026-11-15): the log uses the prose font the chat's text uses.
        // In its own box, set apart from the path above and the buttons below.
        body.style.cssText =
          "white-space:pre-wrap;overflow-wrap:anywhere;max-height:55vh;overflow:auto;margin:12px 0;font-weight:400;" +
          "font-family:var(--font-prose);font-size:var(--lh-prose-size);line-height:var(--lh-prose-leading);" +
          "padding:12px 14px;border:1px solid var(--border);border-radius:8px;background:var(--background)";
        const buttons = doc.createElement("div");
        buttons.style.cssText = "display:flex;gap:8px;justify-content:flex-end;margin-top:12px";
        const copySlot = doc.createElement("div");
        const closeSlot = doc.createElement("div");
        buttons.append(copySlot, closeSlot);
        container.append(heading, where, body, buttons);
        where.textContent = "Loading…";
        ctx.ui.mountButton(closeSlot, { label: "Close", onClick: () => dialog.dispose() }, { signal });

        void ctx
          .call<LogView>(OPERATIONS.getLog, { chatId })
          .then((log) => {
            if (signal.aborted) return;
            if (!log.path) {
              where.textContent = NO_REPO_MESSAGE;
              return;
            }
            // textContent only: the log holds model-written notes, never rendered as HTML.
            where.textContent = `${log.repoName}: ${log.path}`;
            body.textContent = log.text.trim() || "Nothing logged yet.";
            if (log.archived.length) {
              const note = doc.createElement("p");
              note.style.cssText = where.style.cssText;
              note.textContent = `Logs from before a map rebuild sit in the same folder: ${log.archived.join(", ")}.`;
              container.insertBefore(note, buttons);
            }
            const path = log.path;
            const copy = ctx.ui.mountButton(
              copySlot,
              {
                label: "Copy path",
                variant: "ghost",
                onClick: async () => {
                  try {
                    await navigator.clipboard.writeText(path);
                    copy.update({ label: "Copied" });
                  } catch {
                    copy.update({ label: "Couldn't copy" });
                  }
                },
              },
              { signal },
            );
          })
          .catch((error: unknown) => {
            if (!signal.aborted) where.textContent = errorMessage(error);
          });
        return () => container.replaceChildren();
      },
    },
    { signal: ctx.signal },
  );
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
  let logButton: PluginWidgetHandle<PluginButtonProps> | null = null;
  const state: RenderState = { expanded: new Set(), buttons: new Map() };

  const doc = container.ownerDocument;
  const root = panelRoot(container);
  const content = doc.createElement("div");
  content.className = "rederive-panel-content";
  const footer = doc.createElement("div");
  footer.className = "rederive-panel-footer";
  footer.style.display = "none";
  const buttonSlot = doc.createElement("div");
  footer.append(buttonSlot);
  root.append(content, footer);
  container.replaceChildren(root);

  const setLogButton = (visible: boolean) => {
    if (visible && logButton === null) {
      footer.style.display = "";
      logButton = ctx.ui.mountButton(
        buttonSlot,
        { label: "Open full log", onClick: () => openLogDialog(ctx, chatId) },
        { signal },
      );
    } else if (!visible && logButton !== null) {
      logButton.dispose();
      logButton = null;
      buttonSlot.replaceChildren();
      footer.style.display = "none";
    }
  };

  const refresh = async () => {
    const id = ++requestId;
    try {
      const view = await ctx.call<PanelView>(OPERATIONS.getPanel, { chatId });
      if (signal.aborted || disposed || id !== requestId) return;
      renderView(content, view, state, setLogButton);
      rendered = true;
    } catch (error) {
      if (signal.aborted || disposed || id !== requestId) return;
      if (!rendered) renderError(content, errorMessage(error), setLogButton);
    }
  };

  content.replaceChildren(muted(doc, "Loading…"));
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
    logButton?.dispose();
    logButton = null;
    containerCleanup();
  };
}

export function registerPanel(ctx: PluginFrontendContext, icon: string): void {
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
}
