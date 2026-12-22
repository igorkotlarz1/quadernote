# Decisions (ADR-lite)

Krótki dziennik decyzji: co wybrano, między czym i kiedy wrócić. Format jak w `brief-first`.
Pełniejsze uzasadnienia milestonów są w `docs/log/mN.md`.

## 2026-12-21 M5: FSRS liczony na urządzeniu, serwer trzyma tylko dziennik odpowiedzi

Kontekst: plan milestona mówił o tabelach `srs_cards` i `reviews`. Powtórki mają działać w trybie samolotowym, a
dwa urządzenia (telefon, laptop) muszą pokazywać ten sam harmonogram.
Opcje: A) serwer liczy harmonogram (FSRS w Pythonie), telefon tylko wysyła odpowiedzi; B) dziennik `reviews`, który
tylko przyrasta, odtwarzany przez `ts-fsrs` na urządzeniu; C) oba naraz (serwer źródłem prawdy, telefon podglądem).
Wybór: B (tak został zbudowany M5 w #10). Jedna implementacja algorytmu, zero konfliktów o stan karty: po
synchronizacji oba urządzenia mają ten sam dziennik, więc ten sam harmonogram.
Konsekwencje / kiedy wrócić: odtwarzanie całego dziennika rośnie liniowo z liczbą odpowiedzi; wrócić do A lub C, gdy
odtwarzanie przekroczy ~0,5 s przy kilkunastu tysiącach odpowiedzi.

## 2026-12-21 M5: kod scalony w #10, ale status w tabeli zostaje „in progress”

Kontekst: MILESTONES.md zna tylko `todo · in progress · done`. Kod M5 jest w `main`, bramka automatyczna przechodzi,
ale krok z runbooka na prawdziwym telefonie („za kilka dni aplikacja sama wybiera karty”) nie został potwierdzony.
Opcje: A) oznaczyć `done`, bo PR scalony; B) zostawić `in progress` z dopiskiem, czego brakuje.
Wybór: B. „Done when” M5 to zachowanie widziane na realnej lekcji, nie sam fakt scalenia.
Konsekwencje / kiedy wrócić: zmienić na `done (data, #10)` po przejściu kroku 3 runbooka `docs/runbook/m5.md`.

## 2026-12-21 M6: zdjęcie zmniejszane w przeglądarce, nie na serwerze

Kontekst: zdjęcie z telefonu ma 3–12 MB i 4000 px dłuższej krawędzi. API Claude przyjmuje do 10 MB obrazu w base64
i samo pomniejsza obraz powyżej natywnej rozdzielczości modelu (dziennik z 2026-12-21: 8000×8000 px maksimum,
10 MB na obraz w base64 na Claude API).
Opcje: A) wysłać oryginał; B) pomniejszyć w przeglądarce do 2000 px dłuższej krawędzi (JPEG) i dopiero wysłać.
Wybór: B. Mniejsze żądanie przez Tailscale, mniejszy koszt tokenów obrazu, stała jakość niezależna od aparatu.
Konsekwencje / kiedy wrócić: jeśli odręczne pismo będzie nieczytelne dla modelu, podnieść granicę do 2500 px
(model i tak sam ogranicza rozdzielczość, więc koszt rośnie tylko do limitu modelu).

## 2026-12-21 M6: OCR tylko przepisuje, nie tłumaczy i nie poprawia

Kontekst: zdjęcie strony zeszytu ma dać „sprawdzone słowa w lekcji”.
Opcje: A) model od razu zwraca słowa z polskim tłumaczeniem i poprawioną pisownią; B) zwraca tylko to, co jest
napisane (włoski tekst, tłumaczenie tylko jeśli jest w zeszycie), z oceną pewności odczytu.
Wybór: B. Wymyślone tłumaczenia trafiałyby do lekcji jako fakty; poprawianie i uzupełnianie tłumaczeń już robi
„Opracuj lekcję” z M4, na życzenie użytkownika, po widzeniu wyniku.
Konsekwencje / kiedy wrócić: brak; kolejny krok (M4) jest osobnym kliknięciem.

## 2026-12-22 M6: prompt OCR po angielsku, limit zdjęcia 7 MB po dekodowaniu

Kontekst: prompty lekcji i tygodnia są po polsku, bo ich tekst trafia do ucznia. Odpowiedź OCR to tylko przepisany tekst
ze strony. Limit API to 10 MB obrazu w base64 (sprawdzone w dokumentacji Claude API 2026-12-22); 8 MB po dekodowaniu to
ok. 10,7 MB w base64, więc serwer mógłby przepuścić zdjęcie, które API odrzuci.
Wybór: prompt OCR zostaje po angielsku (instrukcje „nie poprawiaj, nie tłumacz” są tam precyzyjniejsze i nic z niego nie
trafia do ucznia); serwer odrzuca obraz powyżej 7 MB po dekodowaniu (ok. 9,3 MB w base64). Przeglądarka i tak wysyła
kopię poniżej 1 MB.
Konsekwencje / kiedy wrócić: jeśli odczyt pisma okaże się słaby, sprawdzić najpierw granicę 2000 px (wpis wyżej), dopiero potem prompt.
