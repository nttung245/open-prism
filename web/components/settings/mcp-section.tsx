"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, KeyRound, Plus } from "lucide-react";
import { useState } from "react";
import { Button, IconButton } from "@/components/ui/button";
import { Field, INPUT } from "@/components/ui/field";
import { Group, Row, Section } from "@/components/ui/group";
import { apiFetch, apiJson, errorMessage } from "@/lib/api/client";
import type { IssuedMcpToken } from "@/lib/api/types/IssuedMcpToken";
import type { McpTokenView } from "@/lib/api/types/McpTokenView";
import { useHydrated } from "@/lib/use-hydrated";

const TOKENS_PATH = "/api/mcp-tokens";
const TOKENS_KEY = ["mcp-tokens"] as const;

/** The MCP endpoint, its access tokens, and a form to create one. */
export function McpSection() {
  const hydrated = useHydrated();
  const endpoint = `${hydrated ? window.location.origin : ""}/api/mcp`;
  const client = useQueryClient();
  const [name, setName] = useState("");
  const [adding, setAdding] = useState(false);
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
      setAdding(false);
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
  const error = issue.error ?? revoke.error ?? tokens.error;
  const showForm = adding || tokens.data?.length === 0;

  return (
    <Section
      id="mcp"
      title="MCP connections"
      description="Connect an MCP client to read your projects, compile LaTeX, and propose edits for you to review in the assistant. Tokens expire after 30 days."
    >
      <Group>
        <Row
          title="Server URL"
          detail={
            <code className="font-mono text-xs select-all">{endpoint}</code>
          }
        >
          <CopyButton text={endpoint} label="Copy the server URL" />
        </Row>
      </Group>

      {issue.data && (
        <Group className="ring-1 ring-accent/40">
          <div className="flex flex-col gap-3 p-4">
            <Field
              label="Copy this token now. Open Prism shows it once."
              hint="Set it as the client’s bearer credential."
            >
              {(id) => (
                <div className="flex gap-2">
                  <input
                    id={id}
                    aria-label="New MCP token"
                    readOnly
                    value={issue.data.token}
                    onFocus={(event) => event.target.select()}
                    className={`${INPUT} font-mono text-xs`}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <CopyButton text={issue.data.token} label="Copy the token" />
                </div>
              )}
            </Field>
            <Button className="self-end" onClick={() => issue.reset()}>
              Hide token
            </Button>
          </div>
        </Group>
      )}

      <Group as="ul" aria-labelledby="active-mcp-tokens">
        <li className="flex items-center justify-between gap-3 px-4 pt-3 pb-2">
          <h3
            id="active-mcp-tokens"
            className="text-[13px] font-medium text-muted"
          >
            Active tokens
          </h3>
          {!showForm && !issue.data && (
            <Button size="sm" variant="tinted" onClick={() => setAdding(true)}>
              <Plus className="size-3.5" /> New token
            </Button>
          )}
        </li>
        {tokens.isPending && (
          <li className="px-4 py-3 text-sm text-muted">Loading tokens…</li>
        )}
        {tokens.data?.length === 0 && (
          <li className="px-4 py-3 text-sm text-muted">No active tokens.</li>
        )}
        {tokens.data?.map((token) => (
          <Row
            as="li"
            key={token.id}
            icon={<KeyRound className="size-4 shrink-0 text-muted" />}
            title={<span className="break-words">{token.name}</span>}
            detail={`Expires ${new Date(token.expiresAt).toLocaleDateString()}`}
          >
            <Button
              size="sm"
              variant="danger"
              disabled={revoke.isPending}
              onClick={() => revoke.mutate(token.id)}
              aria-label={`Revoke ${token.name}`}
            >
              Revoke
            </Button>
          </Row>
        ))}
        {showForm && !issue.data && (
          <li>
            <form
              className="flex flex-wrap items-end gap-3 p-4"
              onSubmit={(event) => {
                event.preventDefault();
                const trimmed = name.trim();
                if (trimmed && !issue.isPending) issue.mutate(trimmed);
              }}
            >
              <Field label="Token name" className="min-w-52 flex-1">
                {(id) => (
                  <input
                    id={id}
                    className={INPUT}
                    value={name}
                    placeholder="e.g. Claude Desktop"
                    onChange={(event) => setName(event.target.value)}
                    maxLength={80}
                    required
                  />
                )}
              </Field>
              {adding && (
                <Button onClick={() => setAdding(false)}>Cancel</Button>
              )}
              <Button
                type="submit"
                variant="primary"
                disabled={issue.isPending || !name.trim()}
              >
                Create token
              </Button>
            </form>
          </li>
        )}
      </Group>
      {error && (
        <p role="alert" className="px-1 text-sm text-danger">
          {errorMessage(error)}
        </p>
      )}
    </Section>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <IconButton
      label={copied ? "Copied" : label}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? (
        <Check className="size-4 text-success" />
      ) : (
        <Copy className="size-4" />
      )}
    </IconButton>
  );
}
