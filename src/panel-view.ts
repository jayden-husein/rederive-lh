// The Rederive side panel: the current problem and the constraints given so far.
// All text is plain text, styled with host theme tokens in one wrapping column.
import type { PluginFrontendContext, PluginSidePanelContext } from "learnharness-plugin-api";
import { errorMessage, NO_REPO_MESSAGE, OPERATIONS, PANEL_TITLE, type PanelView } from "./names.ts";

const PANEL_ID = "rederive-panel";

function muted(doc: Document, text: string): HTMLElement {
  const p = doc.createElement("p");
  p.className = "rederive-panel-muted";
  p.textContent = text;
  return p;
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

function renderView(container: HTMLElement, view: PanelView): void {
  const doc = container.ownerDocument;
  const root = doc.createElement("div");
  root.className = "rederive-panel";
  container.replaceChildren();
  container.append(root);

  if (view.repoName === null) {
    root.append(muted(doc, NO_REPO_MESSAGE));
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
  root.append(current, constraints);
}

function renderError(container: HTMLElement, message: string): void {
  const doc = container.ownerDocument;
  const root = doc.createElement("div");
  root.className = "rederive-panel";
  const p = doc.createElement("p");
  p.className = "rederive-panel-muted";
  p.textContent = message;
  root.append(p);
  container.replaceChildren();
  container.append(root);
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

  const refresh = async () => {
    const id = ++requestId;
    try {
      const view = await ctx.call<PanelView>(OPERATIONS.getPanel, { chatId });
      if (signal.aborted || disposed || id !== requestId) return;
      renderView(container, view);
      rendered = true;
    } catch (error) {
      if (signal.aborted || disposed || id !== requestId) return;
      if (!rendered) renderError(container, errorMessage(error));
    }
  };

  container.replaceChildren();
  container.append(muted(container.ownerDocument, "Loading…"));
  // Feature-detect host listeners so a cut-down test or older host still renders.
  const offEvent = typeof ctx.onAppEvent === "function"
    ? ctx.onAppEvent((event) => {
        if (event.type === "record-changed" || event.type === "turn-started" || event.type === "turn-settled") {
          if (event.chatId === chatId) void refresh();
        }
      })
    : () => undefined;
  const offResync = typeof ctx.onResync === "function" ? ctx.onResync(() => void refresh()) : () => undefined;
  void refresh();

  return () => {
    disposed = true;
    offEvent();
    offResync();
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
