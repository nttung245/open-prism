"use client";

import { useQuery } from "@tanstack/react-query";
import { AiSettings } from "@/components/settings/settings-view";
import { Page } from "@/components/ui/page";
import { errorMessage } from "@/lib/api/client";
import { fetchSession, SESSION_KEY } from "@/lib/auth";
import { UsersSection } from "./users-section";

/** Server mode, admins only: accounts, shared AI providers and the default models. */
export function AdminView() {
  const session = useQuery({ queryKey: SESSION_KEY, queryFn: fetchSession });
  const user = session.data?.user ?? null;

  let body: React.ReactNode;
  if (session.isPending) {
    body = <p className="px-1 text-sm text-muted">Loading…</p>;
  } else if (session.error) {
    body = (
      <p className="px-1 text-sm text-danger">{errorMessage(session.error)}</p>
    );
  } else if (session.data?.mode !== "server") {
    body = (
      <p className="px-1 text-sm text-muted">
        Accounts exist in server mode only. This Open Prism runs for one person
        on this computer.
      </p>
    );
  } else if (user?.role !== "admin") {
    body = (
      <p role="alert" className="px-1 text-sm text-danger">
        Only an admin can manage the server.
      </p>
    );
  } else {
    body = (
      <>
        <UsersSection me={user.id} />
        <AiSettings scope="shared" isAdmin />
      </>
    );
  }

  return <Page title="Manage the server">{body}</Page>;
}
