import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { fmtCost, type LlmStatus } from "../lib/llm";
import { addOcrEntries, inLesson, mergeOcrRows, requestOcr, shrinkImage, type OcrConfidence } from "../lib/ocr";
import { useStore } from "../lib/store";
import { plw, uid } from "../lib/text";
import type { Kind } from "../lib/types";
import { applyBacktick } from "./Sheet";
import { useToast } from "./ui";

/** Which Claude call is running; the buttons of the others wait for it. */
export type Busy = "lesson" | "week" | "ocr" | null;

/** One line of the check screen: what the server read (maybe corrected by hand) and whether it goes to the lesson. */
interface Item { id: string; it: string; pl: string; kind: Kind; confidence: OcrConfidence; selected: boolean }

/**
 * M6: a photo of the page → Claude reads it → the user checks the words → they go to the lesson.
 * Only a shrunken copy of the photo leaves the browser, and the tab says where it goes.
 */
export function Ocr({ llm, busy, onStart, onDone }: { llm: LlmStatus | null; busy: Busy; onStart: () => void; onDone: () => void }) {
  const s = useStore();
  const toast = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [thumb, setThumb] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const adding = useRef(false);
  const running = useRef(false);
  /** The photo of the moment, also after an `await`: an answer that comes once another photo was picked is not about it. */
  const picked = useRef<File | null>(null);
  picked.current = file;

  // The thumbnail is an object URL: it has to be given back, or the photo stays in memory for good.
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setThumb(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  // New rows (another photo, an edit, a tick): "Dodaj do lekcji" may be used again.
  useEffect(() => { adding.current = false; }, [items]);

  const edit = (id: string, patch: Partial<Item>) => setItems((list) => list.map((y) => (y.id === id ? { ...y, ...patch } : y)));

  function pick(ev: ChangeEvent<HTMLInputElement>) {
    setFile(ev.currentTarget.files?.[0] ?? null);
    setItems([]); // another photo: the check screen no longer belongs to it
    ev.currentTarget.value = ""; // the same file can be picked again
  }

  async function run() {
    const photo = file;
    if (!photo || running.current) return;
    running.current = true; // before any await: a second click comes before React has disabled the button
    onStart();
    try {
      const { rows, call } = await requestOcr(await shrinkImage(photo));
      if (picked.current !== photo) return; // another photo (or none) was picked meanwhile: this answer is about the old one
      // A word the lesson already has starts unticked: writing it down twice is the one thing the user is unlikely to want.
      setItems(rows.map((r) => ({ id: uid(), it: r.it ?? "", pl: r.pl ?? "", kind: r.kind, confidence: r.confidence, selected: !inLesson(s.cur, r.it) })));
      toast(rows.length
        ? `Claude rozczytał ${plw(rows.length, "pozycję", "pozycje", "pozycji")}` + (call ? ` · koszt ${fmtCost(call.cost_usd)}` : "")
        : "Claude nie rozczytał nic z tego zdjęcia. Sfotografuj stronę z bliska, przy dobrym świetle.");
    } catch (e) {
      if (picked.current === photo) toast((e as Error).message);
    } finally {
      running.current = false;
      onDone();
    }
  }

  function add() {
    if (adding.current) return;
    adding.current = true; // before anything else: a second click arrives before React has removed the screen
    const { entries } = mergeOcrRows(s.cur, items, selected(items));
    if (!entries.length) { adding.current = false; toast("Nic do dodania"); return; }
    s.update((st) => addOcrEntries(st, entries), { reset: true, now: true });
    toast(`Dodano ${plw(entries.length, "słówko", "słówka", "słówek")} do lekcji`);
    setItems([]);
    setFile(null);
  }

  const willAdd = items.length ? mergeOcrRows(s.cur, items, selected(items)).entries.length : 0;

  return (
    <details className="tool" id="t-ocr">
      <summary><b>Zdjęcie zeszytu</b><small>Zrób zdjęcie strony, Claude ją rozczyta</small></summary>
      <div className="body">
        <p>Zdjęcie wysyłamy do Claude, żeby je rozczytać.</p>
        {llm?.enabled ? (
          <>
            <label className="field"><span>Zdjęcie strony zeszytu</span>
              <input type="file" id="ocr-file" accept="image/*" capture="environment" onChange={pick} />
            </label>
            {file && thumb && <img id="ocr-thumb" src={thumb} alt="Pomniejszony podgląd wybranego zdjęcia" />}
            <div className="btns">
              <button className="primary" id="ocr-run" type="button" disabled={!!busy || !file} onClick={() => void run()}>
                {busy === "ocr" ? "Czekam na Claude…" : "Rozczytaj zdjęcie"}
              </button>
            </div>
            {items.length > 0 && (
              <div id="ocr-review" aria-label="Sprawdź rozczytane słówka">
                <div className="ocrrows">
                  {items.map((x, i) => {
                    const dup = inLesson(s.cur, x.it); // "już w lekcji" follows the text also after a correction
                    return (
                      <div className={"ocrrow" + (dup ? " dup" : "")} data-testid="ocr-row" key={x.id}>
                        <input type="checkbox" checked={x.selected} onChange={(ev) => edit(x.id, { selected: ev.currentTarget.checked })}
                          aria-label={`Dodaj „${x.it}” do lekcji`} />
                        <label className="field f-it"><span>italiano</span>
                          <input type="text" className="it" lang="it" autoComplete="off" autoCapitalize="off" spellCheck={false} value={x.it}
                            onChange={(ev) => { applyBacktick(ev.currentTarget); edit(x.id, { it: ev.currentTarget.value }); }} />
                        </label>
                        <label className="field f-pl"><span>polski</span>
                          <input type="text" className="pl" lang="pl" autoComplete="off" spellCheck={false} placeholder="brak tłumaczenia" value={x.pl}
                            onChange={(ev) => edit(x.id, { pl: ev.currentTarget.value })} />
                        </label>
                        <span className="ocrflags">
                          {x.confidence === "low" && <span className="ocrflag low">niepewne</span>}
                          {dup && <span className="ocrflag dup">już w lekcji</span>}
                        </span>
                        <button className="del" type="button" aria-label={`Usuń wiersz ${i + 1}`} onClick={() => setItems(items.filter((y) => y.id !== x.id))}>✕</button>
                      </div>
                    );
                  })}
                </div>
                <div className="btns">
                  <span className="keys" id="ocr-count">Do dodania: {willAdd}</span>
                  {/* while another reading of the photo is on its way, the rows on screen are the old ones: not to be added now */}
                  <button className="primary" id="ocr-add" type="button" disabled={busy === "ocr"} onClick={add}>Dodaj do lekcji</button>
                </div>
              </div>
            )}
          </>
        ) : (
          <p className="keys">{llm
            ? "Rozczytywanie zdjęć zadziała, gdy serwer dostanie klucz ANTHROPIC_API_KEY (runbook M4)."
            : "Rozczytywanie zdjęć wymaga serwera. Bez niego słówka można wpisać ręcznie albo wkleić powyżej."}</p>
        )}
      </div>
    </details>
  );
}

/** The numbers of the ticked rows, as mergeOcrRows wants them. */
const selected = (items: Item[]) => new Set(items.flatMap((x, i) => (x.selected ? [i] : [])));
