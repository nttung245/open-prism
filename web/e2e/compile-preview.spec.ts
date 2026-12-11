import { expect, test } from "@playwright/test";
import { ACCESS_TOKEN, API_URL } from "./env";

test("compile the active LaTeX file and set custom preview and editor sizes", async ({
  page,
  request,
}) => {
  const headers = { authorization: `Bearer ${ACCESS_TOKEN}` };
  const created = await request.post(`${API_URL}/projects`, {
    headers,
    data: { name: "Compile preview" },
  });
  expect(created.ok()).toBe(true);
  const { id } = (await created.json()) as { id: string };
  const project = `${API_URL}/projects/${id}`;
  for (const [file, source] of Object.entries({
    "main.tex": String.raw`\documentclass{article}
\newcommand{\projectword}{Previewing a fragment}
\begin{document}
Cover
\newpage
\input{chapter.tex}
\end{document}`,
    "chapter.tex": String.raw`\section{\projectword}
Original source location.`,
    "standalone.tex": String.raw`\documentclass{article}
\begin{document}
Independent document.
\end{document}`,
  })) {
    const saved = await request.put(`${project}/files/${file}`, {
      headers: { ...headers, "content-type": "text/plain" },
      data: source,
    });
    expect(saved.ok()).toBe(true);
  }

  await page.goto(`/login?token=${ACCESS_TOKEN}`);
  await expect(page.getByRole("heading", { name: "Open Prism" })).toBeVisible();
  await page.goto(`/project/${id}`);
  const compile = page.getByRole("button", { name: "Compile", exact: true });
  const files = page.getByRole("navigation", { name: "Project files" });
  const download = page.getByRole("link", { name: "Download PDF" });
  const currentPage = page.getByRole("spinbutton", { name: "Current page" });
  const run = async (file: string | null) => {
    const accepted = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "POST" &&
        url.pathname === `/api/projects/${id}/compile` &&
        url.searchParams.get("file") === file
      );
    });
    await compile.click();
    const response = await accepted;
    expect(response.status()).toBe(202);
    const { runId } = (await response.json()) as { runId: string };
    await expect(download).toHaveAttribute("href", new RegExp(runId));
    await expect(page.getByText("No problems reported.")).toBeVisible();
    return runId;
  };

  await run(null);
  await expect(currentPage).toHaveValue("1");
  await expect(page.getByText("/ 2", { exact: true })).toBeVisible();
  await files.getByTitle("chapter.tex", { exact: true }).click();
  const preview = await run("chapter.tex");
  await expect(currentPage).toHaveValue("1");
  await expect(page.getByText("/ 1", { exact: true })).toBeVisible();
  await expect(download).toHaveAttribute("download", "chapter.pdf");
  const search = await request.get(
    `${project}/runs/${preview}/synctex/forward?file=chapter.tex&line=2`,
    { headers },
  );
  expect(search.ok()).toBe(true);
  expect((await search.json()).rects[0]?.page).toBe(1);

  const fit = page.getByRole("button", { name: "Fit width" });
  const zoom = page.getByRole("spinbutton", { name: "PDF zoom percentage" });
  const pdfPage = page.getByLabel("Page 1", { exact: true });
  const fittedZoom = await zoom.inputValue();
  await pdfPage.hover();
  await page.mouse.wheel(0, 20);
  await expect(zoom).toHaveValue(fittedZoom);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -60);
  await page.keyboard.up("Control");
  await expect(zoom).not.toHaveValue(fittedZoom);
  const zoomAfter = await zoom.inputValue();
  await page.keyboard.press("Control+Alt+Minus");
  await expect(zoom).not.toHaveValue(zoomAfter);
  await fit.click();
  await expect(zoom).toHaveValue(fittedZoom);

  const fittedWidth = (await pdfPage.boundingBox())?.width ?? 0;
  await zoom.fill("137.625");
  await zoom.press("Enter");
  await expect(zoom).toHaveValue("137.625");
  await expect(fit).toHaveAttribute("aria-pressed", "false");
  await expect
    .poll(async () => (await pdfPage.boundingBox())?.width ?? 0)
    .toBeCloseTo((fittedWidth * 137.625) / Number(fittedZoom), 1);
  await zoom.fill("501");
  await zoom.press("Tab");
  await expect(zoom).toHaveValue("137.625");
  await fit.click();
  await expect(zoom).toHaveValue(fittedZoom);

  const fontSize = page.getByRole("spinbutton", { name: "Editor font size" });
  await fontSize.fill("17.5");
  await fontSize.press("Tab");
  await expect(page.locator(".cm-editor")).toHaveCSS("font-size", "17.5px");

  await files.getByTitle("standalone.tex", { exact: true }).click();
  await run("standalone.tex");
  await expect(download).toHaveAttribute("download", "standalone.pdf");
  await files.getByTitle("main.tex", { exact: true }).click();
  await run(null);
  await expect(currentPage).toHaveValue("1");
  await expect(page.getByText("/ 2", { exact: true })).toBeVisible();

  await page.reload();
  await expect(fontSize).toHaveValue("17.5");
  await expect(page.locator(".cm-editor")).toHaveCSS("font-size", "17.5px");
});
