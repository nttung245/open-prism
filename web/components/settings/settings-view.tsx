"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bot,
  CircleCheck,
  CircleX,
  KeyRound,
  LoaderCircle,
  Pencil,
  Plug,
  Plus,
  Trash2,
} from "lucide-react";
import {
  type ReactNode,
  type SubmitEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { confirmAction } from "@/components/ui/alert";
import { Button, IconButton } from "@/components/ui/button";
import { Field, INPUT } from "@/components/ui/field";
import { Group, RowIcon, Section } from "@/components/ui/group";
import { Page } from "@/components/ui/page";
import { parseReasoning, REASONING_OPTIONS } from "@/lib/ai/reasoning";
import { apiFetch, apiJson, errorMessage } from "@/lib/api/client";
import type { ModelRef } from "@/lib/api/types/ModelRef";
import type { ProviderKind } from "@/lib/api/types/ProviderKind";
import type { ProviderKindInfo } from "@/lib/api/types/ProviderKindInfo";
import type { ProviderTestResult } from "@/lib/api/types/ProviderTestResult";
import type { ProviderView } from "@/lib/api/types/ProviderView";
import type { Roles } from "@/lib/api/types/Roles";
import { fetchSession, SESSION_KEY } from "@/lib/auth";
import { AppearanceSection } from "./appearance-section";
import { McpSection } from "./mcp-section";

const PROVIDERS = ["providers"] as const;
const ROLES = ["roles"] as const;
const DEFAULT_ROLES = ["roles", "defaults"] as const;

/**
 * Whose AI settings a page shows:
 * - `single`: single-user mode, everything as one person;
 * - `mine`: server mode, Settings: shared and personal providers, the person's own models;
 * - `shared`: server mode, the admin page: shared providers and the default models.
 */
export type AiScope = "single" | "mine" | "shared";

export function SettingsView() {
  const session = useQuery({ queryKey: SESSION_KEY, queryFn: fetchSession });
  const server = session.data?.mode === "server";
  return (
    <Page title="Settings">
      <AppearanceSection />
      {session.error && (
        <p className="px-1 text-sm text-danger">
          {errorMessage(session.error)}
        </p>
      )}
      {session.data && (
        <AiSettings
          scope={server ? "mine" : "single"}
          isAdmin={session.data.user?.role === "admin"}
        />
      )}
      <McpSection />
    </Page>
  );
}

/** Providers, then the models of each role, for `scope`. */
export function AiSettings({
  scope,
  isAdmin,
}: {
  scope: AiScope;
  isAdmin: boolean;
}) {
  const kinds = useQuery({
    queryKey: ["provider-kinds"],
    queryFn: () => apiJson<ProviderKindInfo[]>("/api/settings/provider-kinds"),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const providers = useQuery({
    queryKey: PROVIDERS,
    queryFn: () => apiJson<ProviderView[]>("/api/settings/providers"),
  });
  // Models found by "Test connection", per provider.
  const [models, setModels] = useState<Record<string, string[]>>({});
  const shown =
    scope === "shared"
      ? providers.data?.filter((provider) => provider.shared)
      : providers.data;

  return (
    <>
      <Section
        id="providers"
        title={scope === "shared" ? "Shared AI providers" : "AI providers"}
        description={
          <>
            {scope === "shared"
              ? "Everyone on this server can use these. "
              : scope === "mine"
                ? "Shared providers are set up by an admin; add your own key as a personal provider, which only you see and use. "
                : ""}
            Keys are stored on this server and never sent back to the browser.
          </>
        }
      >
        {providers.error && (
          <p className="px-1 text-sm text-danger">
            {errorMessage(providers.error)}
          </p>
        )}
        {shown && shown.length > 0 && (
          <Group as="ul">
            {shown.map((provider) => (
              <ProviderCard
                key={provider.id}
                provider={provider}
                kind={kinds.data?.find((k) => k.kind === provider.kind)}
                badge={
                  scope === "mine"
                    ? provider.shared
                      ? "Shared"
                      : "Personal"
                    : undefined
                }
                canManage={scope !== "mine" || !provider.shared || isAdmin}
                onModels={(list) =>
                  setModels((current) => ({ ...current, [provider.id]: list }))
                }
              />
            ))}
          </Group>
        )}
        {kinds.data && shown && (
          <AddProvider
            kinds={kinds.data}
            scope={scope}
            startOpen={shown.length === 0}
          />
        )}
      </Section>

      {shown && (
        <RolesForm
          scope={scope}
          providers={shown}
          models={models}
          onModels={setModels}
        />
      )}
    </>
  );
}

function ProviderCard({
  provider,
  kind,
  badge,
  canManage,
  onModels,
}: {
  provider: ProviderView;
  kind: ProviderKindInfo | undefined;
  badge?: "Shared" | "Personal";
  canManage: boolean;
  onModels: (models: string[]) => void;
}) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [result, setResult] = useState<ProviderTestResult | null>(null);
  const test = useMutation({
    mutationFn: () =>
      apiJson<ProviderTestResult>(
        `/api/settings/providers/${provider.id}/test`,
        {
          method: "POST",
        },
      ),
    onSuccess: (outcome) => {
      setResult(outcome);
      if (outcome.ok) onModels(outcome.models);
    },
  });
  const remove = useMutation({
    mutationFn: () =>
      apiFetch(`/api/settings/providers/${provider.id}`, { method: "DELETE" }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: PROVIDERS });
      void queryClient.invalidateQueries({ queryKey: ROLES });
    },
  });

  return (
    <li className="flex flex-col">
      <div className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
        <RowIcon>
          <Bot />
        </RowIcon>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 text-[15px] leading-snug font-medium">
            <span className="truncate">{provider.name}</span>
            {badge && (
              <span
                className={`shrink-0 rounded-full px-2 py-px text-[11px] font-medium ${badge === "Shared" ? "bg-fill text-muted" : "bg-accent/12 text-accent"}`}
              >
                {badge}
              </span>
            )}
          </p>
          <p className="mt-0.5 truncate text-[13px] text-muted">
            {kind?.label ?? provider.kind}
            {(provider.baseUrl ?? kind?.defaultBaseUrl) &&
              ` · ${provider.baseUrl ?? kind?.defaultBaseUrl}`}
            {kind?.needsApiKey &&
              (provider.hasApiKey ? " · key saved" : " · no key")}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            size="sm"
            onClick={() => test.mutate()}
            disabled={test.isPending}
          >
            {test.isPending ? (
              <LoaderCircle className="size-3.5 animate-spin" />
            ) : (
              <Plug className="size-3.5" />
            )}
            Test connection
          </Button>
          {canManage && (
            <>
              <IconButton
                label="Edit"
                aria-pressed={editing}
                onClick={() => setEditing((v) => !v)}
              >
                <Pencil className="size-4" />
              </IconButton>
              <IconButton
                label="Delete"
                className="hover:text-danger"
                onClick={async () => {
                  const ok = await confirmAction({
                    title: `Delete the provider “${provider.name}”?`,
                    confirmLabel: "Delete",
                    destructive: true,
                  });
                  if (ok) remove.mutate();
                }}
              >
                <Trash2 className="size-4" />
              </IconButton>
            </>
          )}
        </div>
      </div>
      {(result || test.error || remove.error) && (
        <div className="-mt-1 flex flex-col gap-1 px-4 pb-3 pl-14">
          {result && (
            <p
              className={`flex items-start gap-1.5 text-[13px] ${result.ok ? "text-muted" : "text-danger"}`}
            >
              {result.ok ? (
                <CircleCheck className="mt-0.5 size-3.5 shrink-0 text-success" />
              ) : (
                <CircleX className="mt-0.5 size-3.5 shrink-0" />
              )}
              {result.ok
                ? `Connected. ${result.models.length} models available.`
                : result.error}
            </p>
          )}
          {test.error && (
            <p className="text-[13px] text-danger">
              {errorMessage(test.error)}
            </p>
          )}
          {remove.error && (
            <p className="text-[13px] text-danger">
              {errorMessage(remove.error)}
            </p>
          )}
        </div>
      )}
      {editing && (
        <EditProvider
          provider={provider}
          kind={kind}
          onDone={() => setEditing(false)}
        />
      )}
    </li>
  );
}

