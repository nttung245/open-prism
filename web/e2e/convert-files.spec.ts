import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { ACCESS_TOKEN } from "./env";

const image = (name: string) => ({
  name,
  mimeType: "image/png",
  buffer: Buffer.from(name),
});

test("convert files from the Import menu, in the chosen page order", async ({
  page,
}) => {
  // The converters are not installed where these tests run: answer in their place.
  let body = "";
  let failing = true;
  await page.route("**/api/conversions/images-to-pdf", async (route) => {
    body = route.request().postDataBuffer()?.toString("latin1") ?? "";
    if (failing) {
      await route.fulfill({
        status: 503,
        json: {
          error: { code: "conversion_busy", message: "Conversions are busy." },
        },
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/pdf",
      headers: { "content-disposition": 'attachment; filename="images.pdf"' },
      body: "%PDF-converted",
    });
  });

  await page.goto(`/login?token=${ACCESS_TOKEN}`);
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("menuitem", { name: /Convert files/ }).click();
  const dialog = page.getByRole("dialog", { name: "Convert files" });
  const convert = dialog.getByRole("button", { name: "Convert and download" });
  await expect(convert).toBeDisabled();

  await dialog.getByLabel("Conversion").selectOption("images-to-pdf");
  await dialog
    .getByLabel("Images")
    .setInputFiles([image("first.png"), image("second.png")]);
  await dialog.getByRole("button", { name: "Move second.png up" }).click();
  await expect(dialog.getByRole("listitem").first()).toContainText(
    "second.png",
  );

  // A refusal is explained and keeps the chosen files.
  await convert.click();
  await expect(dialog.getByRole("alert")).toHaveText("Conversions are busy.");
  failing = false;
  const download = page.waitForEvent("download");
  await convert.click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("images.pdf");
  expect(await readFile(await file.path(), "utf8")).toBe("%PDF-converted");
  expect(body.indexOf('filename="second.png"')).toBeGreaterThan(-1);
  expect(body.indexOf('filename="second.png"')).toBeLessThan(
    body.indexOf('filename="first.png"'),
  );
  await expect(dialog).toBeHidden();
});
