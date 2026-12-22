"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  ChevronDown,
  Download,
  Ellipsis,
  FileArchive,
  FileText,
  FileType2,
  LoaderCircle,
  Pencil,
  Plus,
  Trash2,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type SubmitEvent, useRef, useState } from "react";
import { askText, confirmAction } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { INPUT } from "@/components/ui/field";
import { Group, RowIcon } from "@/components/ui/group";
import {
  Menu,
  MenuIconTrigger,
  MenuItem,
  MenuLabel,
  MenuSeparator,
} from "@/components/ui/menu";
import { apiFetch, apiJson, errorMessage } from "@/lib/api/client";
import type { DeletedProject } from "@/lib/api/types/DeletedProject";
import type { ImportResponse } from "@/lib/api/types/ImportResponse";
import type { JobView } from "@/lib/api/types/JobView";
import type { Project } from "@/lib/api/types/Project";
import { PROJECTS_KEY } from "@/lib/projects";
import { formatRelative } from "@/lib/time";
import { ConvertFilesDialog } from "./convert-files-dialog";
import { DeletedProjects, useRestoreProject } from "./deleted-projects";
import { ImportPdfDialog } from "./import-pdf-dialog";
import { JobList, showJob } from "./job-list";
import { ProjectMembersDialog, useServerMode } from "./members-dialog";

