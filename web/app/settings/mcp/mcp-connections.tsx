"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { apiFetch, apiJson } from "@/lib/api/client";
import type { IssuedMcpToken } from "@/lib/api/types/IssuedMcpToken";
import type { McpTokenView } from "@/lib/api/types/McpTokenView";
import { useHydrated } from "@/lib/use-hydrated";

const TOKENS_PATH = "/api/mcp-tokens";
const TOKENS_KEY = ["mcp-tokens"] as const;

export function McpConnections() {
  const hydrated = useHydrated();
  const endpoint = `${hydrated ? window.location.origin : ""}/api/mcp`;
  const client = useQueryClient();
  const [name, setName] = useState("");
  const tokens = useQuery({
    queryKey: TOKENS_KEY,
    queryFn: () => apiJson<McpTokenView[]>(TOKENS_PATH),
  });
  const issue = useMutation({
    gcTime: 0,
    mutationFn: (name: string) =>
      apiJson<IssuedMcpToken>(TOKENS_PATH, { method: "POST", json: { name } }),
    onSuccess: () => {
      setName("");
      return client.invalidateQueries({ queryKey: TOKENS_KEY });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`${TOKENS_PATH}/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),
    onSuccess: (_response, id) => {
      if (issue.data?.credential.id === id) issue.reset();
      return client.invalidateQueries({ queryKey: TOKENS_KEY });
    },
  });

  return (
    <>
      <div className="flex flex-col gap-2 rounded-lg border border-border bg-panel p-4 text-sm">
        <p>Use this Streamable HTTP URL in your MCP client.</p>
        <code className="break-all select-all">{endpoint}</code>
        <p className="text-muted">
          Set the token as the client’s bearer credential. Tokens expire after
          30 days.
        </p>
      </div>

      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const trimmed = name.trim();
          if (trimmed && !issue.isPending && !issue.data) issue.mutate(trimmed);
        }}
      >
        <label className="flex min-w-52 flex-1 flex-col gap-1 text-sm">
          Token name
          <input
            className="rounded-md border border-border bg-background px-2 py-1.5"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={80}
            required
          />
        </label>
        <Button
          type="submit"
          variant="primary"
          disabled={issue.isPending || Boolean(issue.data) || !name.trim()}
        >
          Create token
        </Button>
      </form>

      {issue.data && (
        <div className="flex flex-wrap items-end gap-2 rounded-lg border border-accent/40 bg-accent/5 p-4">
          <label className="flex min-w-52 flex-1 flex-col gap-1 text-sm">
            Copy this token now. Open Prism shows it once.
            <input
              aria-label="New MCP token"
              readOnly
              value={issue.data.token}
              onFocus={(event) => event.target.select()}
              className="rounded-md border border-border bg-background px-2 py-1.5 font-mono text-xs"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <Button onClick={() => issue.reset()}>Hide token</Button>
        </div>
      )}

      <section
        className="flex flex-col gap-2"
        aria-labelledby="active-mcp-tokens"
      >
        <h2 id="active-mcp-tokens" className="font-medium">
          Active tokens
        </h2>
        {tokens.isPending && (
          <p className="text-sm text-muted">Loading tokens…</p>
        )}
        {tokens.data?.length === 0 && (
          <p className="text-sm text-muted">No active tokens.</p>
        )}
        {tokens.data && tokens.data.length > 0 && (
          <ul className="divide-y divide-border rounded-md border border-border">
            {tokens.data.map((token) => (
              <li
                key={token.id}
                className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
              >
                <div className="min-w-0">
                  <p className="break-words font-medium">{token.name}</p>
                  <p className="text-xs text-muted">
                    Expires {new Date(token.expiresAt).toLocaleDateString()}
                  </p>
                </div>
                <Button
                  variant="danger"
                  disabled={revoke.isPending}
                  onClick={() => revoke.mutate(token.id)}
                  aria-label={`Revoke ${token.name}`}
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {(issue.error ?? revoke.error ?? tokens.error) && (
        <p role="alert" className="text-sm text-danger">
          {(issue.error ?? revoke.error ?? tokens.error)?.message}
        </p>
      )}
    </>
  );
}
