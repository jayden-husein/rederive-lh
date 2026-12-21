// A stand-in DOM for the browser code's tests: only the element calls design-view.ts,
// panel-view.ts and main.ts make. Focus is simplified here; what a real browser adds
// (maxLength while typing, the capture order of key handlers) is checked in the app.

type Listener = (event: unknown) => void;

export class FakeElement {
  readonly ownerDocument: FakeDocument;
  readonly tagName: string;
  parent: FakeElement | null = null;
  children: FakeElement[] = [];
  style: Record<string, string> = {};
  className = "";
  value = "";
  textContent = "";
  type = "";
  checked = false;
  disabled = false;
  scrollTop = 0;
  tabIndex = 0;
  isConnected = true;
  focusOptions: { preventScroll?: boolean } | null = null;
  scrollCalls: { block?: string; behavior?: string }[] = [];
  dispatchedEvents: unknown[] = [];
  rect = { top: 0, bottom: 100, left: 0, right: 100 };
  private attributes = new Map<string, string>();
  private listeners = new Map<string, Listener[]>();

  constructor(ownerDocument: FakeDocument, tagName: string) {
    this.ownerDocument = ownerDocument;
    this.tagName = tagName;
  }
  private detach(): void {
    if (!this.parent) return;
    const at = this.parent.children.indexOf(this);
    if (at !== -1) this.parent.children.splice(at, 1);
    this.parent = null;
  }
  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.detach();
      node.parent = this;
      this.children.push(node);
    }
  }
  remove(): void {
    this.detach();
  }
  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parent = null;
    this.children = [];
    if (nodes.length === 0) this.scrollTop = 0;
    this.append(...nodes);
  }
  insertBefore(node: FakeElement, reference: FakeElement | null): void {
    if (reference === null) {
      this.append(node);
      return;
    }
    node.detach();
    const at = this.children.indexOf(reference);
    if (at === -1) throw new Error("insertBefore: reference is not a child");
    node.parent = this;
    this.children.splice(at, 0, node);
  }
  contains(node: FakeElement | null): boolean {
    for (let n = node; n; n = n.parent) if (n === this) return true;
    return false;
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  focus(options?: { preventScroll?: boolean }): void {
    if (!this.disabled) {
      this.ownerDocument.activeElement = this;
      this.focusOptions = options ?? null;
    }
  }
  scrollIntoView(options: { block?: string; behavior?: string } = {}): void {
    this.scrollCalls.push({ ...options });
  }
  dispatchEvent(event: unknown): boolean {
    this.dispatchedEvents.push(event);
    return true;
  }
  getBoundingClientRect(): { top: number; bottom: number; left: number; right: number } {
    return this.rect;
  }
  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  /** Run this element's own listeners for `type` (no bubbling). */
  fire(type: string, event: unknown = { target: this }): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
  /** This element and everything under it with that tag, in document order. */
  findAll(tagName: string): FakeElement[] {
    return [...(this.tagName === tagName ? [this] : []), ...this.children.flatMap((c) => c.findAll(tagName))];
  }
}

export class FakeDocument {
  /** The focused element; focus() moves it here. */
  activeElement: FakeElement | null = null;
  /** The window's keydown listeners. */
  readonly keydown: Listener[] = [];
  private windowListeners = new Map<string, Listener[]>();
  private frames = new Map<number, (time: number) => void>();
  private nextFrameId = 1;
  readonly defaultView = {
    innerWidth: 1024,
    innerHeight: 768,
    addEventListener: (type: string, listener: Listener) => {
      if (type === "keydown") {
        this.keydown.push(listener);
        return;
      }
      this.windowListeners.set(type, [...(this.windowListeners.get(type) ?? []), listener]);
    },
    removeEventListener: (type: string, listener: Listener) => {
      if (type === "keydown") {
        const at = this.keydown.indexOf(listener);
        if (at !== -1) this.keydown.splice(at, 1);
        return;
      }
      const list = this.windowListeners.get(type);
      if (!list) return;
      const at = list.indexOf(listener);
      if (at !== -1) list.splice(at, 1);
    },
    requestAnimationFrame: (callback: (time: number) => void) => {
      const id = this.nextFrameId++;
      this.frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      this.frames.delete(id);
    },
  };
  createElement(tagName: string): FakeElement {
    return new FakeElement(this, tagName);
  }
  /** Press a key with the focus on `target`; true when a listener claimed it. */
  press(key: string, target: FakeElement): boolean {
    let claimed = false;
    let stopped = false;
    const event = {
      key, target, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false,
      preventDefault: () => { claimed = true; },
      stopPropagation: () => { stopped = true; },
    };
    for (const listener of [...this.keydown]) listener(event);
    if (!stopped) target.fire("keydown", event);
    return claimed;
  }
  /** Run the window listeners for `type`. */
  fireWindow(type: string): void {
    if (type === "keydown") {
      for (const listener of [...this.keydown]) listener({ type });
      return;
    }
    for (const listener of [...(this.windowListeners.get(type) ?? [])]) listener({ type });
  }
  /** Run the callbacks queued for the next animation frame once. */
  nextAnimationFrame(time = 0): void {
    const callbacks = [...this.frames.values()];
    this.frames.clear();
    for (const callback of callbacks) callback(time);
  }
  /** Number of live window listeners for `type`. */
  windowListenerCount(type: string): number {
    if (type === "keydown") return this.keydown.length;
    return this.windowListeners.get(type)?.length ?? 0;
  }
}

export class FakeWheelEvent {
  readonly type: string;
  readonly deltaY: number;
  readonly bubbles: boolean;

  constructor(type: string, init: { deltaY?: number; bubbles?: boolean } = {}) {
    this.type = type;
    this.deltaY = init.deltaY ?? 0;
    this.bubbles = init.bubbles ?? false;
  }
}

// design-view.ts checks `event.target instanceof Node`; question-cards.ts dispatches a WheelEvent.
(globalThis as { Node?: unknown }).Node = FakeElement;
(globalThis as { WheelEvent?: unknown }).WheelEvent ??= FakeWheelEvent;
