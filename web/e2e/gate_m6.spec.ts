// Gate M6: "zdjęcie strony zeszytu → sprawdzenie → słowa w lekcji".
// Runs against the server with LLM_FAKE=true (CI): a stand-in that answers every photo with the same three lines
// (ciao, buongiorno and a phrase it is not sure about), so no key and no money are needed. The photo is a small
// made-up page (e2e/fixtures/notebook.png); what leaves the browser is checked on the way.
import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";

const photo = fileURLToPath(new URL("./fixtures/notebook.png", import.meta.url));

async function typeRow(page: Page, it: string) {
  const empty = await page.evaluate(() => {
    const el = [...document.querySelectorAll<HTMLInputElement>("#rows input.it")].find((i) => !i.value);
    el?.focus();
    return !!el;
  });
  if (!empty) {
    await page.locator("#rows .row").last().locator("input.pl").focus();
    await page.keyboard.press("Enter");
  }
  await page.keyboard.type(it);
}

async function rowOf(page: Page, it: string) {
  const i = await page.$$eval("#rows input.it", (els, w) => (els as HTMLInputElement[]).findIndex((e) => e.value === w), it);
  expect(i, `row "${it}"`).toBeGreaterThanOrEqual(0);
  return page.locator("#rows .row").nth(i);
}

/** The Italian column of the sheet, empty rows left out: the order of the words as the user sees it. */
const wordsInSheet = (page: Page) =>
  page.$$eval("#rows input.it", (els) => (els as HTMLInputElement[]).map((e) => e.value).filter(Boolean));

test("a photo of the page becomes checked words at the end of the lesson, and the calls are in the cost log", async ({ page, request }) => {
  const status = await (await request.get("/api/llm/status")).json();
  expect(status.enabled, "start the server with LLM_FAKE=true (or a real key)").toBe(true);
  const callsBefore = status.calls.length;

  await page.goto("/");
  // A fresh lesson (the gates before this one leave their words in today's lesson) with one word typed by hand:
  // the words from the photo have to land below it and leave it as it is.
  await page.locator("#new-lesson").click();
  await typeRow(page, "il gatto");
  await page.keyboard.press("Enter");
  await page.keyboard.type("kot");

  await page.locator("#t-ocr > summary").click();
  await expect(page.locator("#ocr-run")).toBeVisible();
  await page.locator("#ocr-file").setInputFiles(photo);
  await expect(page.locator("#ocr-thumb")).toBeVisible();

  // The browser shrinks the photo itself: the PNG goes out as a small JPEG in base64.
  const sent = page.waitForRequest((r) => r.url().includes("/api/llm/ocr") && r.method() === "POST");
  await page.locator("#ocr-run").click();
  const image = (await (await sent).postDataJSON()).image;
  expect(image.media_type).toBe("image/jpeg");
  expect(image.data).toMatch(/^[A-Za-z0-9+/]+=*$/);
  expect(image.data.length).toBeGreaterThan(500);

  // The check screen: three lines, each ticked, the one the model is not sure about is marked.
  const rows = page.getByTestId("ocr-row");
  await expect(rows).toHaveCount(3, { timeout: 15_000 });
  await expect(page.locator("#ocr-count")).toHaveText("Do dodania: 3");
  const unsure = rows.filter({ has: page.locator(".ocrflag.low") });
  await expect(unsure).toHaveCount(1);
  await expect(unsure.locator("input.it")).toHaveValue("andare a casa");
  await expect(unsure.locator("input.pl")).toHaveValue("");

  // Leave out the phrase the model is not sure about: the two sure words go to the lesson.
  await unsure.locator("input[type=checkbox]").uncheck();
  await expect(page.locator("#ocr-count")).toHaveText("Do dodania: 2");
  await page.locator("#ocr-add").click();
  await expect(page.locator("#toast")).toHaveText("Dodano 2 słówka do lekcji");
  await expect(page.locator("#ocr-review")).toHaveCount(0);
  await expect(page.locator("#ocr-thumb")).toHaveCount(0);

  // In the sheet: the typed word is still first, the two new ones are below it, the unsure phrase is not there.
  expect(await wordsInSheet(page)).toEqual(["il gatto", "ciao", "buongiorno"]);
  await expect((await rowOf(page, "il gatto")).locator("input.pl")).toHaveValue("kot");
  await expect((await rowOf(page, "ciao")).locator("input.pl")).toHaveValue("cześć");
  await expect((await rowOf(page, "buongiorno")).locator("input.pl")).toHaveValue("dzień dobry");

  // The same photo again: the two words are in the lesson now, so they come unticked with a note;
  // only the phrase left out the first time is still to be added.
  await page.locator("#ocr-file").setInputFiles(photo);
  await page.locator("#ocr-run").click();
  await expect(rows).toHaveCount(3, { timeout: 15_000 });
  const known = rows.filter({ has: page.locator(".ocrflag.dup") });
  await expect(known).toHaveCount(2);
  await expect(page.locator("[data-testid=ocr-row] .ocrflag.dup")).toHaveText(["już w lekcji", "już w lekcji"]);
  expect(await known.locator("input.it").evaluateAll((els) => (els as HTMLInputElement[]).map((e) => e.value))).toEqual(["ciao", "buongiorno"]);
  expect(await known.locator("input[type=checkbox]").evaluateAll((els) => (els as HTMLInputElement[]).map((e) => e.checked))).toEqual([false, false]);
  await expect(page.locator("#ocr-count")).toHaveText("Do dodania: 1");
  await page.locator("#ocr-add").click();
  await expect(page.locator("#toast")).toHaveText("Dodano 1 słówko do lekcji");
  expect(await wordsInSheet(page)).toEqual(["il gatto", "ciao", "buongiorno", "andare a casa"]);
  await expect((await rowOf(page, "andare a casa")).locator("input.pl")).toHaveValue(""); // no translation in the notebook

  // The cost of both calls is in the log: in the app (the two newest rows; earlier runs of this gate are
  // logged there too) and on the server.
  await page.locator("#t-llm > summary").click();
  await page.locator("#llm-costs summary").click();
  const logged = page.locator("#llm-costs tbody tr");
  await expect(logged.nth(0)).toContainText("Zdjęcie zeszytu");
  await expect(logged.nth(1)).toContainText("Zdjęcie zeszytu");
  const after = await (await request.get("/api/llm/status")).json();
  expect(after.calls.length).toBe(callsBefore + 2);
  expect(after.calls[0]).toMatchObject({ purpose: "ocr", status: "ok" });
  expect(after.calls[1]).toMatchObject({ purpose: "ocr", status: "ok" });
});
