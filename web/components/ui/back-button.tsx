"use client";

import { ChevronLeft } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { IconButton } from "./button";

const MOVED_KEY = "openprism:moved-in-app";

/**
 * Remembers, for this tab, that the user went from one page of the app to another. Until then
 * the browser's history may lead out of the app, so Back opens the project list instead.
 */
export function NavigationTracker() {
  const pathname = usePathname();
  const first = useRef(pathname);
  useEffect(() => {
    if (pathname === first.current) return;
    try {
      window.sessionStorage.setItem(MOVED_KEY, "1");
    } catch {
      // Without storage, Back opens the project list.
    }
  }, [pathname]);
  return null;
}

function movedInApp(): boolean {
  try {
    return window.sessionStorage.getItem(MOVED_KEY) === "1";
  } catch {
    return false;
  }
}

/** Goes back to the previous page of the app, or to the project list when there is none. */
export function BackButton({ className }: { className?: string }) {
  const router = useRouter();
  return (
    <IconButton
      label="Back"
      className={`text-accent hover:text-accent ${className ?? ""}`}
      onClick={() => (movedInApp() ? router.back() : router.push("/"))}
    >
      <ChevronLeft className="size-5" strokeWidth={2.25} />
    </IconButton>
  );
}
