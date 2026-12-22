// M6: "Zdjęcie zeszytu". A stubbed `fetch` stands in for the server. The canvas in shrinkImage is not tested
// here (there is no browser in these tests): the gate gate_m6.spec.ts sends a real photo through it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LlmCall } from "./llm";
import { emptyState, newEntry, newLesson } from "./model";
import { addOcrEntries, inLesson, mergeOcrRows, requestOcr, shrinkImage, type OcrImage, type OcrRow } from "./ocr";

const row = (it: string | null, pl: string | null = null, over: Partial<OcrRow> = {}): OcrRow =>
  ({ it, pl, kind: "word", confidence: "high", ...over });

/** What the server answers with LLM_FAKE=true: two sure words and a phrase it is not sure about. */
const FAKE_ROWS = [row("ciao", "cześć"), row("buongiorno", "dzień dobry"), row("andare a casa", null, { kind: "phrase", confidence: "low" })];
const all = (n: number) => new Set(Array.from({ length: n }, (_, i) => i));

/** A lesson with a word, a word with an accent, and the empty row the app keeps for typing. */
function lesson() {
  const l = newLesson("2026-12-21");
  l.entries = [newEntry("la casa", "dom"), newEntry("Caffè", "kawa"), newEntry()];
  return l;
}

describe("mergeOcrRows", () => {
  it("makes a user entry for every ticked row, with the translation and the kind the server gave", () => {
    const r = mergeOcrRows(lesson(), FAKE_ROWS, all(3));
    expect(r.skipped).toBe(0);
    expect(r.entries).toHaveLength(3);
    expect(r.entries[0]).toMatchObject({ it: "ciao", pl: "cześć", kind: "word", pl_source: "user", kind_locked: false });
    expect(r.entries[1]).toMatchObject({ it: "buongiorno", pl: "dzień dobry", kind: "word" });
    // no translation in the notebook: Polish stays empty (NULL), as the app writes it
    expect(r.entries[2]).toMatchObject({ it: "andare a casa", pl: null, pl_source: null, kind: "phrase" });
    expect(new Set(r.entries.map((e) => e.id)).size).toBe(3);
  });

  it("takes the kind from the answer, even when the text alone would say otherwise", () => {
    expect(mergeOcrRows(lesson(), [row("ciao", "cześć", { kind: "phrase" })], all(1)).entries[0].kind).toBe("phrase");
  });

  it("skips unticked rows and rows without Italian", () => {
    const rows = [row("ciao", "cześć"), row("buongiorno", "dzień dobry"), row("   "), row("", "x")];
    const r = mergeOcrRows(lesson(), rows, new Set([0, 2, 3]));
    expect(r.entries.map((e) => e.it)).toEqual(["ciao"]);
    expect(r.skipped).toBe(3);
  });

  it("skips a word the lesson already has, whatever the case, the accents or the spaces", () => {
    const rows = [row("LA  CASA", "dom"), row("caffe", "kawa"), row("Caffè", "kawa"), row("perché", "dlaczego")];
    const r = mergeOcrRows(lesson(), rows, all(4));
    expect(r.entries.map((e) => e.it)).toEqual(["perché"]);
    expect(r.skipped).toBe(3);
  });

  it("adds a word that is in the batch twice only once", () => {
    const rows = [row("ciao", "cześć"), row("Ciao", "hej"), row("buongiorno", "dzień dobry")];
    const r = mergeOcrRows(lesson(), rows, all(3));
    expect(r.entries.map((e) => [e.it, e.pl])).toEqual([["ciao", "cześć"], ["buongiorno", "dzień dobry"]]);
    expect(r.skipped).toBe(1);
  });

  it("does not change the lesson", () => {
    const l = lesson();
    const before = l.entries;
    const snapshot = JSON.stringify(l);
    mergeOcrRows(l, FAKE_ROWS, all(3));
    expect(JSON.stringify(l)).toBe(snapshot);
    expect(l.entries).toBe(before);
    before.forEach((e, i) => expect(l.entries[i]).toBe(e));
  });

  it("finds the lesson's words for the check screen too", () => {
    const l = lesson();
    expect(inLesson(l, "CAFFE")).toBe(true);
    expect(inLesson(l, " caffè ")).toBe(true);
    expect(inLesson(l, "ciao")).toBe(false);
    expect(inLesson(l, null)).toBe(false);
  });
});

