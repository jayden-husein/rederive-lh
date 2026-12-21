// A stand-in DOM for the browser code's tests: only the element calls design-view.ts
// and main.ts make. Focus is simplified here; what a real browser adds (maxLength while
// typing, the capture order of key handlers) is checked in the app.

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
  focusOptions: { preventScroll?: boolean } | null = null;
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
  readonly defaultView = {
    addEventListener: (type: string, listener: Listener) => {
      if (type === "keydown") this.keydown.push(listener);
    },
    removeEventListener: (_type: string, listener: Listener) => {
      this.keydown.splice(this.keydown.indexOf(listener), 1);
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
}

// design-view.ts checks `event.target instanceof Node`.
(globalThis as { Node?: unknown }).Node = FakeElement;
