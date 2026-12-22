# Raport z trybu bez nadzoru — 21/22.12.2026 (gałąź `auto/emerg-1221`)

Sesja przerwana przez Igora 22.12 o 02:33 („stop, rano pomyślimy”). Nic nie wypchnięte, nic nie scalone.
Trzy commity na gałęzi, `origin/main` = `ccea76e`.

```
CEL: domknąć dokumentację M4, zrobić kolejne niedokończone milestone'e (M5, M6).
GDZIE: PC dom (WSL), /home/igor/projects/quadernote, gałąź auto/emerg-1221.
GOTOWE GDY:
  ✓ MILESTONES: M4 "done" (było już w main) · M5 poprawione po review i zacommitowane
  ✓ cd server && uv run pytest (63 passed) · cd web && npm run typecheck && npm test (99 passed)
  ✗ ocd -a reviewer bez uwag krytycznych dla M6 — review M6 jeszcze nie było
  ✓ docs/log/m5.md uzupełniony, docs/decisions.md, docs/AUTO-RAPORT.md istnieją
  ✗ docs/log/m6.md, docs/runbook/m6.md, README i MILESTONES dla M6 — nie napisane
NIE TESTOWANE: bramki e2e (gate_m5 po zmianach, gate_m6 w ogóle), Postgres w CI, prawdziwe zdjęcie przez API.
```

## Co jest na gałęzi

| Commit | Co | Stan |
|---|---|---|
| `b8253e8` | M5: poprawki z review (7 uwag: 2 krytyczne, 4 ważne, 1 drobna) | testy jednostkowe zielone; bramka e2e nie uruchamiana |
| `35f0412` | M6: zdjęcie zeszytu → OCR → ekran sprawdzenia → lekcja (serwer + web) | **work in progress**: tylko testy jednostkowe |

Gałąź została przeniesiona na aktualny `origin/main` (lokalna kopia `main` była z 19.11 i nie miała PR #9 i #10).

## M4

Kod był scalony w #8, statusy w docs były już poprawione w `main`. Zmian nie potrzeba.

## M5 — powtórki FSRS

Kod M5 był scalony w #10 (3.12), w `docs/MILESTONES.md` nadal „in progress”. Review (worker) znalazł w scalonym kodzie
błędy, które mogły gubić odpowiedzi — poprawione w `b8253e8`:

- pobrana strona dziennika i kursor synchronizacji zapisują się w jednej transakcji Dexie;
- odpowiedź liczy się dopiero po zapisie na urządzeniu (błąd zapisu = toast, karta czeka);
- wysyłka w partiach po 5000; serwer wstawia przez `ON CONFLICT DO NOTHING`;
- `reviewed_at` musi mieć strefę czasową; podwójny klik nie dubluje odpowiedzi.

**Do decyzji Igora:** czy M5 uznać za `done`. Brakuje kroku 3 runbooka (`docs/runbook/m5.md`) na telefonie.

## M6 — OCR zeszytu (niedokończony)

Zrobione: `POST /api/llm/ocr` (obraz + tekst, structured output, koszt logowany jako `ocr`), fake dla `LLM_FAKE=1`,
zakładka „Zdjęcie zeszytu” z pomniejszaniem zdjęcia w przeglądarce i ekranem sprawdzenia, testy jednostkowe (18 serwer,
19 web), bramka `web/e2e/gate_m6.spec.ts` napisana.

Nie zrobione, w kolejności na rano:

1. Odpalić bramki na stosie compose (`LLM_FAKE=true`): `cd web && npm run e2e:server` — gate_m5 i gate_m6 nie były
   uruchamiane. Playwright Chromium jest już zainstalowany (`~/.cache/ms-playwright/chromium-1243`).
2. `ocd -a reviewer` na commicie `35f0412`.
3. Dokumentacja: `docs/log/m6.md`, `docs/runbook/m6.md`, wiersz API i status M6 w `README.md` i `docs/MILESTONES.md`,
   wpis w `CHANGELOG.md`.
4. Jedno prawdziwe zdjęcie z kluczem API (koszt) — jakość odczytu i czas odpowiedzi niezmierzone.

Wybory workerów do potwierdzenia (w `35f0412`):

- prompt OCR jest po angielsku, a pozostałe prompty są po polsku;
- timeout 300 s i `effort="medium"` dla OCR — bez pomiaru;
- `compose.yaml` nie przekazuje `LLM_OCR_MODEL` do kontenera (model domyślny działa);
- limity: serwer przyjmuje 8 MB po dekodowaniu; dokumentacja API mówi 10 MB na obraz w base64;
- siatka zakładek ma 3 kolumny zamiast 5; zakładka OCR stoi za „Wklej stałe notatki”;
- każdy wiersz ekranu sprawdzenia ma to samo `id="ocr-row"` (niepoprawny HTML);
- komunikat przy odmowie modela mówi „na tę lekcję” także dla OCR.

## Kolejka awaryjna (Opus)

Dwa wpisy dopisane przez `szemergency queue add`: końcowy review M5 (`b8253e8`) i M6 (`35f0412`) z potwierdzeniem
decyzji w `docs/decisions.md`. Wpis o M6 mówi „po zbudowaniu” — jest już zacommitowany jako wip.

## Decyzje z tej sesji

W `docs/decisions.md` (cztery wpisy z 2026-12-21): FSRS na urządzeniu, M5 „in progress” do czasu runbooka,
zdjęcie pomniejszane w przeglądarce, OCR tylko przepisuje.
