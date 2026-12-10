"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderKanban, Link2, Lock, LockOpen, Plus } from "lucide-react";
import { type SubmitEvent, useState } from "react";
import { confirmAction } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Group, Section } from "@/components/ui/group";
import { FIELD } from "@/components/ui/modal";
import { apiJson, errorMessage } from "@/lib/api/client";
import type { CreateUserRequest } from "@/lib/api/types/CreateUserRequest";
import type { LinkResponse } from "@/lib/api/types/LinkResponse";
import type { MemberView } from "@/lib/api/types/MemberView";
import type { UpdateUserRequest } from "@/lib/api/types/UpdateUserRequest";
import type { UserProjectView } from "@/lib/api/types/UserProjectView";
import type { UserRole } from "@/lib/api/types/UserRole";
import type { UserView } from "@/lib/api/types/UserView";
import type { UserWithLink } from "@/lib/api/types/UserWithLink";
import { usernameProblem } from "@/lib/auth";
import { CopyLink } from "./copy-link";

const USERS = ["users"] as const;

function day(ms: number | null): string {
  return ms === null
    ? "never"
    : new Date(ms).toLocaleDateString(undefined, { dateStyle: "medium" });
}

/** The accounts of the server: adding people, locking them, roles and set-password links. */
export function UsersSection({ me }: { me: string }) {
  const users = useQuery({
    queryKey: USERS,
    queryFn: () => apiJson<UserView[]>("/api/users"),
  });
  const active = users.data?.filter((user) => !user.disabled) ?? [];

  return (
    <Section
      id="people"
      title="People"
      description="Nobody signs up by themselves: add people here and send each one the link to set their password. A locked account cannot sign in, and its sessions end at once."
    >
      {users.error && (
        <p className="px-1 text-sm text-danger">{errorMessage(users.error)}</p>
      )}
      {users.data && users.data.length > 0 && (
        <Group as="ul">
          {users.data.map((user) => (
            <UserRow
              key={user.id}
              user={user}
              isMe={user.id === me}
              others={active.filter((other) => other.id !== user.id)}
            />
          ))}
        </Group>
      )}
      <AddUser />
    </Section>
  );
}

function AddUser() {
  const client = useQueryClient();
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<UserRole>("user");
  const [problem, setProblem] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: (body: CreateUserRequest) =>
      apiJson<UserWithLink>("/api/users", { method: "POST", json: body }),
    onSuccess: () => {
      setUsername("");
      setDisplayName("");
      setRole("user");
      void client.invalidateQueries({ queryKey: USERS });
    },
  });
  const onSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const found =
      usernameProblem(username) ??
      (displayName.trim() ? null : "Enter the person's name.");
    setProblem(found);
    if (!found) {
      create.mutate({
        username: username.trim(),
        displayName: displayName.trim(),
        role,
      });
    }
  };
  const error = problem ?? (create.error ? errorMessage(create.error) : null);

  return (
    <form
      onSubmit={onSubmit}
      noValidate
      className="grid gap-4 rounded-2xl bg-card p-4 shadow-card sm:grid-cols-[1fr_1fr_8rem]"
    >
      <p className="text-[15px] font-semibold sm:col-span-3">Add a person</p>
      <label className="flex flex-col gap-1.5 text-[13px] font-medium text-foreground/85">
        User name
        <input
          name="new-username"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={username}
          onChange={(event) => setUsername(event.target.value)}
          className={FIELD}
        />
      </label>
      <label className="flex flex-col gap-1.5 text-[13px] font-medium text-foreground/85">
        Name
        <input
          name="new-display-name"
          autoComplete="off"
          value={displayName}
          onChange={(event) => setDisplayName(event.target.value)}
          className={FIELD}
        />
      </label>
      <label className="flex flex-col gap-1.5 text-[13px] font-medium text-foreground/85">
        Role
        <select
          name="new-role"
          value={role}
          onChange={(event) => setRole(event.target.value as UserRole)}
          className={FIELD}
        >
          <option value="user">User</option>
          <option value="admin">Admin</option>
        </select>
      </label>
      {error && (
        <p role="alert" className="text-xs text-danger sm:col-span-3">
          {error}
        </p>
      )}
      {create.data && (
        <div className="sm:col-span-3">
          <CopyLink
            link={create.data.link}
            note={`Send this link to ${create.data.user.displayName}: it sets their password, works once, and expires in 7 days.`}
          />
        </div>
      )}
      <div className="flex justify-end sm:col-span-3">
        <Button type="submit" variant="primary" disabled={create.isPending}>
          <Plus className="size-4" /> Add
        </Button>
      </div>
    </form>
  );
}

