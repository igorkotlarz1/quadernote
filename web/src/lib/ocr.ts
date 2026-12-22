// M6: "Zdjęcie zeszytu". A photo of the notebook page is shrunk in the browser (a phone photo is 3–12 MB),
// sent to the server, and Claude reads the words off it. The user checks them before they go to the lesson:
// the model only transcribes what is written, so nothing invented becomes a "fact" (docs/decisions.md, M6).
import { accentKey } from "./lexicon";
import { post, type LlmCall } from "./llm";
import { newEntry, newLesson } from "./model";
import { clean } from "./text";
import type { Entry, Kind, Lesson, State } from "./types";

/** The shrunken photo as the server expects it: a JPEG in base64, without the "data:" prefix. */
export interface OcrImage { media_type: "image/jpeg"; data: string; width: number; height: number }

export type OcrConfidence = "high" | "low";
/** One line as the server read it: `pl` is null when the notebook has no translation for it. */
export interface OcrRow { it: string | null; pl: string | null; kind: Kind; confidence: OcrConfidence }

/** The biggest file we even try to open; the copy that goes out is a few hundred KB. */
export const MAX_PHOTO_BYTES = 25 * 1024 * 1024;

/* ---------- the photo ---------- */

interface Opened { src: CanvasImageSource; width: number; height: number; close: () => void }

/** The photo the right way up (the camera records the turn in EXIF), as something a canvas can draw. */
async function openImage(file: Blob): Promise<Opened> {
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { src: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
    } catch { /* a browser that cannot read this file as a bitmap: the <img> way below may still work */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return { src: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}

/** base64 through a FileReader, as with the JSON import (works on a Blob of any size). */
function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(new Error("Nie udało się odczytać pomniejszonego zdjęcia."));
    r.readAsDataURL(blob);
  });
}

/**
 * A smaller copy of the photo: the longer edge at most `maxEdge` px, same proportions, JPEG. A small picture is
 * not enlarged. Rejects (in Polish) a file that is not an image or is over 25 MB.
 */
export async function shrinkImage(file: Blob, maxEdge = 2000, quality = 0.85): Promise<OcrImage> {
  if (file.type && !file.type.startsWith("image/")) throw new Error("To nie jest zdjęcie. Wybierz zdjęcie strony zeszytu.");
  if (file.size > MAX_PHOTO_BYTES) throw new Error("Zdjęcie ma powyżej 25 MB. Zrób mniejsze zdjęcie albo sfotografuj tylko część strony.");
  let img: Opened;
  try { img = await openImage(file); }
  catch { throw new Error("Nie udało się otworzyć tego pliku jako zdjęcia. Wybierz zdjęcie strony zeszytu (JPG albo PNG)."); }
  try {
    const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Ta przeglądarka nie umie pomniejszyć zdjęcia.");
    ctx.fillStyle = "#fff"; // JPEG has no transparency: the background of a screenshot would turn black
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img.src, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob) throw new Error("Nie udało się pomniejszyć zdjęcia.");
    return { media_type: "image/jpeg", data: await base64(blob), width, height };
  } finally {
    img.close();
  }
}

/* ---------- the server ---------- */

/** In our own words when the answer came without a readable message (a proxy's error page, the validator's list). */
const OCR_ERROR: Record<number, string> = {
  413: "Zdjęcie jest za duże, serwer go nie przyjął. Sfotografuj tylko część strony.",
  422: "Serwer odrzucił zdjęcie jako nieprawidłowe. Zrób zdjęcie jeszcze raz.",
  503: "Rozczytywanie zdjęć jest teraz niedostępne. Spróbuj za chwilę.",
};

/** Send the photo and get back what Claude read, line by line. The server's own errors are already in Polish. */
export async function requestOcr(image: OcrImage): Promise<{ rows: OcrRow[]; call: LlmCall | null }> {
  let res: { rows?: unknown; call?: unknown };
  try {
    // only the two fields of the server's contract; the size is for the app itself
    res = await post<{ rows?: unknown; call?: unknown }>("ocr", { image: { media_type: image.media_type, data: image.data } });
  } catch (e) {
    const { status, detail } = e as { status?: number; detail?: unknown };
    throw new Error(typeof detail === "string" ? detail : OCR_ERROR[status ?? 0] || (e as Error).message);
  }
  const rows: OcrRow[] = [];
  for (const r of Array.isArray(res.rows) ? res.rows : []) {
    if (!r || typeof r !== "object") continue;
    const { it, pl, kind, confidence } = r as Record<string, unknown>;
    rows.push({ it: clean(it), pl: clean(pl), kind: kind === "phrase" ? "phrase" : "word", confidence: confidence === "low" ? "low" : "high" });
  }
  return { rows, call: res.call && typeof res.call === "object" ? (res.call as LlmCall) : null };
}

/* ---------- into the lesson ---------- */

/** The same word ignoring case, accents and extra spaces: "  Caffè " and "caffe" are one entry. */
export const ocrKey = (it: string | null | undefined): string => accentKey((it ?? "").toLowerCase().replace(/\s+/g, " ").trim());

/** True when the lesson already has this word. */
export const inLesson = (lesson: Lesson, it: string | null | undefined): boolean =>
  !!it && lesson.entries.some((e) => ocrKey(e.it) === ocrKey(it));

/**
 * New entries for the ticked rows (`selected` holds their numbers in `rows`), in order. The lesson itself is
 * not changed. Skipped, and so not in `entries`: an unticked row, a row without Italian, and a word the lesson
 * (or an earlier row of this batch) already has.
 */
export function mergeOcrRows(lesson: Lesson, rows: readonly OcrRow[], selected: ReadonlySet<number>): { entries: Entry[]; skipped: number } {
  const entries: Entry[] = [];
  const seen = new Set(lesson.entries.map((e) => ocrKey(e.it)));
  let skipped = 0;
  rows.forEach((row, i) => {
    const it = clean(row.it);
    if (!selected.has(i) || !it || seen.has(ocrKey(it))) { skipped++; return; }
    seen.add(ocrKey(it));
    entries.push(newEntry(it, clean(row.pl), "user", row.kind));
  });
  return { entries, skipped };
}

/**
 * Put the words at the end of the open lesson, below what is already there. Nothing in the lesson is replaced:
 * the empty row waiting there for typing stays the same row, just below the new words (when the last row has
 * a word, a new empty row is added for typing). Without an open lesson a new one titled "Zeszyt" is made and
 * opened. Mutates the state and returns the lesson that got the words.
 */
export function addOcrEntries(state: State, entries: Entry[]): Lesson {
  let lesson = state.lessons.find((l) => l.id === state.current);
  if (!lesson) {
    lesson = newLesson();
    lesson.title = "Zeszyt";
    lesson.source = "ocr";
    state.lessons.push(lesson);
    state.current = lesson.id;
  }
  const last = lesson.entries[lesson.entries.length - 1];
  const emptyLast = !!last && !last.it && !last.pl;
  lesson.entries.splice(emptyLast ? lesson.entries.length - 1 : lesson.entries.length, 0, ...entries);
  if (!emptyLast) lesson.entries.push(newEntry());
  return lesson;
}
