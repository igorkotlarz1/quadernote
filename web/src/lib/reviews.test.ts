// The review log and its sync (M5). fake-indexeddb stands in for the browser's IndexedDB, a stubbed `fetch`
// for the server. Made-up card ids only.
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuadernoDB } from "./db";
import { Reviews } from "./reviews";
import { SYNC_BATCH, type Card, type Review } from "./srs";
import { store } from "./store";

let n = 0;
let db: QuadernoDB;
let r: Reviews;
const card: Card = { id: "e1:itpl", mode: "flash", prompt: "la casa", answer: "dom" };
const own = (id: string): Review => ({ id, card_id: card.id, rating: 3, reviewed_at: "2026-11-21T20:00:00.000Z", mode: "flash" });
const fromServer = (id: string, seq: number): Review => ({ ...own(id), seq });
const cursor = async () => (await db.meta.get("srs_last_seq"))?.value;

// What the server answers to GET /api/reviews?after=N: a page, or "down" (a 500). POSTs are only recorded.
let pages: Record<number, { reviews: Review[]; more: boolean } | "down">;
let posted: string[][];
const fetchStub = vi.fn(async (url: string, init?: RequestInit) => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  if (init?.method === "POST") {
    posted.push(JSON.parse(init.body as string).reviews.map((x: Review) => x.id));
    return json({ stored: 0, ignored: 0 });
  }
  const page = pages[Number(new URL(url, "http://app").searchParams.get("after"))];
  return page === "down" ? new Response("down", { status: 500 }) : json(page ?? { reviews: [], more: false });
});

beforeEach(async () => {
  pages = {}; posted = [];
  fetchStub.mockClear();
  vi.stubGlobal("fetch", fetchStub);
  r = new Reviews();
  store.db = db = new QuadernoDB(`reviews-test-${n++}`);
  await db.open();
});
afterEach(async () => { vi.unstubAllGlobals(); await db.delete().catch(() => {}); });

describe("sending answers", () => {
  it("sends them in requests of at most SYNC_BATCH answers, in order", async () => {
    r.reviews = Array.from({ length: SYNC_BATCH + 1 }, (_, i) => own(`r${i}`));
    pages[0] = { reviews: r.reviews.map((x, i) => ({ ...x, seq: i + 1 })), more: false };
    await r.syncNow();
    expect(posted.map((ids) => ids.length)).toEqual([SYNC_BATCH, 1]);
    expect(posted.flat()).toEqual(r.reviews.map((x) => x.id));
    expect(r.pending()).toBe(0);
  });
});

describe("fetching answers", () => {
  it("does not lose an answer given while a fetched page is being written", async () => {
    pages = { 0: { reviews: [fromServer("a", 1)], more: false } };
    // The cursor is written in the same transaction as the page: answer right then, as a fast second tap would.
    let given: Promise<unknown> | undefined;
    db.meta.hook("creating", () => { given ??= r.answer(card, 3); });
    await r.syncNow();
    await given;
    expect(r.reviews).toHaveLength(2);
    expect(r.reviews.map((x) => x.id)).toContain("a");
    expect(await db.reviews.count()).toBe(2);
  });

  it("keeps the pages it got when a later page fails to arrive", async () => {
    pages = { 0: { reviews: [fromServer("a", 1), fromServer("b", 2)], more: true }, 2: "down" };
    await r.syncNow();
    expect(r.reviews.map((x) => x.id)).toEqual(["a", "b"]);
    expect(await db.reviews.count()).toBe(2);
    expect(await cursor()).toBe(2);
  });

  it("moves neither the log nor the cursor when a page cannot be written", async () => {
    pages[0] = { reviews: [fromServer("a", 1)], more: false };
    db.close(); // every write fails from here on
    await r.syncNow(); // quiet, as when offline
    expect(r.reviews).toEqual([]);
    await db.open();
    expect(await cursor()).toBeUndefined();
    expect(await db.reviews.count()).toBe(0);
  });
});

describe("answer", () => {
  it("counts an answer once it is stored", async () => {
    const a = await r.answer(card, 3);
    expect(r.reviews).toEqual([a]);
    expect((await db.reviews.toArray()).map((x) => x.id)).toEqual([a.id]);
    expect(r.pending()).toBe(1);
  });

  it("is refused, and stays out of the log, when IndexedDB cannot take it", async () => {
    db.close();
    await expect(r.answer(card, 3)).rejects.toThrow();
    expect(r.reviews).toEqual([]);
    expect(r.pending()).toBe(0);
  });

  it("is refused, and stays out of the log, when localStorage is full (no IndexedDB)", async () => {
    store.db = null;
    vi.stubGlobal("localStorage", { setItem: () => { throw new Error("QuotaExceededError"); } });
    await expect(r.answer(card, 3)).rejects.toThrow("QuotaExceededError");
    expect(r.reviews).toEqual([]);
  });

  it("is kept in localStorage when that is the only store", async () => {
    store.db = null;
    let saved = "";
    vi.stubGlobal("localStorage", { setItem: (_k: string, v: string) => { saved = v; } });
    const a = await r.answer(card, 3);
    expect(JSON.parse(saved).reviews.map((x: Review) => x.id)).toEqual([a.id]);
    expect(r.reviews).toEqual([a]);
  });
});
