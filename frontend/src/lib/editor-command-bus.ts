export interface EditorCommand<T> {
  readonly label: string;
  apply(current: T): T;
}

interface HistoryEntry<T> {
  command: EditorCommand<T>;
  before: T;
  after: T;
}

const clone = <T>(value: T): T => structuredClone(value);
const equal = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Applies reversible document commands and keeps a bounded, redo-aware history. */
export class EditorCommandBus<T> {
  private entries: HistoryEntry<T>[] = [];
  private cursor = 0;
  private state: T;
  private readonly listeners = new Set<(state: T) => void>();

  constructor(initialState: T, private readonly limit = 50) {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError('History limit must be positive');
    this.state = clone(initialState);
  }

  get current(): T { return clone(this.state); }
  get canUndo(): boolean { return this.cursor > 0; }
  get canRedo(): boolean { return this.cursor < this.entries.length; }
  get undoLabel(): string | null { return this.canUndo ? this.entries[this.cursor - 1].command.label : null; }
  get redoLabel(): string | null { return this.canRedo ? this.entries[this.cursor].command.label : null; }

  subscribe(listener: (state: T) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  execute(command: EditorCommand<T>): T {
    const before = clone(this.state);
    const after = clone(command.apply(clone(before)));
    if (equal(before, after)) return clone(this.state);
    this.entries = this.entries.slice(0, this.cursor);
    this.entries.push({ command, before, after });
    if (this.entries.length > this.limit) this.entries.shift();
    this.cursor = this.entries.length;
    this.state = after;
    this.emit();
    return clone(this.state);
  }

  undo(): T | null {
    if (!this.canUndo) return null;
    this.cursor -= 1;
    this.state = clone(this.entries[this.cursor].before);
    this.emit();
    return clone(this.state);
  }

  redo(): T | null {
    if (!this.canRedo) return null;
    this.state = clone(this.entries[this.cursor].after);
    this.cursor += 1;
    this.emit();
    return clone(this.state);
  }

  /** A reopen, remote replacement or explicit recovery starts a fresh history. */
  reset(state: T): void {
    this.state = clone(state);
    this.entries = [];
    this.cursor = 0;
    this.emit();
  }

  private emit(): void {
    const snapshot = this.current;
    this.listeners.forEach(listener => listener(snapshot));
  }
}

export class ReplaceDocumentCommand<T> implements EditorCommand<T> {
  readonly label: string;
  constructor(private readonly snapshot: T, label = 'Edit document') {
    this.label = label;
  }
  apply(): T { return clone(this.snapshot); }
}
