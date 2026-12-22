import { expect, test } from "@playwright/test";
import { ACCESS_TOKEN } from "./env";

test("the theme, accent and background stay chosen across reloads", async ({
  page,
}) => {
  await page.goto(`/login?token=${ACCESS_TOKEN}`);
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Appearance" })).toBeVisible();

  const html = page.locator("html");
  await page.getByRole("radio", { name: "Dark" }).check({ force: true });
  await page.getByRole("radio", { name: "Green" }).check({ force: true });
  await page.getByRole("radio", { name: "Warm" }).check({ force: true });
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect(html).toHaveAttribute("data-accent", "green");
  await expect(html).toHaveAttribute("data-background", "warm");

  // The <head> script applies the choice before the page paints, not after hydration.
  await page.reload({ waitUntil: "commit" });
  await page.waitForFunction(() => document.documentElement.dataset.theme);
  expect(
    await page.evaluate(() => ({ ...document.documentElement.dataset })),
  ).toEqual({ theme: "dark", accent: "green", background: "warm" });
  await expect(page.getByRole("radio", { name: "Dark" })).toBeChecked();

  // "System" follows the operating system's setting.
  await page.emulateMedia({ colorScheme: "light" });
  await page.getByRole("radio", { name: "System" }).check({ force: true });
  await expect(html).toHaveAttribute("data-theme", "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(html).toHaveAttribute("data-theme", "dark");

  await page.evaluate(() => localStorage.removeItem("openprism:appearance"));
});

test("rename and delete a project through the in-app dialogs", async ({
  page,
}) => {
  await page.goto(`/login?token=${ACCESS_TOKEN}`);
  // Signed in once the project list shows.
  await expect(page.getByRole("heading", { name: "Open Prism" })).toBeVisible();
  const created = await page.request.post("/api/projects", {
    data: { name: "Draft to rename", template: "blank" },
  });
  expect(created.status()).toBe(201);
  await page.reload();

  await page
    .getByRole("button", { name: "More actions for Draft to rename" })
    .click();
  await page.getByRole("menuitem", { name: "Rename…" }).click();
  const rename = page.getByRole("dialog", { name: "Rename project" });
  const field = rename.getByLabel("Project name");
  await expect(field).toBeFocused();
  await field.fill("Renamed draft");
  await field.press("Enter");
  await expect(rename).toBeHidden();
  await expect(page.getByRole("link", { name: /Renamed draft/ })).toBeVisible();

  await page
    .getByRole("button", { name: "More actions for Renamed draft" })
    .click();
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  const remove = page.getByRole("dialog", { name: "Delete “Renamed draft”?" });
  // A destructive question starts on Cancel, so Enter does not delete.
  await expect(remove.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(remove).toBeHidden();
  await expect(page.getByRole("link", { name: /Renamed draft/ })).toBeVisible();

  await page
    .getByRole("button", { name: "More actions for Renamed draft" })
    .click();
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  await remove.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("link", { name: /Renamed draft/ })).toHaveCount(
    0,
  );
});

test("rename a project from its workspace header", async ({ page }) => {
  const initialName = "Workspace draft";
  const newName = "Báo cáo thực tập";
  await page.goto(`/login?token=${ACCESS_TOKEN}`);
  await expect(page.getByRole("heading", { name: "Open Prism" })).toBeVisible();
  const created = await page.request.post("/api/projects", {
    data: { name: initialName, template: "blank" },
  });
  expect(created.status()).toBe(201);
  await page.reload();
  await page.getByRole("link", { name: new RegExp(initialName) }).click();

  const title = page.getByRole("button", { name: initialName, exact: true });
  const rename = page.getByRole("dialog", { name: "Rename project" });
  const field = rename.getByLabel("Project name");
  await title.press("Enter");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(initialName);
  await field.fill("   ");
  await expect(rename.getByRole("button", { name: "Rename" })).toBeDisabled();
  await field.press("Escape");
  await expect(rename).toBeHidden();
  await expect(title).toBeVisible();

  await title.click();
  await field.fill(`  ${newName}  `);
  await field.press("Enter");
  const heading = page.getByRole("heading", { name: newName, exact: true });
  await expect(heading).toBeVisible();
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("link", { name: new RegExp(newName) }).click();
  await expect(heading).toBeVisible();
  await page.reload();
  await expect(heading).toBeVisible();
});
