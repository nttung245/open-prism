"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, LoaderCircle, Trash2 } from "lucide-react";
import { useState } from "react";
import { confirmAction } from "@/components/ui/alert";
import { Button, IconButton } from "@/components/ui/button";
import { Group, Row } from "@/components/ui/group";
import { Modal } from "@/components/ui/modal";
import { apiFetch, apiJson, errorMessage } from "@/lib/api/client";
import type { DeletedProject } from "@/lib/api/types/DeletedProject";
import type { Project } from "@/lib/api/types/Project";
import { daysLeft, PROJECTS_KEY } from "@/lib/projects";
import { formatRelative } from "@/lib/time";
import { forgetWorkspace } from "@/lib/workspace/memory";

/** Brings a deleted project back into the list. */
export function useRestoreProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiJson<Project>(`/api/projects/deleted/${id}/restore`, {
        method: "POST",
      }),
    // Also after a failure: the project may be gone, or restored in another window.
    onSettled: () => queryClient.invalidateQueries({ queryKey: PROJECTS_KEY }),
  });
}

/** The way to the deleted projects; nothing while there are none. */
export function DeletedProjects({ projects }: { projects: DeletedProject[] }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const restore = useRestoreProject();
  const purge = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/projects/deleted/${id}`, { method: "DELETE" }),
    onSuccess: (_, id) => forgetWorkspace(id),
    onSettled: () => queryClient.invalidateQueries({ queryKey: PROJECTS_KEY }),
  });
  const busy = restore.isPending || purge.isPending;
  const error = restore.error ?? purge.error;

  const show = () => {
    restore.reset();
    purge.reset();
    setOpen(true);
  };

  if (projects.length === 0 && !open) return null;
  return (
    <>
      <Group>
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={show}
          className="flex min-h-12 items-center gap-3 rounded-2xl px-4 text-left text-[15px] transition-colors hover:bg-fill/50 focus-visible:outline-2 focus-visible:outline-accent"
        >
          <Trash2 aria-hidden="true" className="mx-1.5 size-4 text-muted" />
          <span className="flex-1">Recently deleted</span>
          <span className="text-muted tabular-nums">{projects.length}</span>
          <ChevronRight aria-hidden="true" className="size-4 text-muted" />
        </button>
      </Group>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Recently deleted"
        description="Projects stay here for 30 days, then they are deleted for good."
      >
        {error && (
          <p role="alert" className="text-sm text-danger">
            {errorMessage(error)}
          </p>
        )}
        {projects.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted">
            No deleted projects.
          </p>
        ) : (
          <Group
            as="ul"
            aria-label="Deleted projects"
            className="max-h-[50dvh] overflow-y-auto bg-fill/40 shadow-none"
          >
            {projects.map((project) => (
              <Row
                as="li"
                key={project.id}
                title={<span className="line-clamp-2">{project.name}</span>}
                detail={`${daysLeft(project.expiresAt)} · deleted ${formatRelative(project.deletedAt)}`}
              >
                <Button
                  size="sm"
                  variant="tinted"
                  aria-label={`Restore ${project.name}`}
                  disabled={busy}
                  onClick={() => restore.mutate(project.id)}
                >
                  {restore.isPending && restore.variables === project.id && (
                    <LoaderCircle className="size-3.5 animate-spin" />
                  )}
                  Restore
                </Button>
                <IconButton
                  label={`Delete ${project.name} for good`}
                  className="hover:text-danger"
                  disabled={busy}
                  onClick={async () => {
                    const ok = await confirmAction({
                      title: `Delete “${project.name}” for good?`,
                      message:
                        "Its files, history and conversations are deleted. This cannot be undone.",
                      confirmLabel: "Delete",
                      destructive: true,
                    });
                    if (ok) purge.mutate(project.id);
                  }}
                >
                  <Trash2 className="size-4" />
                </IconButton>
              </Row>
            ))}
          </Group>
        )}
      </Modal>
    </>
  );
}