export function ProjectList({
  initial,
  initialDeleted,
  initialJobs,
}: {
  initial: Project[];
  initialDeleted: DeletedProject[];
  initialJobs: JobView[];
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const projects = useQuery({
    queryKey: PROJECTS_KEY,
    queryFn: () => apiJson<Project[]>("/api/projects"),
    initialData: initial,
  });
  const deleted = useQuery({
    queryKey: [...PROJECTS_KEY, "deleted"],
    queryFn: () => apiJson<DeletedProject[]>("/api/projects/deleted"),
    initialData: initialDeleted,
  });
  const [name, setName] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [importingPdf, setImportingPdf] = useState(false);
  const [converting, setConverting] = useState(false);
  const [membersOf, setMembersOf] = useState<Project | null>(null);
  const server = useServerMode();
  const zipInput = useRef<HTMLInputElement>(null);
  const wordInput = useRef<HTMLInputElement>(null);

  const create = useMutation({
    mutationFn: (projectName: string) =>
      apiJson<Project>("/api/projects", {
        method: "POST",
        json: { name: projectName, template: "article" },
      }),
    onSuccess: (project) => router.push(`/project/${project.id}`),
  });

  const importFile = useMutation({
    mutationFn: async ({
      file,
      format,
    }: {
      file: File;
      format: "zip" | "word";
    }) => {
      const form = new FormData();
      form.append("file", file);
      if (format === "word") {
        const project = await apiJson<Project>("/api/imports/word", {
          method: "POST",
          body: form,
        });
        return { project, skipped: [] };
      }
      return apiJson<ImportResponse>("/api/projects/import", {
        method: "POST",
        body: form,
      });
    },
    onSuccess: (result) => {
      if (result.skipped.length > 0) {
        setNotice(
          `Skipped ${result.skipped.length} archive entr${result.skipped.length === 1 ? "y" : "ies"}: ${result.skipped
            .slice(0, 5)
            .map((entry) => `${entry.name} (${entry.reason})`)
            .join(", ")}`,
        );
      }
      router.push(`/project/${result.project.id}`);
    },
  });

  const rename = useMutation({
    mutationFn: ({ id, newName }: { id: string; newName: string }) =>
      apiJson<Project>(`/api/projects/${id}`, {
        method: "PATCH",
        json: { name: newName },
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: PROJECTS_KEY }),
  });

  const restore = useRestoreProject();
  const remove = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/projects/${id}`, { method: "DELETE" }),
    onMutate: () => restore.reset(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: PROJECTS_KEY }),
  });
  /** The project just deleted, while it can be restored. */
  const undoable =
    remove.isSuccess && deleted.data.find(({ id }) => id === remove.variables);

  const onCreate = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (trimmed) create.mutate(trimmed);
  };

  const error =
    create.error ??
    importFile.error ??
    rename.error ??
    remove.error ??
    restore.error;
  const busy = create.isPending || importFile.isPending;
  const importing = importFile.isPending ? importFile.variables.format : null;

  return (
    <section className="flex flex-col gap-6">
      <form
        onSubmit={onCreate}
        className="flex flex-wrap items-center gap-2 rounded-2xl bg-card p-2 shadow-card"
      >
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="New project name"
          aria-label="New project name"
          maxLength={200}
          className={`${INPUT} flex-1 basis-full bg-transparent hover:bg-fill/60 sm:basis-56`}
        />
        <Button
          type="submit"
          variant="primary"
          disabled={busy || !name.trim()}
          className="flex-1 sm:flex-none"
        >
          {create.isPending ? (
            <LoaderCircle className="size-4 animate-spin" />
          ) : (
            <Plus className="size-4" />
          )}
          Create
        </Button>
        <Menu
          label="Import"
          width="w-72"
          trigger={(props) => (
            <Button {...props} disabled={busy} className="flex-1 sm:flex-none">
              {importing ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : null}
              {importing === "word"
                ? "Importing Word…"
                : importing === "zip"
                  ? "Importing…"
                  : "Import"}
              <ChevronDown className="size-3.5 opacity-60" />
            </Button>
          )}
        >
          <MenuLabel>Start a project from a file</MenuLabel>
          <MenuItem
            icon={<FileArchive />}
            description="Exported from Prism, Overleaf or arXiv"
            onSelect={() => zipInput.current?.click()}
          >
            ZIP archive
          </MenuItem>
          <MenuItem
            icon={<FileText />}
            description="Rebuilt as LaTeX by the Agent model"
            onSelect={() => setImportingPdf(true)}
          >
            PDF document
          </MenuItem>
          <MenuItem
            icon={<FileType2 />}
            description="Convert a .doc or .docx file to editable LaTeX"
            onSelect={() => wordInput.current?.click()}
          >
            Word document
          </MenuItem>
          <MenuSeparator />
          <MenuLabel>Without starting a project</MenuLabel>
          <MenuItem
            icon={<ArrowLeftRight />}
            description="Between Word, PDF, text and images"
            onSelect={() => setConverting(true)}
          >
            Convert files…
          </MenuItem>
        </Menu>
        <input
          ref={zipInput}
          type="file"
          accept=".zip,application/zip"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) importFile.mutate({ file, format: "zip" });
          }}
        />
        <input
          ref={wordInput}
          type="file"
          accept=".doc,.docx"
          aria-label="Word file"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) importFile.mutate({ file, format: "word" });
          }}
        />
      </form>

      {error && (
        <p role="alert" className="px-1 text-sm text-danger">
          {errorMessage(error)}
        </p>
      )}
      {notice && <p className="px-1 text-sm text-warning">{notice}</p>}
      {undoable && (
        <output className="flex items-center gap-3 rounded-2xl bg-card py-2 pr-2 pl-4 text-sm shadow-card">
          <span className="min-w-0 flex-1 truncate">
            “{undoable.name}” was deleted.
          </span>
          <Button
            size="sm"
            variant="tinted"
            disabled={restore.isPending}
            onClick={() => restore.mutate(undoable.id)}
          >
            Undo
          </Button>
        </output>
      )}

      <JobList
        initial={initialJobs}
        onProjectsChanged={() =>
          void queryClient.invalidateQueries({ queryKey: PROJECTS_KEY })
        }
      />
      <ImportPdfDialog
        open={importingPdf}
        onClose={() => setImportingPdf(false)}
        onStarted={(job) => showJob(queryClient, job)}
      />
      {converting && (
        <ConvertFilesDialog onClose={() => setConverting(false)} />
      )}
      {membersOf && (
        <ProjectMembersDialog
          projectId={membersOf.id}
          projectName={membersOf.name}
          open
          onClose={() => setMembersOf(null)}
        />
      )}

      <div className="flex flex-col gap-2">
        <h2 className="px-1 text-[13px] font-medium text-muted">Projects</h2>
        {projects.data.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-border p-10 text-center text-sm text-muted">
            No projects yet. Create one or import a ZIP, PDF, or Word document.
          </p>
        ) : (
          <Group as="ul">
            {projects.data.map((project) => (
              <li
                key={project.id}
                className="group flex items-center gap-3 py-2.5 pr-2.5 pl-4 transition-colors first:rounded-t-2xl last:rounded-b-2xl hover:bg-fill/50"
              >
                <RowIcon className="bg-accent/12 text-accent!">
                  <FileText />
                </RowIcon>
                <Link
                  href={`/project/${project.id}`}
                  className="min-w-0 flex-1 rounded-md focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <span className="block truncate text-[15px] font-medium">
                    {project.name}
                  </span>
                  <span className="block truncate text-[13px] text-muted">
                    {project.mainFile} · edited{" "}
                    {formatRelative(project.updatedAt)}
                  </span>
                </Link>
                <Menu
                  label={`Actions for ${project.name}`}
                  trigger={(props) => (
                    <MenuIconTrigger
                      {...props}
                      label={`More actions for ${project.name}`}
                      className="opacity-70 group-hover:opacity-100 aria-expanded:opacity-100"
                    >
                      <Ellipsis className="size-4" />
                    </MenuIconTrigger>
                  )}
                >
                  <MenuItem
                    icon={<Pencil />}
                    onSelect={async () => {
                      const newName = await askText({
                        title: "Rename project",
                        label: "Project name",
                        initial: project.name,
                        confirmLabel: "Rename",
                      });
                      if (newName && newName !== project.name) {
                        rename.mutate({ id: project.id, newName });
                      }
                    }}
                  >
                    Rename…
                  </MenuItem>
                  {server && (
                    <MenuItem
                      icon={<Users />}
                      onSelect={() => setMembersOf(project)}
                    >
                      Members…
                    </MenuItem>
                  )}
                  <MenuSeparator />
                  <MenuLabel>Download</MenuLabel>
                  <MenuItem
                    icon={<Download />}
                    href={`/api/projects/${project.id}/export?format=zip`}
                  >
                    ZIP
                  </MenuItem>
                  <MenuItem
                    icon={<Download />}
                    href={`/api/projects/${project.id}/export?format=7z`}
                  >
                    7z
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem
                    icon={<Trash2 />}
                    destructive
                    onSelect={async () => {
                      const ok = await confirmAction({
                        title: `Delete “${project.name}”?`,
                        message: `${server ? "Its members can no longer open it. " : ""}You can restore it from Recently deleted for 30 days.`,
                        confirmLabel: "Delete",
                        destructive: true,
                      });
                      if (ok) remove.mutate(project.id);
                    }}
                  >
                    Delete…
                  </MenuItem>
                </Menu>
              </li>
            ))}
          </Group>
        )}
      </div>
      <DeletedProjects projects={deleted.data} />
    </section>
  );
}
