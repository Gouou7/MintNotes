import type { DiagnosticStorage } from "../../storage/diagnostics";
import { diagnosticEvent, diagnosticVersion, isDiagnosticCancellation, type DiagnosticEvent, type DiagnosticIncident } from "./events";

type EventInput = Omit<DiagnosticEvent, "at" | "outcome">;
const MAX_RECENT = 100;
const MAX_CONTEXT = 20;
const MAX_VISIBLE = 100;
const MAX_AGE = 7 * 86_400_000;
const reportedFailures = new WeakSet<object>();

export function diagnosticAlreadyReported(error: unknown) {
  return !!error && typeof error === "object" && reportedFailures.has(error);
}

/** Each unlocked workspace owns its memory. Scope keys never leave this object. */
export class DiagnosticLog {
  private recent: { scope: string; event: DiagnosticEvent }[] = [];
  private open = new Map<string, DiagnosticIncident>();
  private visible = new Map<string, DiagnosticIncident>();
  private pending = new Map<string, DiagnosticIncident>();
  private listeners = new Set<(reset: boolean) => void>();
  private generation: string | null = null;
  private revision = 0;
  private closed = false;
  private clearing = false;
  private draining = false;
  private timer?: ReturnType<typeof setTimeout>;
  private watch?: ReturnType<DiagnosticStorage["watchGeneration"]>;
  private opening?: Promise<void>;
  private unavailable = false;

  constructor(private readonly storage: DiagnosticStorage) {
    // Schedule storage work after the session has opened and outside any caller transaction.
    this.schedule();
  }

  private notify(reset = false) {
    for (const listener of this.listeners) listener(reset);
  }

  subscribe = (listener: (reset: boolean) => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private reset() {
    this.revision += 1;
    this.recent = [];
    this.open.clear();
    this.visible.clear();
    this.pending.clear();
    this.storage.dropCache();
  }

  private append(scope: string, event: DiagnosticEvent) {
    this.recent.push({ scope, event });
    if (this.recent.length > MAX_RECENT) this.recent.shift();
  }

  observe(scope: string, input: Omit<DiagnosticEvent, "at">) {
    if (this.closed || this.clearing) return;
    const event = diagnosticEvent(input);
    if (event) this.append(scope, event);
  }

  fail(scope: string, input: EventInput, after = 1, error?: unknown) {
    if (this.closed || this.clearing || isDiagnosticCancellation(error)) return;
    if (error && typeof error === "object") reportedFailures.add(error);
    const failure = diagnosticEvent({ ...input, outcome: "failed" });
    if (!failure) return;
    const previous = this.open.get(scope);
    const existing = previous && failure.at - previous.lastAt < MAX_AGE ? previous : undefined;
    const context = this.recent.filter((entry) => entry.scope === scope).slice(-MAX_CONTEXT).map((entry) => entry.event);
    const incident: DiagnosticIncident = {
      id: existing?.id ?? crypto.randomUUID(),
      version: diagnosticVersion,
      firstAt: existing?.firstAt ?? failure.at,
      lastAt: failure.at,
      failures: (existing?.failures ?? 0) + 1,
      failure,
      context: [...(existing?.context ?? []), ...context]
        .filter((event, index, events) => events.indexOf(event) === index).slice(-MAX_CONTEXT)
    };
    this.append(scope, failure);
    this.open.delete(scope);
    this.open.set(scope, incident);
    if (this.open.size > MAX_VISIBLE) this.open.delete(this.open.keys().next().value!);
    if (incident.failures >= after || this.visible.has(incident.id)) this.retain(incident);
  }

  recover(scope: string, input: EventInput) {
    if (this.closed || this.clearing) return;
    const event = diagnosticEvent({ ...input, outcome: "ok" });
    if (!event) return;
    this.append(scope, event);
    const incident = this.open.get(scope);
    this.open.delete(scope);
    if (incident && this.visible.has(incident.id) && event.at - incident.lastAt < MAX_AGE) {
      const context = this.recent.filter((entry) => entry.scope === scope).slice(-MAX_CONTEXT).map((entry) => entry.event);
      this.retain({ ...incident, lastAt: event.at, recoveredAt: event.at,
        context: [...incident.context, ...context].filter((entry, index, events) => events.indexOf(entry) === index).slice(-MAX_CONTEXT) });
    }
  }

  recentIncident(scope: string) {
    const incident = this.open.get(scope);
    return incident && this.visible.has(incident.id) ? incident : undefined;
  }

  private retain(incident: DiagnosticIncident) {
    this.visible.delete(incident.id);
    this.visible.set(incident.id, incident);
    this.pending.set(incident.id, incident);
    if (this.visible.size > MAX_VISIBLE) this.visible.delete(this.visible.keys().next().value!);
    if (this.pending.size > MAX_VISIBLE) this.pending.delete(this.pending.keys().next().value!);
    this.schedule();
    this.notify();
  }

  private schedule() {
    if (this.closed || this.clearing || this.draining || this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.drain();
    }, 0);
  }

  private async initialize() {
    if (this.watch || this.closed) return;
    this.opening ??= this.openStorage().finally(() => { this.opening = undefined; });
    return this.opening;
  }

  private async openStorage() {
    if (this.watch || this.closed) return;
    const generation = await this.storage.initialize(() => !this.closed);
    if (this.closed) return;
    this.generation = generation;
    this.watch = this.storage.watchGeneration((current) => {
      if (current === this.generation || this.closed) return;
      this.generation = current;
      this.reset();
      this.notify(true);
    });
  }

  private async drain() {
    this.draining = true;
    try {
      await this.initialize();
      while (this.generation && this.pending.size && !this.closed && !this.clearing) {
        const [id, incident] = this.pending.entries().next().value!;
        this.pending.delete(id);
        const revision = this.revision;
        await this.storage.write(incident, this.generation, () => !this.closed && revision === this.revision);
        if (revision === this.revision) this.unavailable = false;
      }
    } catch {
      this.unavailable = true;
      this.pending.clear();
      this.notify();
    } finally {
      this.draining = false;
    }
  }

  async list() {
    const revision = this.revision;
    let stored: DiagnosticIncident[] = [];
    let unreadable = false;
    try {
      await this.initialize();
      if (this.generation && !this.closed) {
        stored = await this.storage.list(this.generation, () => !this.closed && this.revision === revision, () => { unreadable = true; });
      }
    } catch { this.unavailable = true; }
    if (this.closed || this.revision !== revision) return { records: [], unavailable: this.unavailable };
    const combined = new Map(stored.map((item) => [item.id, item]));
    const cutoff = Date.now() - MAX_AGE;
    for (const incident of this.visible.values()) if (incident.lastAt >= cutoff) combined.set(incident.id, incident);
    const records = [...combined.values()].sort((a, b) => b.lastAt - a.lastAt).slice(0, MAX_VISIBLE);
    return { records, unavailable: this.unavailable || unreadable };
  }

  async clear() {
    if (this.closed || this.clearing) return false;
    this.clearing = true;
    this.reset();
    this.notify(true);
    try {
      await this.initialize();
      if (this.generation) this.generation = await this.storage.clear(this.generation);
      return !this.closed;
    } catch {
      this.unavailable = true;
      return false;
    } finally {
      this.clearing = false;
      this.notify();
    }
  }

  dispose() {
    this.closed = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.watch?.unsubscribe();
    this.reset();
    this.generation = null;
    this.listeners.clear();
  }
}
