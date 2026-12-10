"use client";

import { useQuery } from "@tanstack/react-query";
import {
  ChevronDown,
  CircleUserRound,
  KeyRound,
  LogOut,
  MonitorSmartphone,
  Server,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu";
import { apiFetch } from "@/lib/api/client";
import { fetchSession, SESSION_KEY } from "@/lib/auth";
import { useHydrated } from "@/lib/use-hydrated";
import { ChangePasswordDialog } from "./change-password-dialog";
import { SessionsDialog } from "./sessions-dialog";

type Open = "password" | "sessions" | null;

/**
 * Server mode: who is signed in, with their password, their sessions and signing out.
 * Single-user mode shows nothing.
 */
export function UserMenu({ compact = false }: { compact?: boolean }) {
  const session = useQuery({ queryKey: SESSION_KEY, queryFn: fetchSession });
  const router = useRouter();
  const [dialog, setDialog] = useState<Open>(null);

  const hydrated = useHydrated();
  const user = session.data?.mode === "server" ? session.data.user : null;
  if (!hydrated || !user) return null;

  const signOut = async () => {
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
    } finally {
      window.location.assign("/login");
    }
  };

  return (
    <div>
      <Menu
        label="Account"
        width="w-64"
        trigger={(props) => (
          <button
            {...props}
            type="button"
            title={`Signed in as ${user.username}`}
            className="inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-sm transition-colors hover:bg-fill aria-expanded:bg-fill"
          >
            <CircleUserRound className="size-[18px] text-muted" />
            {!compact && (
              <span className="max-w-40 truncate">{user.displayName}</span>
            )}
            <ChevronDown className="size-3 text-muted" />
          </button>
        )}
      >
        <div className="px-2.5 pt-1.5 pb-2">
          <p className="truncate font-semibold">{user.displayName}</p>
          <p className="truncate text-xs text-muted">
            {user.username}
            {user.role === "admin" ? " · admin" : ""}
          </p>
        </div>
        <MenuSeparator />
        {user.role === "admin" && (
          <MenuItem icon={<Server />} onSelect={() => router.push("/admin")}>
            Manage the server
          </MenuItem>
        )}
        <MenuItem icon={<KeyRound />} onSelect={() => setDialog("password")}>
          Change password
        </MenuItem>
        <MenuItem
          icon={<MonitorSmartphone />}
          onSelect={() => setDialog("sessions")}
        >
          Signed-in devices
        </MenuItem>
        <MenuSeparator />
        <MenuItem icon={<LogOut />} onSelect={() => void signOut()}>
          Sign out
        </MenuItem>
      </Menu>
      <ChangePasswordDialog
        open={dialog === "password"}
        onClose={() => setDialog(null)}
      />
      <SessionsDialog
        open={dialog === "sessions"}
        onClose={() => setDialog(null)}
      />
    </div>
  );
}
