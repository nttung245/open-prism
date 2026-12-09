import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { McpConnections } from "./mcp-connections";

export const metadata: Metadata = { title: "MCP · Open Prism" };

export default function McpSettingsPage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 px-6 py-12">
      <header className="flex flex-col gap-3">
        <Link
          className="inline-flex w-fit items-center gap-2 text-sm text-muted hover:text-foreground"
          href="/"
        >
          <ArrowLeft className="size-4" /> Projects
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">
          MCP connections
        </h1>
        <p className="text-sm text-muted">
          Connect an MCP client to read your projects, compile LaTeX, and
          propose edits for you to review in the assistant.
        </p>
      </header>
      <McpConnections />
    </main>
  );
}
