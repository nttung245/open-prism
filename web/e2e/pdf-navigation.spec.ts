import { expect, test } from "@playwright/test";
import { ACCESS_TOKEN, API_URL } from "./env";

test("jump to a typed page and scroll the PDF with a visible scroll bar", async ({
  page,
  request,
}) => {
  const headers = { authorization: `Bearer ${ACCESS_TOKEN}` };
  const created = await request.post(`${API_URL}/projects`, {
    headers,
    data: { name: "PDF navigation" },
  });
  expect(created.ok()).toBe(true);
  const { id } = (await created.json()) as { id: string };
  const pages = Array.from({ length: 6 }, (_, i) => `Page ${i + 1} text.`);
  const saved = await request.put(`${API_URL}/projects/${id}/files/main.tex`, {
    headers: { ...headers, "content-type": "text/plain" },
    data: String.raw`\documentclass{article}
\begin{document}
${pages.join("\n\\newpage\n")}
\end{document}`,
  });
  expect(saved.ok()).toBe(true);

  await page.goto(`/login?token=${ACCESS_TOKEN}`);
  await expect(page.getByRole("heading", { name: "Open Prism" })).toBeVisible();
  await page.goto(`/project/${id}`);
  await page.getByRole("button", { name: "Compile", exact: true }).click();
  await expect(page.getByText("No problems reported.")).toBeVisible();

  const current = page.getByRole("spinbutton", { name: "Current page" });
  await expect(current).toHaveValue("1");
  await expect(page.getByText("/ 6", { exact: true })).toBeVisible();
  const scroller = page
    .getByLabel("Page 1", { exact: true })
    .locator("xpath=ancestor::div[contains(@class, 'overflow-auto')][1]");
  await expect(scroller).toHaveCSS("scrollbar-width", "auto");

  // The typed page starts at the top of the view, 16 px down (the viewer's padding).
  const top = async (label: string) => {
    const box = await page.getByLabel(label, { exact: true }).boundingBox();
    const view = await scroller.boundingBox();
    return (box?.y ?? 0) - (view?.y ?? 0);
  };
  await current.click();
  await page.keyboard.type("4");
  await page.keyboard.press("Enter");
  await expect(current).toHaveValue("4");
  await expect.poll(() => top("Page 4")).toBeCloseTo(16, 0);

  // The last page cannot reach the top, yet it is the page asked for.
  await current.fill("6");
  await current.press("Enter");
  await expect(current).toHaveValue("6");
  await expect(page.getByLabel("Page 6", { exact: true })).toBeInViewport();

  // A page outside the document is refused and the field shows the current page again.
  await current.fill("7");
  await current.press("Tab");
  await expect(current).toHaveValue("6");

  // Scrolling by hand names the page in view again.
  await page.getByLabel("Page 6", { exact: true }).hover();
  await scroller.evaluate((element) => element.scrollTo(0, 0));
  await expect(current).toHaveValue("1");
  await current.fill("2");
  await current.press("Enter");
  await expect.poll(() => top("Page 2")).toBeCloseTo(16, 0);
  await page.mouse.wheel(0, -10_000);
  await expect(current).toHaveValue("1");
});
