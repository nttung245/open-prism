import { expect, test } from "@playwright/test";
import { ACCESS_TOKEN } from "./env";

test("connects a client through MCP and applies its proposal in the browser", async ({
  page,
  request,
}) => {
  await page.goto(`/login?token=${ACCESS_TOKEN}`);
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "MCP connections" }),
  ).toBeVisible();
  await page.getByLabel("Token name").fill("MCP test client");
  await page.getByRole("button", { name: "Create token" }).click();
  const tokenField = page.getByLabel("New MCP token");
  await expect(tokenField).toBeVisible();
  const token = await tokenField.inputValue();
  await page.getByRole("button", { name: "Hide token" }).click();
  await expect(tokenField).toHaveCount(0);

  const created = await page.request.post("/api/projects", {
    data: { name: "External edit", template: "blank" },
  });
  expect(created.status()).toBe(201);
  const { id: projectId } = await created.json();
  const mcp = (method: string, params: object) =>
    request.post("/api/mcp", {
      headers: {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
        "mcp-protocol-version": "2025-11-25",
      },
      data: { jsonrpc: "2.0", id: 1, method, params },
    });
  const listing = await mcp("tools/list", {});
  expect(listing.status()).toBe(200);
  expect(
    (await listing.json()).result.tools.map(
      (tool: { name: string }) => tool.name,
    ),
  ).toContain("propose_edit");

  const draft = "A proposed introduction from the MCP client.";
  const proposed = await mcp("tools/call", {
    name: "propose_edit",
    arguments: {
      projectId,
      path: "introduction.tex",
      summary: "Add an introduction",
      edits: [{ old: "", new: draft }],
    },
  });
  const { projectPath, threadId } = (await proposed.json()).result
    .structuredContent;
  const file = `/api/projects/${projectId}/files/introduction.tex`;
  expect((await page.request.get(file)).status()).toBe(404);

  await page.goto(projectPath);
  await page.getByRole("button", { name: "Show the assistant" }).click();
  await page
    .getByRole("combobox", { name: "Conversation", exact: true })
    .selectOption(threadId);
  await expect(page.getByText("Add an introduction")).toBeVisible();
  await page.getByRole("button", { name: "Apply selected" }).click();
  await expect(page.getByText("Proposed edits", { exact: true })).toHaveCount(
    0,
  );
  expect(await (await page.request.get(file)).text()).toBe(draft);
  await expect
    .poll(async () => {
      const view = await page.request.get(`/api/ai/threads/${threadId}`);
      return (await view.json()).patches[0].status;
    })
    .toBe("accepted");

  await page.goto("/settings/mcp");
  await page.getByRole("button", { name: "Revoke MCP test client" }).click();
  await expect(page.getByText("No active tokens.")).toBeVisible();
  expect((await mcp("tools/list", {})).status()).toBe(401);
});
