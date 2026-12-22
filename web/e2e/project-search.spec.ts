import { expect, type Page, test } from "@playwright/test";
import { ACCESS_TOKEN } from "./env";

const FILES = {
  "main.tex": [
    "\\documentclass{report}",
    "\\begin{document}",
    "\\include{chapters/one}",
    "Mô hình ở tệp chính, xem \\ref{sec:model}.",
    "\\end{document}",
    "",
  ].join("\n"),
  "chapters/one.tex": [
    "\\chapter{Tổng quan}",
    ...Array.from({ length: 120 }, (_, i) => `Dòng ${i}.`),
    // Accents as separate characters, as in text copied from a PDF.
    `Các ${"mô hình".normalize("NFD")} ngôn ngữ lớn.\\label{sec:model}`,
    "",
  ].join("\n"),
};

async function openProject(page: Page) {
  await page.goto(`/login?token=${ACCESS_TOKEN}`);
  await expect(page.getByRole("heading", { name: "Open Prism" })).toBeVisible();
  const created = await page.request.post("/api/projects", {
    data: { name: "Search", template: "blank" },
  });
  const { id } = await created.json();
  for (const [path, data] of Object.entries(FILES)) {
    const saved = await page.request.put(`/api/projects/${id}/files/${path}`, {
      data,
      headers: { "content-type": "text/plain" },
    });
    expect(saved.ok()).toBe(true);
  }
  await page.goto(`/project/${id}`);
  await expect(page.locator(".cm-content")).toContainText("documentclass");
  return id as string;
}

const selectedText = (page: Page) =>
  page.evaluate(() => window.getSelection()?.toString().normalize("NFC"));

test("the search finds text in files that are not open and shows it", async ({
  page,
}) => {
  const id = await openProject(page);
  await page.locator(".cm-line").first().click();
  await page.keyboard.press("Control+Shift+F");
  const field = page.getByRole("textbox", { name: "Search all files" });
  await expect(field).toBeFocused();
  await page.keyboard.type("MÔ HÌNH");

  const bar = page.getByRole("search", { name: "Search the project" });
  const results = page.getByRole("region", { name: "Search results" });
  await expect(bar).toContainText("2 results in 2 files");
  const inChapter = results.getByTitle("chapters/one.tex:122");
  await expect(inChapter).toContainText("ngôn ngữ lớn");

  // A result far down another file: selected and on screen.
  await inChapter.click();
  await expect(page.getByRole("tab", { name: "one.tex" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(
    page.locator(".cm-line", { hasText: "ngôn ngữ lớn" }),
  ).toBeInViewport();
  await expect(page.locator(".cm-content")).toBeFocused();
  await expect.poll(() => selectedText(page)).toBe("mô hình");
  await expect(inChapter).toHaveAttribute("aria-current", "true");

  // The options narrow the search, and a file saved elsewhere updates it.
  await bar.getByRole("button", { name: "Match case" }).click();
  await expect(bar).toContainText("No results");
  await page.request.put(`/api/projects/${id}/files/notes.txt`, {
    data: "MÔ HÌNH",
    headers: { "content-type": "text/plain" },
  });
  await expect(bar).toContainText("1 result in 1 file");
  await bar.getByRole("button", { name: "Match case" }).click();
  await expect(bar).toContainText("3 results in 3 files");

  await field.fill("(");
  await bar.getByRole("button", { name: "Use regular expression" }).click();
  await expect(bar).toContainText("Invalid pattern: unclosed group");
});

test("the search works from the keyboard and keeps the last text", async ({
  page,
}) => {
  await openProject(page);
  // The selected text is what to search for. A lower-case "f" with Shift is what Caps Lock sends.
  await page.locator(".cm-line", { hasText: "\\ref{sec:model}" }).click();
  await page.keyboard.press("End");
  for (let i = 0; i < 2; i++) await page.keyboard.press("ArrowLeft");
  for (let i = 0; i < "sec:model".length; i++)
    await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("Control+Shift+f");
  const field = page.getByRole("textbox", { name: "Search all files" });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("sec:model");
  const bar = page.getByRole("search", { name: "Search the project" });
  await expect(bar).toContainText("2 results in 2 files");

  // Down to the second result, in the main file.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab", { name: "main.tex" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect.poll(() => selectedText(page)).toBe("sec:model");

  // It also opens when the column was dragged shut.
  const edge = await page.getByRole("separator").first().boundingBox();
  if (!edge) throw new Error("no edge to drag");
  await page.mouse.move(edge.x, edge.y + 300);
  await page.mouse.down();
  await page.mouse.move(2, edge.y + 300, { steps: 8 });
  await page.mouse.up();
  await expect(field).not.toBeInViewport();
  await page.keyboard.press("Control+Shift+F");
  await expect(field).toBeInViewport({ ratio: 1 });
  await expect(field).toBeFocused();

  await field.press("Escape");
  await expect(field).toBeHidden();
  await expect(
    page.getByRole("navigation", { name: "Project files" }),
  ).toBeVisible();
  await page.locator(".cm-line").first().click();
  await page.getByRole("button", { name: "Search the project" }).click();
  await expect(field).toHaveValue("sec:model");
  // In the field, Enter shows the first result.
  await field.press("Enter");
  await expect(page.getByRole("tab", { name: "one.tex" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});
