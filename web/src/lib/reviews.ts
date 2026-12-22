// The review log on this device (M5): answers are written to IndexedDB at once (so airplane mode loses
// nothing), sent to the server when it is reachable, and answers made on the other device are fetched.
// The schedule is recomputed from the whole log after every change (lib/srs.ts); for a personal log of
// a few thousand answers that takes milliseconds.
import { useSyncExternalStore } from "react";
import { saveReviews } from "./db";
import { store } from "./store";
import { buildCards, chunk, DEFAULT_SETTINGS, replay, scheduler, type Card, type Review, type Schedule, type Settings } from "./srs";
import { uid } from "./text";

const LS_KEY = "quaderno.reviews.v1"; // only where IndexedDB is blocked
const SYNC_EVERY_MS = 60_000;

export class Reviews {
  reviews: Review[] = [];
  settings: Settings = { ...DEFAULT_SETTINGS };
  sched: Schedule = { states: new Map(), reps: new Map() };
  cards: Card[] = [];
  ready = false;
  private lastSeq = 0;
  private busy = false;
  private version = 0;
  private cardsFor = -1; // store.version the cards were built from
  private listeners = new Set<() => void>();

  async start() {
    const db = store.db;
    if (db) {
      this.reviews = await db.reviews.toArray();
      const meta = await db.meta.bulkGet(["srs_settings", "srs_last_seq"]);
      this.settings = { ...DEFAULT_SETTINGS, ...((meta[0]?.value as Settings | undefined) ?? {}) };
      this.lastSeq = (meta[1]?.value as number | undefined) ?? 0;
    } else {
      try {
        const saved = JSON.parse(localStorage.getItem(LS_KEY) || "{}");
        this.reviews = saved.reviews ?? [];
        this.settings = { ...DEFAULT_SETTINGS, ...(saved.settings ?? {}) };
        this.lastSeq = saved.lastSeq ?? 0;
      } catch { /* start empty */ }
    }
    await this.recompute();
    this.ready = true;
    this.emit();
    // Lessons change (a new word, a fixed translation): rebuild the cards, the answers stay.
    store.subscribe(() => { if (store.version !== this.cardsFor) this.emit(); });
    void this.syncNow();
    setInterval(() => { if (document.visibilityState === "visible") void this.syncNow(); }, SYNC_EVERY_MS);
    window.addEventListener("online", () => void this.syncNow());
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void this.syncNow(); });
  }

  /** Cards from the current lessons (cached until the lessons change). */
  allCards(): Card[] {
    if (store.version !== this.cardsFor) { this.cards = buildCards(store.state); this.cardsFor = store.version; }
    return this.cards;
  }

  private async recompute() {
    this.sched = replay(await scheduler(this.settings.retention), this.reviews);
  }

  /** Save one answer. It counts at once; the server gets it on the next sync.
   * Rejects when the answer could not be stored (IndexedDB or localStorage full): it is then not in the log
   * either, so the caller can tell the user instead of moving on to the next card. */
  async answer(card: Card, rating: Review["rating"], extra: { answer?: string | null; duration_ms?: number } = {}) {
    const r: Review = { id: uid(), card_id: card.id, rating, reviewed_at: new Date().toISOString(), mode: card.mode, answer: extra.answer ?? null, duration_ms: Math.max(0, Math.round(extra.duration_ms ?? 0)) };
    this.reviews.push(r);
    try { await this.persist([r]); }
    catch (e) { this.reviews = this.reviews.filter((x) => x !== r); throw e; }
    await this.recompute();
    this.emit();
    void this.syncNow();
    return r;
  }

  async saveSettings(next: Partial<Settings>) {
    this.settings = { ...this.settings, ...next };
    if (store.db) await store.db.meta.put({ key: "srs_settings", value: { ...this.settings } }).catch(() => {});
    else try { this.persistLs(); } catch { /* full: the setting holds for this session */ }
    await this.recompute();
    this.emit();
  }

  /** Answers the server has not got yet. */
  pending(): number {
    return this.reviews.filter((r) => r.seq === undefined).length;
  }

  /** Write answers to this device. Errors are left to the caller: an answer that was not stored must not count. */
  private async persist(rows: Review[]) {
    if (store.db) { await store.db.reviews.bulkPut(rows.map((r) => ({ ...r }))); return; }
    this.persistLs();
  }

  private persistLs() {
    // Throws when localStorage is full or blocked, like a failed IndexedDB write does.
    localStorage.setItem(LS_KEY, JSON.stringify({ reviews: this.reviews, settings: this.settings, lastSeq: this.lastSeq }));
  }

  /** Send our new answers, then fetch everything newer than what we have. Quiet when there is no server. */
  async syncNow() {
    if (this.busy) return;
    this.busy = true;
    try {
      const unsent = this.reviews.filter((r) => r.seq === undefined);
      // The server takes at most SYNC_BATCH answers in one request; more go in several.
      for (const batch of chunk(unsent)) {
        const res = await fetch("/api/reviews", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reviews: batch.map(({ seq: _s, ...r }) => r) }) });
        if (!res.ok || !(res.headers.get("content-type") || "").includes("json")) return;
      }
      let more = true;
      let got = false;
      let cursor = this.lastSeq;
      while (more) {
        const res = await fetch(`/api/reviews?after=${cursor}`);
        if (!res.ok || !(res.headers.get("content-type") || "").includes("json")) break;
        const page = (await res.json()) as { reviews: Review[]; more: boolean };
        // The page as it enters the log: other devices' answers, and our own with the seq the server gave them.
        const byId = new Map(this.reviews.map((r) => [r.id, r] as const));
        const rows: Review[] = [];
        let seq = cursor;
        for (const r of page.reviews) {
          seq = Math.max(seq, r.seq ?? 0);
          const mine = byId.get(r.id);
          if (mine && mine.seq !== undefined) continue;
          const row = mine ? { ...mine, seq: r.seq } : r;
          byId.set(r.id, row);
          rows.push(row);
        }
        // Stored page by page, the cursor in the same write. A page that is not written is fetched again from
        // the old cursor: nothing already fetched is lost behind a cursor that moved on, and a page that fails
        // to arrive (the `break` above) does not undo the pages before it.
        if (store.db && (rows.length || seq !== cursor)) await saveReviews(store.db, rows, seq);
        if (rows.length) {
          // Merged into the log as it is now, not copied from `byId`: an answer given while the page was being
          // written is in this.reviews already and must stay there.
          const fresh = new Map(rows.map((x) => [x.id, x] as const));
          const have = new Set(this.reviews.map((x) => x.id));
          this.reviews = [...this.reviews.map((x) => fresh.get(x.id) ?? x), ...rows.filter((x) => !have.has(x.id))];
        }
        this.lastSeq = seq;
        if (!store.db) { try { this.persistLs(); } catch { /* keep the in-memory sync moving */ } } // without IndexedDB the log lives in memory: this copies it, cursor included
        cursor = seq;
        got = true;
        more = page.more && page.reviews.length > 0;
      }
      if (got) { await this.recompute(); this.emit(); }
    } catch {
      /* offline or no server: the answers wait in IndexedDB */
    } finally {
      this.busy = false;
    }
  }

  private emit() { this.version++; this.listeners.forEach((l) => l()); }
  subscribe = (l: () => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
  getVersion = () => this.version;
}

export const reviews = new Reviews();

export function useReviews(): Reviews {
  useSyncExternalStore(reviews.subscribe, reviews.getVersion);
  return reviews;
}
