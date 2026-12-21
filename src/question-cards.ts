// Tracks only the plugin's own card roots by host question ID; host page elements are never touched.

interface TrackedCard {
  root: HTMLElement;
  questionId: string;
  answerField: (() => HTMLElement | null) | null;
}

const cards = new Map<string, TrackedCard>();
const RECHECK_MS = 350;

export function trackCard(
  questionId: string,
  root: HTMLElement,
  answerField: (() => HTMLElement | null) | null = null,
): () => void {
  if (!questionId) return () => undefined;
  const entry: TrackedCard = { root, questionId, answerField };
  cards.set(questionId, entry);
  return () => {
    // Remove by identity so an old element's disposal never forgets a newer card with the same ID.
    if (cards.get(questionId) === entry) cards.delete(questionId);
  };
}

function isLive(entry: TrackedCard): boolean {
  return cards.get(entry.questionId) === entry && entry.root.isConnected;
}

export function oldestCardOnPage(cardIds: readonly string[]): TrackedCard | null {
  for (const questionId of cardIds) {
    const entry = cards.get(questionId);
    if (entry && isLive(entry)) return entry;
  }
  return null;
}

function focusCard(entry: TrackedCard): void {
  entry.root.tabIndex = -1;
  const field = entry.answerField?.();
  if (field && entry.root.contains(field) && (field as { disabled?: boolean }).disabled !== true) {
    field.focus({ preventScroll: true });
    return;
  }
  entry.root.focus({ preventScroll: true });
}

function isOutsideWindow(root: HTMLElement): boolean {
  const view = root.ownerDocument.defaultView;
  if (!view) return false;
  const rect = root.getBoundingClientRect();
  return rect.top < 0 || rect.bottom > view.innerHeight || rect.left < 0 || rect.right > view.innerWidth;
}

export function goToCard(entry: TrackedCard, signal: AbortSignal): void {
  if (signal.aborted) return;
  // The host leaves follow-the-end mode only when it sees the learner scroll up, and a
  // scripted jump often does not count. If a later LearnHarness ignores this wheel event,
  // the jump still happens but may drift.
  entry.root.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true }));
  const jump = () => {
    // Never smooth: the host cancels smooth scrolls, and instant also covers reduced motion.
    entry.root.scrollIntoView({ block: "center", behavior: "instant" });
  };
  jump();
  focusCard(entry);
  const view = entry.root.ownerDocument.defaultView;
  if (!view) return;

  let startedAt: number | null = null;
  let rafId: number | null = null;
  const stop = () => {
    if (rafId !== null) view.cancelAnimationFrame(rafId);
    rafId = null;
    view.removeEventListener("wheel", stop, true);
    view.removeEventListener("touchmove", stop, true);
    view.removeEventListener("pointerdown", stop, true);
    view.removeEventListener("keydown", stop, true);
    signal.removeEventListener("abort", stop);
  };
  const tick = (now: number) => {
    rafId = null;
    startedAt ??= now;
    if (now - startedAt > RECHECK_MS || signal.aborted || !isLive(entry)) {
      stop();
      return;
    }
    if (isOutsideWindow(entry.root)) jump();
    rafId = view.requestAnimationFrame(tick);
  };
  // Do not stop on scroll: the host's own follow-the-end scroll is what the re-check is for.
  // Stop on the learner's own input instead; these listeners attach after the opening event.
  view.addEventListener("wheel", stop, true);
  view.addEventListener("touchmove", stop, true);
  view.addEventListener("pointerdown", stop, true);
  view.addEventListener("keydown", stop, true);
  signal.addEventListener("abort", stop, { once: true });
  rafId = view.requestAnimationFrame(tick);
}
