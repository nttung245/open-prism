import { Settings } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { UserMenu } from "@/components/account/user-menu";
import { ProjectList } from "@/components/projects/project-list";
import { apiGet } from "@/lib/api/server";
import type { DeletedProject } from "@/lib/api/types/DeletedProject";
import type { JobView } from "@/lib/api/types/JobView";
import type { Project } from "@/lib/api/types/Project";
import { ApiStatus } from "./api-status";

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 px-4 pt-10 pb-8 sm:px-6 sm:pt-14">
      <header className="flex items-start justify-between gap-4 px-1">
        <div>
          <h1 className="text-[32px] leading-tight font-bold tracking-tight">
            Open Prism
          </h1>
          <p className="mt-1 text-[15px] text-muted">
            LaTeX editor with AI assistance that works with any LLM provider.
          </p>
        </div>
        <div className="flex items-center gap-1 pt-1">
          <Link
            href="/settings"
            aria-label="Settings"
            title="Settings"
            className="inline-flex size-9 items-center justify-center rounded-full text-muted transition-colors hover:bg-fill hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent"
          >
            <Settings className="size-[18px]" />
          </Link>
          <UserMenu />
        </div>
      </header>
      <Suspense
        fallback={<p className="px-1 text-sm text-muted">Loading projects…</p>}
      >
        <Projects />
      </Suspense>
      <footer className="mt-auto px-1">
        <Suspense fallback={null}>
          <ApiStatus />
        </Suspense>
      </footer>
    </main>
  );
}

async function Projects() {
  const [projects, deleted, jobs] = await Promise.all([
    apiGet<Project[]>("/api/projects"),
    apiGet<DeletedProject[]>("/api/projects/deleted"),
    apiGet<JobView[]>("/api/jobs"),
  ]);
  return (
    <ProjectList
      initial={projects}
      initialDeleted={deleted}
      initialJobs={jobs}
    />
  );
}
