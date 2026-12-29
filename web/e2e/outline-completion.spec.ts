import { expect, type Page, test } from "@playwright/test";
import { ACCESS_TOKEN } from "./env";

const FILES = {
  "main.tex": [
    "\\documentclass{report}",
    "\\begin{document}",
    "\\include{chapters/one}",
    "\\chapter{Kết luận}\\label{ch:end}",
    "Text.",
    "",
    "\\bibliography{refs}",
    "\\end{document}",
    "",
  ].join("\n"),
  "chapters/one.tex": [
    "\\chapter{Tổng quan}",
    "\\section{Bối cảnh}\\label{sec:context}",
    ...Array.from({ length: 80 }, (_, i) => `Dòng ${i}.`),
    "\\section{Mục tiêu}",
    "",
  ].join("\n"),
  "refs.bib":
    "@article{le2026,\n  title = {Tri thức},\n  author = {Lê, An},\n  year = 2026,\n}\n",
};

async function openProject(
  page: Page,
  files: Record<string, string> = FILES,
): Promise<string> {
  await page.goto(`/login?token=${ACCESS_TOKEN}`);
  await expect(page.getByRole("heading", { name: "Open Prism" })).toBeVisible();
  const created = await page.request.post("/api/projects", {
    data: { name: "Outline", template: "blank" },
  });
  const { id } = await created.json();
  for (const [path, data] of Object.entries(files)) {
    const saved = await page.request.put(`/api/projects/${id}/files/${path}`, {
      data,
      headers: { "content-type": "text/plain" },
    });
    expect(saved.ok()).toBe(true);
  }
  await page.goto(`/project/${id}`);
  await expect(page.locator(".cm-content")).toContainText("documentclass");
  return id;
}

test("the outline follows the document, the cursor and new headings", async ({
  page,
}) => {
  await openProject(page);
  await page.getByText("Outline", { exact: true }).last().click();
  const outline = page.getByRole("navigation", { name: "Document outline" });
  const headings = outline.getByRole("listitem");
  await expect(headings).toHaveText([
    "Tổng quan",
    "Bối cảnh",
    "Mục tiêu",
    "Kết luận",
  ]);

  // Choosing a heading opens its file there, far down the page.
  const goal = outline.getByRole("button", { name: "Mục tiêu", exact: true });
  await goal.click();
  await expect(
    page.getByRole("tab", { name: "one.tex", selected: true }),
  ).toBeVisible();
  await expect(page.locator(".cm-activeLine")).toHaveText(
    "\\section{Mục tiêu}",
  );
  await expect(goal).toHaveAttribute("aria-current", "location");

  // Collapsed, the chapter stands for the section with the cursor.
  await outline.getByRole("button", { name: "Collapse Tổng quan" }).click();
  await expect(headings).toHaveText(["Tổng quan", "Kết luận"]);
  await expect(
    outline.getByRole("button", { name: "Tổng quan", exact: true }),
  ).toHaveAttribute("aria-current", "location");
  await outline.getByRole("button", { name: "Expand Tổng quan" }).click();

  // A new heading shows once the file is saved, and the panel stays chosen after a reload.
  await page.keyboard.press("Escape");
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText("\\section{Phạm vi}");
  await expect(headings).toHaveCount(5);
  await page.reload();
  await expect(headings).toHaveCount(5);
  await page.getByText("Files", { exact: true }).last().click();
  await expect(
    page.getByRole("navigation", { name: "Project files" }),
  ).toBeVisible();
});

test("the outline shows the numbers of the PDF", async ({ page }) => {
  const id = await openProject(page, {
    "main.tex": [
      "\\documentclass{report}",
      "\\begin{document}",
      "\\chapter*{Preface}",
      "\\include{chapters/one}",
      "\\appendix",
      "\\chapter{Tables}",
      "\\end{document}",
      "",
    ].join("\n"),
    "chapters/one.tex":
      "\\chapter{Method}\\label{ch:method}\n\\section{Data}\n\\section{After Chapter~\\ref{ch:method}}\n",
  });
  await page.getByText("Outline", { exact: true }).last().click();
  const headings = page
    .getByRole("navigation", { name: "Document outline" })
    .getByRole("listitem");
  await expect(headings).toHaveText([
    "Preface",
    "Method",
    "Data",
    "After Chapter ch:method",
    "Tables",
  ]);

  const numbered = ["Preface", "1 Method", "1.1 Data", "1.2 After Chapter 1"];
  await page.keyboard.press("Control+Enter");
  await expect(headings).toHaveText([...numbered, "A Tables"], {
    timeout: 90_000,
  });

  // A heading written since then has no number; the others keep theirs.
  const saved = await page.request.put(
    `/api/projects/${id}/files/chapters/one.tex`,
    {
      data: "\\chapter{Method}\\label{ch:method}\n\\section{New}\n\\section{Data}\n\\section{After Chapter~\\ref{ch:method}}\n",
      headers: { "content-type": "text/plain" },
    },
  );
  expect(saved.ok()).toBe(true);
  await expect(headings).toHaveText([
    "Preface",
    "1 Method",
    "New",
    "1.1 Data",
    "1.2 After Chapter 1",
    "A Tables",
  ]);
});

test("completion writes commands, environments and the project's keys", async ({
  page,
}) => {
  await openProject(page);
  const list = page.locator(".cm-tooltip-autocomplete");
  const line = page.locator(".cm-activeLine");
  await page.locator(".cm-line", { hasText: "Text." }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");

  // The label list opens by itself after `\ref`, with what each label is about.
  await page.keyboard.type("\\ref");
  await expect(list.getByRole("option").first()).toContainText("\\ref");
  await page.waitForTimeout(100); // A list that just opened ignores keys for 75 ms.
  await page.keyboard.press("Enter");
  await expect(line).toHaveText("\\ref{}");
  const label = list.getByRole("option", { name: /sec:context/ });
  await expect(label).toContainText("Bối cảnh");
  await page.keyboard.type("sec");
  await expect(list.getByRole("option")).toHaveCount(1);
  await page.waitForTimeout(100);
  await page.keyboard.press("Tab");
  await expect(line).toHaveText("\\ref{sec:context}");

  await page.keyboard.type(" \\cite{");
  await expect(list.getByRole("option")).toContainText(["le2026"]);
  await label.waitFor({ state: "hidden" });
  await list.getByRole("option", { name: /le2026/ }).click();
  await expect(line).toHaveText("\\ref{sec:context} \\cite{le2026}");

  // Enter after a finished command is a new line, not a completion.
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("\\centering");
  await expect(list).toBeVisible();
  await page.waitForTimeout(100);
  await page.keyboard.press("Enter");
  await expect(line).toHaveText("");

  await page.keyboard.type("\\begin{itemi");
  await expect(list.getByRole("option").first()).toHaveText("itemize");
  await page.waitForTimeout(100);
  await page.keyboard.press("Enter");
  await expect(line).toHaveText(/\\item\s*$/);
  await page.keyboard.type("Một");
  const text = await page.evaluate(() =>
    Array.from(
      document.querySelectorAll(".cm-line"),
      (l) => l.textContent,
    ).join("\n"),
  );
  expect(text).toContain(
    "\\centering\n\\begin{itemize}\n  \\item Một\n\\end{itemize}",
  );
});