const image: OcrImage = { media_type: "image/jpeg", data: "/9j/4AAQSkZJRg", width: 2000, height: 1500 };
const call: LlmCall = { at: "2026-12-21T12:00:00.000Z", purpose: "ocr", model: "claude-opus-4-8", status: "ok", input_tokens: 1600, output_tokens: 80, cost_usd: 0.02, duration_ms: 4000 };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("requestOcr", () => {
  let reply: () => Response;
  const fetchStub = vi.fn(async () => reply());
  beforeEach(() => { fetchStub.mockClear(); vi.stubGlobal("fetch", fetchStub); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("posts the photo as JSON to /api/llm/ocr and returns the rows and the call", async () => {
    reply = () => json({ rows: FAKE_ROWS, call });
    const r = await requestOcr(image);
    expect(fetchStub).toHaveBeenCalledTimes(1);
    // exactly the two fields of the server's contract; the size of the copy stays in the app
    expect(fetchStub).toHaveBeenCalledWith("/api/llm/ocr", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image: { media_type: "image/jpeg", data: "/9j/4AAQSkZJRg" } }),
    });
    expect(r.rows).toEqual(FAKE_ROWS);
    expect(r.call).toEqual(call);
  });

  it("keeps only what it understands in each row", async () => {
    reply = () => json({ rows: [{ it: "  ciao ", pl: "", kind: "sentence", confidence: "medium" }, null, { it: "andare a casa", kind: "phrase", confidence: "low" }] });
    const r = await requestOcr(image);
    expect(r.rows).toEqual([{ it: "ciao", pl: null, kind: "word", confidence: "high" }, { it: "andare a casa", pl: null, kind: "phrase", confidence: "low" }]);
    expect(r.call).toBeNull();
  });

  it("says in Polish that the photo was too big on a 413, even when the body is a proxy's page", async () => {
    reply = () => new Response("<html><body>413 Request Entity Too Large</body></html>", { status: 413 });
    await expect(requestOcr(image)).rejects.toThrow("Zdjęcie jest za duże");
  });

  it("says in Polish that the photo was rejected on a 422, even when the body is the validator's list", async () => {
    reply = () => json({ detail: [{ loc: ["body", "image"], msg: "field required", type: "value_error" }] }, 422);
    await expect(requestOcr(image)).rejects.toThrow("Serwer odrzucił zdjęcie");
  });

  it("says in Polish to try again later on a 503", async () => {
    reply = () => new Response("Service Unavailable", { status: 503 });
    await expect(requestOcr(image)).rejects.toThrow("Spróbuj za chwilę");
  });

  it("keeps the server's own Polish message when it sent one", async () => {
    reply = () => json({ detail: "Obraz jest za duży (limit 8 MB): zmniejsz zdjęcie" }, 413);
    await expect(requestOcr(image)).rejects.toThrow("Obraz jest za duży (limit 8 MB)");
  });

  it("passes on the server's own Polish message for other errors, and says when there is no server", async () => {
    reply = () => json({ detail: "Claude API odpowiedziało błędem 429" }, 502);
    await expect(requestOcr(image)).rejects.toThrow("Claude API odpowiedziało błędem 429");
    fetchStub.mockImplementationOnce(async () => { throw new TypeError("Failed to fetch"); });
    await expect(requestOcr(image)).rejects.toThrow("Brak połączenia z serwerem");
  });
});

describe("shrinkImage", () => {
  it("refuses a file that is not an image, and one over 25 MB, before opening anything", async () => {
    await expect(shrinkImage(new Blob(["ciao"], { type: "text/plain" }))).rejects.toThrow("To nie jest zdjęcie");
    const big = { type: "image/jpeg", size: 25 * 1024 * 1024 + 1 } as Blob;
    await expect(shrinkImage(big)).rejects.toThrow("25 MB");
  });
});

describe("addOcrEntries", () => {
  it("puts the words below what the lesson has; the empty row for typing stays the same row, now below them", () => {
    const st = emptyState();
    const l = newLesson("2026-12-21");
    l.entries = [newEntry("la casa", "dom"), newEntry()];
    st.lessons.push(l);
    st.current = l.id;
    const typed = l.entries[0], spare = l.entries[1];
    expect(addOcrEntries(st, [newEntry("ciao", "cześć"), newEntry("buongiorno", "dzień dobry")])).toBe(l);
    expect(l.entries.map((e) => e.it)).toEqual(["la casa", "ciao", "buongiorno", null]);
    expect(l.entries[0]).toBe(typed);
    expect(l.entries[3]).toBe(spare);
    expect(st.current).toBe(l.id);
    expect(st.lessons).toHaveLength(1);
  });

  it("adds an empty row for typing when the last row has a word", () => {
    const st = emptyState();
    const l = newLesson("2026-12-21");
    l.entries = [newEntry("la casa", "dom")];
    st.lessons.push(l);
    st.current = l.id;
    addOcrEntries(st, [newEntry("ciao", "cześć")]);
    expect(l.entries.map((e) => e.it)).toEqual(["la casa", "ciao", null]);
    expect(l.entries).toHaveLength(3);
  });

  it("makes and opens a lesson titled \"Zeszyt\" when no lesson is open", () => {
    const st = emptyState();
    const got = addOcrEntries(st, [newEntry("ciao", "cześć")]);
    expect(st.lessons).toEqual([got]);
    expect(st.current).toBe(got.id);
    expect(got).toMatchObject({ title: "Zeszyt", source: "ocr" });
    expect(got.entries.map((e) => e.it)).toEqual(["ciao", null]);
  });

  it("does the same when the open lesson no longer exists", () => {
    const st = emptyState();
    st.current = "gone";
    const got = addOcrEntries(st, [newEntry("ciao", "cześć")]);
    expect(st.lessons).toEqual([got]);
    expect(st.current).toBe(got.id);
  });
});
