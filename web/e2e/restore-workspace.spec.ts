import { expect, type Page, test } from "@playwright/test";
import { ACCESS_TOKEN } from "./env";

const numbered = (name: string) =>
  Array.from({ length: 300 }, (_, i) => `${name} ${i + 1}.`).join("\n");

const FILES = {
  "main.tex": String.raw`\documentclass{article}
\begin{document}
${Array.from({ length: 8 }, (_, i) => `Page ${i + 1} text.`).join("\n\\newpage\n")}
\end{document}
`,
  "one.tex": numbered("One"),
  "two.tex": numbered("Two"),
};

async function signIn(page: Page) {
  await page.goto(`/login?token=${ACCESS_TOKEN}`);
  await expect(page.getByRole("heading", { name: "Open Prism" })).toBeVisible();
}

const tab = (page: Page, name: string) => page.getByRole("tab", { name });
const openFile = (page: Page, path: string) =>
  page
    .getByRole("navigation", { name: "Project files" })
    .getByTitle(path, { exact: true })
    .click();
const scrollEditor = (page: Page, top: number) =>
  page.locator(".cm-scroller").evaluate((e, y) => e.scrollTo(0, y), top);

/** The first line that is whole on screen, and the line with the cursor. */
const place = (page: Page) =>
  page.evaluate(() => {
    const top = document.querySelector(".cm-scroller")?.getBoundingClientRect();
    const line = [...document.querySelectorAll(".cm-line")].find(
      (e) => e.getBoundingClientRect().top >= (top?.top ?? 0),
    );
    return [
      line?.textContent,
      document.querySelector(".cm-activeLineGutter")?.textContent,
    ];
  });

test("a project opens again with its tabs, cursors and PDF page", async ({
  page,
  browser,
}) => {
  await signIn(page);
  const name = `Restore ${Date.now()}`;
  const created = await page.request.post("/api/projects", {
    data: { name, template: "blank" },
  });
  const { id } = await created.json();
  for (const [path, data] of Object.entries(FILES)) {
    const saved = await page.request.put(`/api/projects/${id}/files/${path}`, {
      data,
      headers: { "content-type": "text/plain" },
    });
    expect(saved.ok()).toBe(true);
  }
  await page.goto("/");
  await page.getByRole("link", { name }).click();
  await page.getByRole("button", { name: "Compile", exact: true }).click();
  await expect(page.getByText("/ 8", { exact: true })).toBeVisible();
  const pdfPage = page.getByRole("spinbutton", { name: "Current page" });
  await pdfPage.fill("5");
  await pdfPage.press("Enter");

  // A file keeps its place while another one is shown.
  await openFile(page, "one.tex");
  await expect(page.getByText("One 1.", { exact: true })).toBeVisible();
  await scrollEditor(page, 3000);
  await page.locator(".cm-line").filter({ hasText: "One 145." }).click();
  const inOne = await place(page);
  expect(inOne[1]).toBe("145");
  await openFile(page, "two.tex");
  await expect(page.getByText("Two 1.", { exact: true })).toBeVisible();
  await scrollEditor(page, 700);
  await tab(page, "one.tex").click();
  await expect.poll(() => place(page)).toEqual(inOne);

  const asBefore = async () => {
    await expect(page.getByRole("tab")).toHaveText([
      "main.tex",
      "one.tex",
      "two.tex",
    ]);
    await expect(tab(page, "one.tex")).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => place(page)).toEqual(inOne);
    await expect(pdfPage).toHaveValue("5");
    await expect(page.getByLabel("Page 5", { exact: true })).toBeInViewport();
  };

  // Reloading at once: nothing waits for a timer.
  await page.reload();
  await asBefore();
  // Out to the list of projects and in again.
  await page.getByRole("button", { name: /back/i }).click();
  await page.getByRole("link", { name }).click();
  await asBefore();
  await page.reload();
  await asBefore();

  // The other files are where they were too.
  await tab(page, "two.tex").click();
  await expect.poll(async () => (await place(page))[0]).toMatch(/^Two 3\d\./);

  // A closed tab stays closed, and a deleted file is not missed.
  await page.getByRole("button", { name: "Close main.tex" }).click();
  await expect(page.getByRole("tab")).toHaveCount(2);
  await page.goto("/");
  await page.request.post(`/api/projects/${id}/file-ops`, {
    data: { op: "delete", path: "two.tex" },
  });
  await page.goto(`/project/${id}`);
  await expect(page.getByRole("tab")).toHaveText(["one.tex"]);
  await expect.poll(() => place(page)).toEqual(inOne);

  // A renamed file keeps its place, and so does scrolling after that.
  const rename = async (from: string, to: string) => {
    const row = page
      .getByRole("navigation", { name: "Project files" })
      .getByRole("listitem")
      .filter({ has: page.getByTitle(from, { exact: true }) });
    await row.hover();
    await row.getByRole("button", { name: "Rename or move" }).click();
    const dialog = page.getByRole("dialog", { name: "Rename or move" });
    await dialog.getByLabel("Path in the project").fill(to);
    await dialog.getByRole("button", { name: "Rename" }).click();
    await expect(page.getByRole("tab")).toHaveText([to]);
  };
  await rename("one.tex", "first.tex");
  await page.reload();
  await expect(page.getByRole("tab")).toHaveText(["first.tex"]);
  await expect.poll(() => place(page)).toEqual(inOne);
  await rename("first.tex", "renamed.tex");
  await scrollEditor(page, 2000);
  // Right after scrolling, the editor still shows the lines it had.
  await expect.poll(async () => (await place(page))[0]).toMatch(/^One 9\d\./);
  const [scrolled] = await place(page);
  await page.reload();
  await expect(page.getByRole("tab")).toHaveText(["renamed.tex"]);
  await expect.poll(async () => (await place(page))[0]).toBe(scrolled);

  // Another browser starts at the main file.
  const other = await browser.newContext();
  const fresh = await other.newPage();
  await signIn(fresh);
  await fresh.goto(`/project/${id}`);
  await expect(fresh.getByRole("tab")).toHaveText(["main.tex"]);
  await other.close();
});
