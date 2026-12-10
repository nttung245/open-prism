import { redirect } from "next/navigation";

/** MCP connections moved into Settings; old links still land there. */
export default function McpSettingsPage() {
  redirect("/settings#mcp");
}
