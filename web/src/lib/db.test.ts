// IndexedDB layer (M3). fake-indexeddb gives Node an in-memory IndexedDB, so Dexie runs as in a browser.
import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import {
  LEGACY_STATE_KEY,
  LEGACY_SYNC_KEY,
  loadAll,
  QuadernoDB,
  saveReviews,
  saveServerSeen,
  saveState,
  saveSynced,
} from "./db";
import { emptyState, newEntry, newLesson } from "./model";
import type { Review } from "./srs";
import type { State } from "./types";

let n = 0;
let db: QuadernoDB;
const fresh = () => (db = new QuadernoDB(`test-${n++}`));
afterEach(async () => { await db.delete(); });

const legacy = (items: Record<string, string>) => ({ getItem: (k: string) => items[k] ?? null });
const answer = (id: string, seq: number): Review => ({ id, card_id: "e1:itpl", rating: 3, reviewed_at: "2026-11-21T20:00:00.000Z", mode: "flash", seq });

function sample(): State {
  const s = emptyState();
  const a = newLesson("2026-11-12");
  a.entries.push(newEntry("la finestra", "okno"));
  const b = newLesson("2026-11-19");
  b.entries.push(newEntry("il tavolo", null));
  s.lessons.push(a, b);
  s.current = b.id;
  return s;
}

describe("IndexedDB storage", () => {
  it("starts empty", async () => {
    expect(await loadAll(fresh(), legacy({}))).toEqual({ state: null, synced: {}, serverSeen: false, migrated: false });
  });

  it("saves and loads the whole state, keeping lesson order", async () => {
    const s = sample();
    await saveState(fresh(), s);
    const r = await loadAll(db, null);
    expect(r.state).toEqual(s);
    expect(r.state!.lessons.map((l) => l.date)).toEqual(["2026-11-12", "2026-11-19"]);
  });

  it("drops lessons deleted since the last save", async () => {
    const s = sample();
    await saveState(fresh(), s);
    s.lessons.shift();
    await saveState(db, s);
    expect((await loadAll(db, null)).state!.lessons).toHaveLength(1);
    expect(await db.lessons.count()).toBe(1);
  });

  it("migrates the M1/M2 localStorage data once and leaves it as a backup", async () => {
    const s = sample();
    const old = legacy({ [LEGACY_STATE_KEY]: JSON.stringify(s), [LEGACY_SYNC_KEY]: JSON.stringify({ synced: { [s.lessons[0].id]: "x" } }) });
    const first = await loadAll(fresh(), old);
    expect(first.migrated).toBe(true);
    expect(first.state).toEqual(s);
    expect(first.synced).toEqual({ [s.lessons[0].id]: "x" });
    // Second start reads IndexedDB, even if localStorage still has (older) data.
    const second = await loadAll(db, legacy({ [LEGACY_STATE_KEY]: JSON.stringify(emptyState()) }));
    expect(second.migrated).toBe(false);
    expect(second.state!.lessons).toHaveLength(2);
  });

  it("ignores broken localStorage JSON", async () => {
    expect((await loadAll(fresh(), legacy({ [LEGACY_STATE_KEY]: "{not json" }))).state).toBeNull();
  });

  it("keeps the sync bookkeeping", async () => {
    await saveState(fresh(), sample());
    await saveSynced(db, { a: "2026-11-19T10:00:00Z" });
    expect((await loadAll(db, null)).serverSeen).toBe(false);
    await saveServerSeen(db);
    const r = await loadAll(db, null);
    expect(r.synced).toEqual({ a: "2026-11-19T10:00:00Z" });
    expect(r.serverSeen).toBe(true);
  });

  it("stores fetched answers together with the cursor after them", async () => {
    const d = fresh();
    await saveReviews(d, [answer("a", 1), answer("b", 2)], 2);
    expect((await d.reviews.toArray()).map((r) => r.id)).toEqual(["a", "b"]);
    expect((await d.meta.get("srs_last_seq"))?.value).toBe(2);
  });

  it("does not move the cursor when an answer cannot be written", async () => {
    const d = fresh();
    await saveReviews(d, [], 3);
    // A row IndexedDB cannot clone (a function inside it): the write fails, and the transaction as a whole.
    const broken = { ...answer("x", 4), bogus: () => 1 } as unknown as Review;
    await expect(saveReviews(d, [broken], 4)).rejects.toThrow();
    expect((await d.meta.get("srs_last_seq"))?.value).toBe(3);
    expect(await d.reviews.count()).toBe(0);
  });
});