function EditProvider({
  provider,
  kind,
  onDone,
}: {
  provider: ProviderView;
  kind: ProviderKindInfo | undefined;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(provider.name);
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const save = useMutation({
    mutationFn: (body: Record<string, string>) =>
      apiJson<ProviderView>(`/api/settings/providers/${provider.id}`, {
        method: "PATCH",
        json: body,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: PROVIDERS });
      onDone();
    },
  });
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const body: Record<string, string> = { name, baseUrl };
    if (apiKey) body.apiKey = apiKey;
    save.mutate(body);
  };
  return (
    <form
      onSubmit={submit}
      className="grid gap-4 border-t border-border bg-fill/40 p-4 sm:grid-cols-2"
    >
      <Field label="Name">
        {(id) => (
          <input
            id={id}
            className={INPUT}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <Field label="Base URL">
        {(id) => (
          <input
            id={id}
            className={INPUT}
            value={baseUrl}
            placeholder={kind?.defaultBaseUrl ?? "https://…/v1"}
            onChange={(e) => setBaseUrl(e.target.value)}
          />
        )}
      </Field>
      <Field
        label="API key"
        hint={
          provider.hasApiKey ? "Leave empty to keep the saved key." : undefined
        }
        className="sm:col-span-2"
      >
        {(id) => (
          <input
            id={id}
            className={INPUT}
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
          />
        )}
      </Field>
      {save.error && (
        <p className="text-[13px] text-danger sm:col-span-2">
          {errorMessage(save.error)}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
        {provider.hasApiKey && (
          <Button
            variant="danger"
            onClick={() => save.mutate({ apiKey: "" })}
            disabled={save.isPending}
          >
            <KeyRound className="size-4" /> Remove key
          </Button>
        )}
        <span className="flex-1" />
        <Button onClick={onDone}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={save.isPending}>
          Save
        </Button>
      </div>
    </form>
  );
}

function AddProvider({
  kinds,
  scope,
  startOpen,
}: {
  kinds: ProviderKindInfo[];
  scope: AiScope;
  /** Open at first when there is no provider yet. */
  startOpen: boolean;
}) {
  const queryClient = useQueryClient();
  const [opened, setOpened] = useState(false);
  const open = startOpen || opened;
  const [kind, setKind] = useState<ProviderKind>("openai");
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const info = kinds.find((k) => k.kind === kind);
  const create = useMutation({
    mutationFn: () =>
      apiJson<ProviderView>("/api/settings/providers", {
        method: "POST",
        json: {
          kind,
          name: name.trim() || info?.label || kind,
          baseUrl: baseUrl.trim() || undefined,
          apiKey: apiKey.trim() || undefined,
          shared: scope === "shared" ? true : undefined,
        },
      }),
    onSuccess: () => {
      setName("");
      setBaseUrl("");
      setApiKey("");
      setOpened(false);
      void queryClient.invalidateQueries({ queryKey: PROVIDERS });
    },
  });
  const title =
    scope === "shared"
      ? "Add a shared provider"
      : scope === "mine"
        ? "Add a personal provider"
        : "Add a provider";
  if (!open) {
    return (
      <Button
        variant="tinted"
        className="self-start"
        onClick={() => setOpened(true)}
      >
        <Plus className="size-4" /> Add provider
      </Button>
    );
  }
  return (
    <Group>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          create.mutate();
        }}
        className="grid gap-4 p-4 sm:grid-cols-2"
      >
        <p className="text-[15px] font-semibold sm:col-span-2">{title}</p>
        <Field label="Type">
          {(id) => (
            <select
              id={id}
              className={INPUT}
              value={kind}
              onChange={(e) => setKind(e.target.value as ProviderKind)}
            >
              {kinds.map((k) => (
                <option key={k.kind} value={k.kind}>
                  {k.label}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Name">
          {(id) => (
            <input
              id={id}
              className={INPUT}
              value={name}
              placeholder={info?.label}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <Field
          label={`Base URL ${info?.needsBaseUrl ? "(required)" : "(optional)"}`}
        >
          {(id) => (
            <input
              id={id}
              className={INPUT}
              value={baseUrl}
              placeholder={info?.defaultBaseUrl ?? "http://localhost:1234/v1"}
              onChange={(e) => setBaseUrl(e.target.value)}
            />
          )}
        </Field>
        <Field label={`API key${info?.needsApiKey ? "" : " (optional)"}`}>
          {(id) => (
            <input
              id={id}
              className={INPUT}
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
          )}
        </Field>
        {create.error && (
          <p className="text-[13px] text-danger sm:col-span-2">
            {errorMessage(create.error)}
          </p>
        )}
        <div className="flex justify-end gap-2 sm:col-span-2">
          {!startOpen && (
            <Button onClick={() => setOpened(false)}>Cancel</Button>
          )}
          <Button type="submit" variant="primary" disabled={create.isPending}>
            <Plus className="size-4" /> Add provider
          </Button>
        </div>
      </form>
    </Group>
  );
}

function RolesForm({
  scope,
  providers,
  models,
  onModels,
}: {
  scope: AiScope;
  providers: ProviderView[];
  models: Record<string, string[]>;
  onModels: (
    update: (current: Record<string, string[]>) => Record<string, string[]>,
  ) => void;
}) {
  const queryClient = useQueryClient();
  // The person's own choices, or (admin page) the defaults everyone else falls back to.
  const path =
    scope === "shared" ? "/api/settings/default-roles" : "/api/settings/roles";
  const key = scope === "shared" ? DEFAULT_ROLES : ROLES;
  const roles = useQuery({
    queryKey: key,
    queryFn: () => apiJson<Roles>(path),
  });
  const defaults = useQuery({
    queryKey: DEFAULT_ROLES,
    queryFn: () => apiJson<Roles>("/api/settings/default-roles"),
    enabled: scope === "mine",
  });
  const [agent, setAgent] = useState<ModelRef | null>(null);
  const [fast, setFast] = useState<ModelRef | null>(null);
  useEffect(() => {
    if (roles.data) {
      setAgent(roles.data.agent);
      setFast(roles.data.fast);
    }
  }, [roles.data]);
  const save = useMutation({
    mutationFn: () =>
      apiJson<Roles>(path, {
        method: "PUT",
        json: { agent, fast },
      }),
    onSuccess: (saved) => {
      queryClient.setQueryData(key, saved);
      // The defaults also show on the Settings page.
      if (scope === "shared")
        void queryClient.invalidateQueries({ queryKey: ROLES });
    },
  });
  const describe = (model: ModelRef | null | undefined, none: string) =>
    model
      ? `${providers.find((p) => p.id === model.providerId)?.name ?? "a provider"} · ${model.model}`
      : none;
  const requested = useRef(new Set<string>());
  const load = useCallback(
    async (providerId: string) => {
      if (requested.current.has(providerId)) return;
      requested.current.add(providerId);
      try {
        const result = await apiJson<ProviderTestResult>(
          `/api/settings/providers/${providerId}/test`,
          { method: "POST" },
        );
        if (result.ok) {
          onModels((current) => ({ ...current, [providerId]: result.models }));
        }
      } catch {
        // The model name can still be typed.
      }
    },
    [onModels],
  );

  return (
    <Section
      id="models"
      title={
        scope === "shared"
          ? "Default models"
          : scope === "mine"
            ? "Your models"
            : "Models"
      }
      description={
        <>
          The agent model answers the chat and proposes edits; it should support
          tool calling. The fast model runs quick actions on a selection.
          {scope === "shared" &&
            " Everyone who has not chosen their own models uses these."}
          {scope === "mine" &&
            " Leave a role empty to use the default an admin chose."}
        </>
      }
    >
      {providers.length === 0 ? (
        <p className="px-1 text-sm text-muted">
          {scope === "shared"
            ? "Add a shared provider first."
            : "Add a provider first."}
        </p>
      ) : (
        <>
          <Group>
            <RolePicker
              label="Agent"
              summary="Chat and proposed edits"
              value={agent}
              providers={providers}
              models={models}
              onLoad={load}
              onChange={setAgent}
              emptyLabel={scope === "mine" ? "Use the default" : undefined}
              hint={
                scope === "mine"
                  ? `Default: ${describe(defaults.data?.agent, "none yet; ask an admin, or choose one")}`
                  : undefined
              }
            />
            <RolePicker
              label="Fast"
              summary="Quick actions on a selection"
              value={fast}
              providers={providers}
              models={models}
              onLoad={load}
              onChange={setFast}
              optional
              emptyLabel={scope === "mine" ? "Use the default" : undefined}
              hint={
                scope === "mine"
                  ? `Default: ${describe(defaults.data?.fast, "same as Agent")}`
                  : undefined
              }
            />
          </Group>
          {save.error && (
            <p className="px-1 text-[13px] text-danger">
              {errorMessage(save.error)}
            </p>
          )}
          <div className="flex items-center justify-end gap-3">
            {save.isSuccess && (
              <span className="flex items-center gap-1 text-[13px] text-muted">
                <CircleCheck className="size-3.5 text-success" /> Saved.
              </span>
            )}
            <Button
              variant="primary"
              onClick={() => save.mutate()}
              disabled={save.isPending}
            >
              Save models
            </Button>
          </div>
        </>
      )}
    </Section>
  );
}

function RolePicker({
  label,
  summary,
  value,
  providers,
  models,
  optional = false,
  emptyLabel,
  hint,
  onLoad,
  onChange,
}: {
  label: string;
  summary: string;
  emptyLabel?: string;
  hint?: ReactNode;
  value: ModelRef | null;
  providers: ProviderView[];
  models: Record<string, string[]>;
  optional?: boolean;
  onLoad: (providerId: string) => void;
  onChange: (value: ModelRef | null) => void;
}) {
  const listId = `models-${label}`;
  const providerId = value?.providerId ?? "";
  const options = useMemo(() => models[providerId] ?? [], [models, providerId]);
  useEffect(() => {
    if (providerId) onLoad(providerId);
  }, [providerId, onLoad]);
  return (
    <div className="flex flex-col gap-3 p-4">
      <div>
        <p className="text-[15px] font-semibold">{label}</p>
        <p className="text-[13px] text-muted">{summary}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-[1fr_1.25fr_9rem]">
        <Field label="Provider">
          {(id) => (
            <select
              id={id}
              className={INPUT}
              value={providerId}
              onChange={(e) =>
                onChange(
                  e.target.value
                    ? { providerId: e.target.value, model: "" }
                    : null,
                )
              }
            >
              <option value="">
                {emptyLabel ?? (optional ? "Same as agent" : "Choose…")}
              </option>
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Model">
          {(id) => (
            <>
              <input
                id={id}
                className={INPUT}
                list={listId}
                value={value?.model ?? ""}
                disabled={!providerId}
                placeholder={
                  options.length > 0
                    ? "Pick or type a model"
                    : "Type a model name"
                }
                onChange={(e) =>
                  providerId &&
                  onChange({
                    providerId,
                    model: e.target.value,
                    reasoning: value?.reasoning,
                  })
                }
              />
              <datalist id={listId}>
                {options.map((model) => (
                  <option key={model} value={model} />
                ))}
              </datalist>
            </>
          )}
        </Field>
        <Field label="Reasoning">
          {(id) => (
            <select
              id={id}
              className={INPUT}
              title="How much the model thinks before answering, for models that support it"
              value={value?.reasoning ?? ""}
              disabled={!providerId}
              onChange={(e) =>
                value &&
                onChange({
                  ...value,
                  reasoning: parseReasoning(e.target.value),
                })
              }
            >
              {REASONING_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      {hint && <p className="text-[13px] text-muted">{hint}</p>}
    </div>
  );
}
