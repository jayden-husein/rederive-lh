// The browser's record of the plugin's own card elements on the page, by host question ID,
// and the instant jump used by the Trail popup's "Go to question" button. Only roots handed
// to trackCard() are scrolled, inspected or focused; host page elements are never touched.

export interface TrackedCard {
  root: HTMLElement;
  questionId: string;
  answerField: (() => HTMLElement | null) | null;
}

const cards = new Map<string, TrackedCard>();
const RECHECK_FRAMES = 20;

/** Remember a drawn card element. The returned cleanup forgets only this element. */
export function trackCard(
  questionId: string,
  root: HTMLElement,
  answerField: (() => HTMLElement | null) | null = null,
): () => void {
  if (!questionId) return () => undefined;
  const entry: TrackedCard = { root, questionId, answerField };
  cards.set(questionId, entry);
  return () => {
    if (cards.get(questionId) === entry) cards.delete(questionId);
  };
}

function isLive(entry: TrackedCard): boolean {
  return cards.get(entry.questionId) === entry && entry.root.isConnected !== false;
}

/** The oldest of the Problem's cards still on the page, or null when none is. */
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

/**
 * Jump to one card: scroll it to the centre instantly, focus it or its answer field with
 * preventScroll, then re-check for about 20 frames in case the chat follows its end.
 * Re-checking stops when the card or panel goes away, or when the learner scrolls, clicks or
 * presses a key.
 */
export function goToCard(entry: TrackedCard, signal: AbortSignal): void {
  if (signal.aborted) return;
  let ignoreOwnScroll = false;
  const jump = () => {
    ignoreOwnScroll = true;
    // Never smooth: the host cancels smooth scrolls, and instant also covers reduced motion.
    entry.root.scrollIntoView({ block: "center", behavior: "instant" });
  };
  jump();
  focusCard(entry);
  const view = entry.root.ownerDocument.defaultView;
  if (!view) return;

  let frames = 0;
  let rafId: number | null = null;
  const stop = () => {
    if (rafId !== null) view.cancelAnimationFrame(rafId);
    rafId = null;
    view.removeEventListener("scroll", onScroll, true);
    view.removeEventListener("click", stop, true);
    view.removeEventListener("keydown", stop, true);
    signal.removeEventListener("abort", stop);
  };
  const onScroll = () => {
    if (ignoreOwnScroll) return;
    stop();
  };
  const tick = () => {
    rafId = null;
    ignoreOwnScroll = false;
    if (frames >= RECHECK_FRAMES || signal.aborted || !isLive(entry)) {
      stop();
      return;
    }
    frames++;
    if (isOutsideWindow(entry.root)) jump();
    rafId = view.requestAnimationFrame(tick);
  };
  view.addEventListener("scroll", onScroll, true);
  view.addEventListener("click", stop, true);
  view.addEventListener("keydown", stop, true);
  signal.addEventListener("abort", stop, { once: true });
  rafId = view.requestAnimationFrame(tick);
}