function UserRow({
  user,
  isMe,
  others,
}: {
  user: UserView;
  isMe: boolean;
  others: UserView[];
}) {
  const client = useQueryClient();
  const [projectsOpen, setProjectsOpen] = useState(false);
  const update = useMutation({
    mutationFn: (body: UpdateUserRequest) =>
      apiJson<UserView>(`/api/users/${user.id}`, {
        method: "PATCH",
        json: body,
      }),
    onSuccess: () => void client.invalidateQueries({ queryKey: USERS }),
  });
  const link = useMutation({
    mutationFn: () =>
      apiJson<LinkResponse>(`/api/users/${user.id}/link`, { method: "POST" }),
  });
  const error = update.error ?? link.error;

  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-medium">
            {user.displayName}
            {isMe && (
              <span className="ml-2 text-xs font-normal text-muted">you</span>
            )}
            {user.disabled && (
              <span className="ml-2 rounded-full bg-danger/12 px-2 py-px text-[11px] font-medium text-danger">
                Locked
              </span>
            )}
            {!user.hasPassword && !user.disabled && (
              <span className="ml-2 rounded-full bg-fill px-2 py-px text-[11px] font-medium text-muted">
                No password yet
              </span>
            )}
          </p>
          <p className="mt-0.5 truncate text-[13px] text-muted">
            {user.username} · added {day(user.createdAt)} · last sign-in{" "}
            {day(user.lastLoginAt)}
          </p>
        </div>
        <select
          aria-label={`Role of ${user.username}`}
          value={user.role}
          disabled={update.isPending}
          onChange={(event) =>
            update.mutate({ role: event.target.value as UserRole })
          }
          className="h-7 rounded-lg border border-transparent bg-fill pl-2.5 text-xs text-foreground outline-none hover:bg-fill-strong focus:border-accent focus:ring-2 focus:ring-accent/20"
        >
          <option value="user">User</option>
          <option value="admin">Admin</option>
        </select>
        {!user.disabled && (
          <Button
            size="sm"
            disabled={link.isPending}
            onClick={() => link.mutate()}
            title="A new link to set the password; older links stop working"
          >
            <Link2 className="size-4" /> New link
          </Button>
        )}
        {user.disabled && (
          <Button
            size="sm"
            onClick={() => setProjectsOpen((value) => !value)}
            aria-expanded={projectsOpen}
          >
            <FolderKanban className="size-4" /> Projects
          </Button>
        )}
        <Button
          size="sm"
          variant={user.disabled ? "secondary" : "danger"}
          disabled={update.isPending}
          onClick={async () => {
            const ok =
              user.disabled ||
              (await confirmAction({
                title: `Lock ${user.displayName}?`,
                message:
                  "They are signed out everywhere and cannot sign in until unlocked.",
                confirmLabel: "Lock",
                destructive: true,
              }));
            if (ok) update.mutate({ disabled: !user.disabled });
          }}
        >
          {user.disabled ? (
            <LockOpen className="size-4" />
          ) : (
            <Lock className="size-4" />
          )}
          {user.disabled ? "Unlock" : "Lock"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-danger">
          {errorMessage(error)}
        </p>
      )}
      {link.data && !user.disabled && (
        <CopyLink
          link={link.data.link}
          note={`Send this link to ${user.displayName}: it sets a new password, works once, and expires in 7 days. Older links no longer work.`}
        />
      )}
      {user.disabled && projectsOpen && (
        <LockedProjects user={user} others={others} />
      )}
    </li>
  );
}

/** The projects of a locked account: the ones it owns can go to someone else. */
function LockedProjects({
  user,
  others,
}: {
  user: UserView;
  others: UserView[];
}) {
  const key = ["users", user.id, "projects"];
  const projects = useQuery({
    queryKey: key,
    queryFn: () => apiJson<UserProjectView[]>(`/api/users/${user.id}/projects`),
  });
  if (projects.isPending) {
    return <p className="text-xs text-muted">Loading projects…</p>;
  }
  if (projects.error) {
    return (
      <p className="text-xs text-danger">{errorMessage(projects.error)}</p>
    );
  }
  if (projects.data.length === 0) {
    return <p className="text-xs text-muted">Not in any project.</p>;
  }
  return (
    <ul className="flex flex-col gap-1 rounded-xl bg-fill/60 p-2">
      {projects.data.map((project) => (
        <LockedProject
          key={project.id}
          user={user}
          project={project}
          others={others}
          queryKey={key}
        />
      ))}
    </ul>
  );
}

function LockedProject({
  user,
  project,
  others,
  queryKey,
}: {
  user: UserView;
  project: UserProjectView;
  others: UserView[];
  queryKey: string[];
}) {
  const client = useQueryClient();
  const [target, setTarget] = useState("");
  const handOver = useMutation({
    mutationFn: (userId: string) =>
      apiJson<MemberView[]>(
        `/api/users/${user.id}/projects/${project.id}/owner`,
        { method: "POST", json: { userId } },
      ),
    onSuccess: () => void client.invalidateQueries({ queryKey }),
  });
  return (
    <li className="flex flex-wrap items-center gap-2 text-sm">
      <span className="min-w-0 flex-1 truncate">
        {project.name}{" "}
        <span className="text-xs text-muted">({project.role})</span>
      </span>
      {project.role === "owner" && (
        <>
          <select
            aria-label={`New owner of ${project.name}`}
            value={target}
            onChange={(event) => setTarget(event.target.value)}
            className="h-7 rounded-lg border border-transparent bg-fill pl-2.5 text-xs text-foreground outline-none hover:bg-fill-strong focus:border-accent focus:ring-2 focus:ring-accent/20"
          >
            <option value="">Hand over to…</option>
            {others.map((other) => (
              <option key={other.id} value={other.id}>
                {other.displayName} ({other.username})
              </option>
            ))}
          </select>
          <Button
            disabled={!target || handOver.isPending}
            onClick={() => handOver.mutate(target)}
          >
            Hand over
          </Button>
        </>
      )}
      {handOver.error && (
        <p className="w-full text-xs text-danger">
          {errorMessage(handOver.error)}
        </p>
      )}
    </li>
  );
}
