// PROTOTYPE for #22, never merged: tracks the plugin's own card elements and scrolls to them.
import type { PluginFrontendContext } from "learnharness-plugin-api";

interface Tracked { root: HTMLElement; id: string; kind: string; seq: number }
const cards = new Set<Tracked>();
const listeners = new Set<() => void>();
let seq = 0;
const changed = () => { for (const l of listeners) l(); };

export function track(root: HTMLElement, id: string, kind: string): () => void {
  const entry = { root, id, kind, seq: ++seq };
  cards.add(entry);
  changed();
  return () => { cards.delete(entry); changed(); };
}

function go(entry: Tracked): void {
  const smooth = !entry.root.ownerDocument.defaultView?.matchMedia("(prefers-reduced-motion: reduce)").matches;
  entry.root.tabIndex = -1;
  entry.root.scrollIntoView({ block: "center", behavior: smooth ? "smooth" : "auto" });
  entry.root.focus({ preventScroll: true });
}

export function mountProto(ctx: PluginFrontendContext, parent: HTMLElement, signal: AbortSignal): void {
  if (typeof parent.prepend !== "function") return; // the test DOM has no prepend
  const doc = parent.ownerDocument;
  const box = doc.createElement("div");
  box.className = "proto-list";
  parent.prepend(box);
  const draw = () => {
    box.replaceChildren(...[...cards].map((entry) => {
      const b = doc.createElement("button");
      b.type = "button";
      b.className = "proto-open";
      b.dataset.id = entry.id;
      b.textContent = `[${entry.kind} ${entry.id.slice(-4)}] `;
      b.addEventListener("click", () => {
        const pop = ctx.ui.openPopover(b, { title: "Card", align: "left", content: (c) => {
          const g = c.ownerDocument.createElement("button");
          g.type = "button";
          g.className = "proto-go";
          g.textContent = "Go to question";
          g.addEventListener("click", () => { pop.dispose(); go(entry); });
          c.append(g);
          return () => c.replaceChildren();
        } }, { signal });
      });
      return b;
    }));
  };
  listeners.add(draw);
  signal.addEventListener("abort", () => listeners.delete(draw), { once: true });
  draw();
  Object.assign(doc.defaultView!, { __cards: () => [...cards].map((c) => ({ id: c.id, kind: c.kind, seq: c.seq, connected: c.root.isConnected, height: Math.round(c.root.getBoundingClientRect().height), top: Math.round(c.root.getBoundingClientRect().top) })) });
}
