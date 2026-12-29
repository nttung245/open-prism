"use client";

import type { EditorView } from "@codemirror/view";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bot,
  ChevronDown,
  CircleCheck,
  CircleX,
  Download,
  Ellipsis,
  History,
  LoaderCircle,
  Pencil,
  Play,
  Search,
  Settings,
  Type,
  Users,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Group, Panel, Separator, usePanelRef } from "react-resizable-panels";
import { UserMenu } from "@/components/account/user-menu";
import {
  type AssistantHandle,
  AssistantPanel,
} from "@/components/assistant/assistant-panel";
import {
  ImageToLatex,
  useImageToLatex,
} from "@/components/assistant/image-to-latex";
import {
  InlineActions,
  type InlineActionsHandle,
} from "@/components/assistant/inline-actions";
import { SuggestionsToggle } from "@/components/editor/suggestions-toggle";
import { HistoryPanel } from "@/components/history/history-panel";
import {
  ProjectMembersDialog,
  useServerMode,
} from "@/components/projects/members-dialog";
import { askText, confirmAction } from "@/components/ui/alert";
import { BackButton } from "@/components/ui/back-button";
import { Button, IconButton } from "@/components/ui/button";
import {
  Menu,
  MenuCheckbox,
  MenuIconTrigger,
  MenuItem,
  MenuLabel,
  MenuRadio,
  MenuSeparator,
} from "@/components/ui/menu";
import { NumberField } from "@/components/ui/number-field";
import { Segmented } from "@/components/ui/segmented";
import { addImages, type DraftImage, MAX_IMAGES } from "@/lib/ai/images";
import { prepareImage } from "@/lib/ai/prepare-image";
import {
  ApiError,
  apiFetch,
  apiJson,
  errorMessage,
  fileUrl,
} from "@/lib/api/client";
import { streamSuggestion } from "@/lib/api/completion";
import { openEventStream } from "@/lib/api/event-stream";
import type { CompileResult } from "@/lib/api/types/CompileResult";
import type { CompileStarted } from "@/lib/api/types/CompileStarted";
import type { Diagnostic } from "@/lib/api/types/Diagnostic";
import type { FileOperation } from "@/lib/api/types/FileOperation";
import type { ForwardSearchResponse } from "@/lib/api/types/ForwardSearchResponse";
import type { InverseSearchResponse } from "@/lib/api/types/InverseSearchResponse";
import type { Project } from "@/lib/api/types/Project";
import type { ProjectEngine } from "@/lib/api/types/ProjectEngine";
import type { ProjectEvent } from "@/lib/api/types/ProjectEvent";
import type { ProjectSymbols } from "@/lib/api/types/ProjectSymbols";
import type { TreeResponse } from "@/lib/api/types/TreeResponse";
import type { UpdateProjectRequest } from "@/lib/api/types/UpdateProjectRequest";
import { isLatexFile, SuggestionCache } from "@/lib/editor/ghost-text";
import { textAroundPos } from "@/lib/editor/image-input";
import {
  basename,
  buildTree,
  isWithin,
  joinPath,
  validateName,
} from "@/lib/files/paths";
import { fetchMembers, membersKey } from "@/lib/members";
import { centre, type Rect } from "@/lib/pdf/capture";
import { DocumentStore, httpTransport } from "@/lib/workspace/documents";
import {
  loadWorkspace,
  type PdfPlace,
  type Place,
  tabsToRestore,
  WorkspaceMemory,
} from "@/lib/workspace/memory";
import { CursorPosition } from "@/lib/workspace/outline";
import {
  EMPTY_QUERY,
  searchableSelection,
} from "@/lib/workspace/project-search";
import {
  CodeEditor,
  type CodeEditorHandle,
  createEditorState,
  type EditorActions,
} from "./code-editor";
import { FileTree, type TreeActions } from "./file-tree";
import { Outline } from "./outline";
import { type Highlight, PdfViewer } from "./pdf-viewer";
import {
  countBySeverity,
  isProjectFile,
  ProblemsPanel,
} from "./problems-panel";
import { ProjectSearch } from "./project-search";

const ENGINES: Array<{ value: ProjectEngine; label: string }> = [
  { value: "auto", label: "Auto" },
  { value: "pdflatex", label: "pdfLaTeX" },
  { value: "xelatex", label: "XeLaTeX" },
  { value: "lualatex", label: "LuaLaTeX" },
  { value: "tectonic", label: "Tectonic" },
];

const AUTO_COMPILE_KEY = "openprism:auto-compile";
const AUTO_COMPILE_DELAY_MS = 1500;
const FONT_SIZE_KEY = "openprism:editor-font-size";
const DEFAULT_FONT_SIZE = 14;
const MIN_FONT_SIZE = 8;
const MAX_FONT_SIZE = 72;

/**
 * Ctrl+F (with Shift: in the whole project), or Cmd+F on Apple systems, where Ctrl+F moves the
 * cursor in text fields.
 */
function findShortcut(event: KeyboardEvent): "file" | "project" | null {
  const apple = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
  const mod = apple
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
  if (!mod || event.altKey || event.key.toLowerCase() !== "f") return null;
  return event.shiftKey ? "project" : "file";
}

function readAutoCompile(): boolean {
  try {
    return window.localStorage.getItem(AUTO_COMPILE_KEY) !== "off";
  } catch {
    return true;
  }
}

function readFontSize(): number {
  try {
    const size = Number(window.localStorage.getItem(FONT_SIZE_KEY));
    if (size >= MIN_FONT_SIZE && size <= MAX_FONT_SIZE) return size;
  } catch {
    // A blocked storage preference falls back to the default.
  }
  return DEFAULT_FONT_SIZE;
}

export default function Workspace({
  initialProject,
}: {
  initialProject: Project;
}) {
  const id = initialProject.id;
  const queryClient = useQueryClient();
  const project = useQuery({
    queryKey: ["project", id],
    queryFn: () => apiJson<Project>(`/api/projects/${id}`),
    initialData: initialProject,
  }).data;
  const tree = useQuery({
    queryKey: ["tree", id],
    queryFn: () => apiJson<TreeResponse>(`/api/projects/${id}/tree`),
  });
  const nodes = useMemo(() => buildTree(tree.data?.entries ?? []), [tree.data]);
  // For the outline and completion.
  const symbols = useQuery({
    queryKey: ["symbols", id],
    queryFn: () => apiJson<ProjectSymbols>(`/api/projects/${id}/symbols`),
  });
  const [cursor] = useState(() => new CursorPosition());
  const [filesPanel, setFilesPanel] = useState<FilesPanel>("files");
  useEffect(() => setFilesPanel(readFilesPanel()), []);
  // The search takes the place of the files or the outline while it is open.
  const [searching, setSearching] = useState(false);
  const [searchRequest, setSearchRequest] = useState(0);
  const lastSearch = useRef(EMPTY_QUERY);
  const filesColumn = usePanelRef();

  const [notice, setNotice] = useState<string | null>(null);
  const [renamingProject, setRenamingProject] = useState(false);
  // Server mode: someone removed this person from the project while it was open.
  const [lostAccess, setLostAccess] = useState(false);
  // The right-hand panel shows the assistant or the history, never both.
  const [sidebar, setSidebar] = useState<Sidebar>(null);
  const assistantOpen = sidebar === "assistant";
  const assistant = useRef<AssistantHandle>(null);
  const pendingAssistantMessage = useRef<string | null>(null);
  useEffect(() => {
    setSidebar(loadSidebar());
  }, []);
  const showSidebar = (next: Sidebar) => {
    setSidebar(next);
    try {
      window.localStorage.setItem(SIDEBAR_KEY, next ?? "none");
    } catch {
      // Storage may be unavailable; the choice then lasts for this page only.
    }
  };
  const toggleAssistant = (open: boolean) =>
    showSidebar(open ? "assistant" : null);
  // Send a message queued while the panel was still opening.
  useEffect(() => {
    if (assistantOpen && pendingAssistantMessage.current && assistant.current) {
      assistant.current.send(pendingAssistantMessage.current, { fix: true });
      pendingAssistantMessage.current = null;
    }
  });
  const fixWithAi = () => {
    if (assistant.current && assistantOpen) {
      assistant.current.send("Fix the compile errors.", { fix: true });
    } else {
      pendingAssistantMessage.current = "Fix the compile errors.";
      toggleAssistant(true);
    }
  };
  const editorContext = () => {
    const path = store.getSnapshot().active;
    const cursor = editor.current?.cursor();
    const selection = editor.current?.selection();
    return {
      activeFile: path ?? undefined,
      cursorLine: cursor?.line,
      selection: selection?.text ? selection.text : undefined,
    };
  };
  const router = useRouter();
  const server = useServerMode();
  const [membersOpen, setMembersOpen] = useState(false);
  const [autoCompile, setAutoCompile] = useState(true);
  useEffect(() => setAutoCompile(readAutoCompile()), []);
  const [fontSize, setFontSize] = useState(DEFAULT_FONT_SIZE);
  useEffect(() => setFontSize(readFontSize()), []);
  const changeFontSize = (size: number) => {
    setFontSize(size);
    try {
      window.localStorage.setItem(FONT_SIZE_KEY, String(size));
    } catch {
      // The current editor still uses the chosen size.
    }
  };

  // --- documents ---------------------------------------------------------------------
  const actions = useRef<EditorActions>({
    save: () => {},
    compile: () => {},
    syncToPdf: () => {},
    suggest: {
      fetch: async () => "",
      context: () => ({
        enabled: false,
        paused: false,
        path: null,
        conflict: false,
      }),
      cache: new SuggestionCache(),
    },
    completion: () => ({ path: null, files: [], symbols: null }),
    imageInput: () => false,
  });
  const onSaved = useRef<(path: string) => void>(() => {});
  const [store] = useState(
    () =>
      new DocumentStore({
        transport: httpTransport(id),
        createState: (text) => createEditorState(text, actions),
        onSaved: (path) => onSaved.current(path),
      }),
  );
  useEffect(() => () => store.dispose(), [store]);
  const snapshot = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  const activeDoc = snapshot.docs.find((doc) => doc.path === snapshot.active);
  const dirtyPaths = useMemo(
    () => new Set(snapshot.docs.filter((d) => d.dirty).map((d) => d.path)),
    [snapshot.docs],
  );
  const editor = useRef<CodeEditorHandle>(null);
  const pendingGoto = useRef<{
    path: string;
    line: number;
    column: number | null;
    length: number;
  } | null>(null);

  const openAt = useCallback(
    async (
      path: string,
      line?: number | null,
      column?: number | null,
      length = 0,
    ) => {
      if (line)
        pendingGoto.current = { path, line, column: column ?? null, length };
      await store.open(path);
    },
    [store],
  );

  // Jump to a requested line once its document is on screen.
  useEffect(() => {
    const goto = pendingGoto.current;
    if (!goto || snapshot.active !== goto.path || !editor.current) return;
    if (activeDoc?.loading) return;
    editor.current.goTo(goto.line, goto.column, goto.length);
    pendingGoto.current = null;
  });

  // --- image to LaTeX ------------------------------------------------------------------
  const inlineActions = useRef<InlineActionsHandle>(null);
  const pendingInsert = useRef<{
    path: string;
    markId: string;
    latex: string;
  } | null>(null);
  const imageLatex = useImageToLatex({
    projectId: id,
    onInsert: (target, latex) => {
      if (store.getSnapshot().active === target.path && editor.current) {
        editor.current.insertAtMark(target.markId, latex);
        return;
      }
      // Back to the file first; the LaTeX goes in once it is on screen.
      pendingInsert.current = {
        path: target.path,
        markId: target.markId,
        latex,
      };
      void store.open(target.path).then(() => {
        if (!store.getState(target.path)) {
          pendingInsert.current = null;
          setNotice(`${target.path} cannot be opened; copy the LaTeX instead.`);
        }
      });
    },
    onDiscard: (target) => {
      if (store.getSnapshot().active === target.path)
        editor.current?.clearMark(target.markId);
    },
  });
  useEffect(() => {
    const pending = pendingInsert.current;
    if (!pending || snapshot.active !== pending.path || !editor.current) return;
    if (activeDoc?.loading) return;
    editor.current.insertAtMark(pending.markId, pending.latex);
    pendingInsert.current = null;
  });
  /** Starts turning an image into LaTeX at `pos` (the cursor by default) of the open file. */
  const imageToLatex = (file: File, pos?: number): boolean => {
    const path = store.getSnapshot().active;
    const state = path ? store.getState(path) : null;
    if (!path || !state || !isLatexFile(path) || !editor.current) return false;
    const at = pos ?? state.selection.main.head;
    const markId = editor.current.mark(at);
    if (!markId) return false;
    inlineActions.current?.close();
    void imageLatex.start(file, { path, markId, ...textAroundPos(state, at) });
    return true;
  };

  // --- coming back to the project ------------------------------------------------------
  const [saved] = useState(() => loadWorkspace(id));
  const [tops] = useState(() => new Map<string, Place>());
  const pdfPlace = useRef<PdfPlace | null>(saved?.pdf ?? null);
  const opened = useRef(false);
  const [memory] = useState(
    () =>
      new WorkspaceMemory(id, () =>
        opened.current
          ? {
              tabs: store
                .tabs()
                .map((tab) => ({ ...tab, top: tops.get(tab.path) ?? null })),
              active: store.getSnapshot().active,
              pdf: pdfPlace.current,
            }
          : null,
      ),
  );
  // Open the files of the last time, or the main file.
  useEffect(() => {
    if (opened.current || !tree.data) return;
    opened.current = true;
    const files = new Set(
      tree.data.entries.filter((e) => e.kind === "file").map((e) => e.path),
    );
    const last = tabsToRestore(saved, files);
    if (last) {
      for (const { path, top } of last.tabs) if (top) tops.set(path, top);
      void store.restore(last.tabs, last.active);
    } else if (files.has(project.mainFile)) {
      void store.open(project.mainFile);
    }
  }, [tree.data, project.mainFile, store, saved, tops]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: tabs opened, closed or shown.
  useEffect(() => {
    // A closed file opens at its start again.
    for (const path of tops.keys()) if (!store.isOpen(path)) tops.delete(path);
    memory.touch();
  }, [snapshot, memory, store, tops]);
  useEffect(() => {
    // Phones may end a hidden page without any further event.
    const onHide = () => {
      if (document.visibilityState === "hidden") memory.flush();
    };
    window.addEventListener("pagehide", memory.flush);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", memory.flush);
      document.removeEventListener("visibilitychange", onHide);
      memory.flush();
    };
  }, [memory]);

  // --- compilation -------------------------------------------------------------------
  const [running, setRunning] = useState(false);
  const latest = useQuery({
    queryKey: ["compile-latest", id],
    queryFn: () =>
      apiJson<CompileResult | null>(`/api/projects/${id}/compile/latest`),
    refetchInterval: running ? 1500 : false,
  });
  const [result, setResult] = useState<CompileResult | null>(null);
  const [pdf, setPdf] = useState<CompileResult | null>(null);
  const pdfRun = pdf?.runId ?? null;
  const [highlight, setHighlight] = useState<Highlight | null>(null);
  const requested = useRef<string | null>(null);
  const compileSequence = useRef(0);
  const starting = useRef<number | null>(null);
  const finished = useRef<CompileResult | null>(null);
  const displayed = useRef<CompileResult | null>(null);
  const lastTarget = useRef<string | null>(null);
  const autoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showResult = useCallback((next: CompileResult) => {
    const previous = displayed.current;
    if (
      previous?.runId === next.runId ||
      (previous && previous.startedAt > next.startedAt)
    )
      return;
    displayed.current = next;
    setResult(next);
    if (next.hasPdf) {
      setPdf(next);
      setHighlight(null);
    }
  }, []);

  useEffect(() => {
    if (!latest.data || starting.current) return;
    if (latest.data.runId === requested.current) {
      requested.current = null;
      setRunning(false);
    }
    if (!requested.current) showResult(latest.data);
  }, [latest.data, showResult]);

  const compile = useCallback(
    async (target: string | null) => {
      const sequence = ++compileSequence.current;
      starting.current = sequence;
      if (autoTimer.current) clearTimeout(autoTimer.current);
      setRunning(true);
      try {
        await store.flush();
        if (starting.current !== sequence) return;
        const query = target ? `?${new URLSearchParams({ file: target })}` : "";
        const started = await apiJson<CompileStarted>(
          `/api/projects/${id}/compile${query}`,
          { method: "POST" },
        );
        if (starting.current !== sequence) return;
        lastTarget.current = target;
        requested.current = started.runId;
        // Fast runs can finish before the POST response arrives.
        if (finished.current?.runId === started.runId) {
          requested.current = null;
          showResult(finished.current);
          setRunning(false);
        }
      } catch (error) {
        if (starting.current !== sequence) return;
        setRunning(Boolean(requested.current));
        setNotice(`Cannot compile: ${errorMessage(error)}`);
      } finally {
        if (starting.current === sequence) starting.current = null;
      }
    },
    [id, store, showResult],
  );

  const compileTarget =
    snapshot.active &&
    snapshot.active !== project.mainFile &&
    /\.(tex|ltx|latex)$/i.test(snapshot.active)
      ? snapshot.active
      : null;
  const compileActive = () => void compile(compileTarget);
  onSaved.current = () => {
    if (!autoCompile || starting.current) return;
    if (autoTimer.current) clearTimeout(autoTimer.current);
    autoTimer.current = setTimeout(
      () => void compile(lastTarget.current),
      AUTO_COMPILE_DELAY_MS,
    );
  };
  useEffect(
    () => () => {
      if (autoTimer.current) clearTimeout(autoTimer.current);
    },
    [],
  );

  // --- SyncTeX -----------------------------------------------------------------------
  const syncToPdf = useCallback(async () => {
    const cursor = editor.current?.cursor();
    const path = store.getSnapshot().active;
    if (!cursor || !path || !pdfRun) return;
    try {
      const query = new URLSearchParams({
        file: path,
        line: String(cursor.line),
        column: String(cursor.column),
      });
      const found = await apiJson<ForwardSearchResponse>(
        `/api/projects/${id}/runs/${pdfRun}/synctex/forward?${query}`,
      );
      if (found.rects.length === 0) {
        setNotice("This line has no position in the PDF.");
      } else {
        setHighlight({ rects: found.rects, nonce: Date.now() });
      }
    } catch (error) {
      setNotice(`Cannot find the line in the PDF: ${errorMessage(error)}`);
    }
  }, [id, pdfRun, store]);

  /** The source position SyncTeX gives for a point of the PDF; `null` where there is none. */
  const findSource = useCallback(
    async (page: number, x: number, y: number) => {
      if (!pdfRun) return null;
      const query = new URLSearchParams({
        page: String(page),
        x: x.toFixed(2),
        y: y.toFixed(2),
      });
      try {
        return await apiJson<InverseSearchResponse>(
          `/api/projects/${id}/runs/${pdfRun}/synctex/inverse?${query}`,
        );
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
    [id, pdfRun],
  );

  // --- capture & ask --------------------------------------------------------------------
  // Images waiting in the assistant's message box; kept here because the panel is not
  // mounted while it is closed.
  const [draftImages, setDraftImages] = useState<DraftImage[]>([]);
  const draftImagesRef = useRef<DraftImage[]>([]);
  const [preparingImages, setPreparingImages] = useState(0);
  const [imageProblem, setImageProblem] = useState<string | null>(null);
  const imageWork = useRef({
    active: true,
    pending: 0,
    urls: new Set<string>(),
  });
  useEffect(() => {
    const work = imageWork.current;
    work.active = true;
    return () => {
      work.active = false;
      for (const image of draftImagesRef.current)
        URL.revokeObjectURL(image.url);
      draftImagesRef.current = [];
      for (const url of work.urls) URL.revokeObjectURL(url);
      work.urls.clear();
    };
  }, []);
  // Removing or sending images: what was said about the last ones added no longer applies.
  const changeDraftImages = useCallback(
    (change: SetStateAction<DraftImage[]>) => {
      const next =
        typeof change === "function" ? change(draftImagesRef.current) : change;
      draftImagesRef.current = next;
      setDraftImages(next);
      setImageProblem(null);
    },
    [],
  );
  const addDraftImages = useCallback((incoming: DraftImage[]) => {
    const result = addImages(draftImagesRef.current, incoming);
    draftImagesRef.current = result.images;
    setDraftImages(result.images);
    return result;
  }, []);
  const addFilesToDraft = useCallback(
    async (files: File[], pasted = false) => {
      const work = imageWork.current;
      if (!work.active || files.length === 0) return;
      if (work.pending === 0) setImageProblem(null);
      work.pending += 1;
      setPreparingImages(work.pending);
      const incoming: DraftImage[] = [];
      const problems: string[] = [];
      try {
        // Keep files in their selected order, even if some cannot be decoded.
        for (const file of files) {
          const name = pasted ? "Pasted image" : file.name || "Image";
          try {
            const prepared = await prepareImage(file, name);
            if (!work.active) return;
            const key = crypto.randomUUID();
            const url = URL.createObjectURL(prepared.blob);
            work.urls.add(url);
            incoming.push({ ...prepared, key, url });
          } catch (error) {
            if (!work.active) return;
            problems.push(`${name}: ${errorMessage(error)}`);
          }
        }
        if (!work.active) return;
        const result = addDraftImages(incoming);
        for (const image of incoming.slice(0, result.added))
          work.urls.delete(image.url);
        if (result.skipped) {
          problems.push(
            `Added ${result.added} of ${incoming.length} images (maximum ${MAX_IMAGES}).`,
          );
        }
        if (problems.length) {
          setImageProblem((current) =>
            [current, ...problems].filter(Boolean).join(" "),
          );
        }
      } finally {
        for (const image of incoming) {
          if (work.urls.delete(image.url)) URL.revokeObjectURL(image.url);
        }
        work.pending -= 1;
        if (work.active) setPreparingImages(work.pending);
      }
    },
    [addDraftImages],
  );
  const captureToChat = async (capture: {
    page: number;
    rect: Rect;
    image: Blob;
  }) => {
    if (draftImagesRef.current.length >= MAX_IMAGES) {
      setNotice(`A message can have at most ${MAX_IMAGES} images.`);
      return;
    }
    let source: DraftImage["source"];
    try {
      const point = centre(capture.rect);
      const found = await findSource(capture.page, point.x, point.y);
      if (found?.file) source = { file: found.file, line: found.line };
    } catch {
      // Without a source position the image still carries its page.
    }
    if (!imageWork.current.active) return;
    const draft: DraftImage = {
      key: crypto.randomUUID(),
      blob: capture.image,
      url: URL.createObjectURL(capture.image),
      page: capture.page,
      source,
    };
    if (!addDraftImages([draft]).added) {
      URL.revokeObjectURL(draft.url);
      setNotice(`A message can have at most ${MAX_IMAGES} images.`);
      return;
    }
    showSidebar("assistant");
  };

  const inverseSearch = useCallback(
    async (page: number, x: number, y: number) => {
      try {
        const found = await findSource(page, x, y);
        // A margin or a gap between paragraphs: nothing to show.
        if (!found) return;
        if (found.file) await openAt(found.file, found.line, found.column);
        else setNotice("This part of the PDF comes from outside the project.");
      } catch (error) {
        setNotice(`Cannot find the source: ${errorMessage(error)}`);
      }
    },
    [findSource, openAt],
  );

  // --- ghost text suggestions --------------------------------------------------------
  const [suggestionsOn, setSuggestionsOn] = useState(true);
  useEffect(() => {
    try {
      setSuggestionsOn(window.localStorage.getItem(SUGGESTIONS_KEY) !== "off");
    } catch {
      // On by default.
    }
  }, []);
  const [suggestLoading, setSuggestLoading] = useState(false);
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const [suggestionCache] = useState(() => new SuggestionCache());
  const toggleSuggestions = () => {
    // After an error, a click tries again.
    if (suggestError) {
      setSuggestError(null);
      return;
    }
    const next = !suggestionsOn;
    setSuggestionsOn(next);
    try {
      window.localStorage.setItem(SUGGESTIONS_KEY, next ? "on" : "off");
    } catch {
      // The choice then lasts for this page only.
    }
  };

  actions.current = {
    save: () => {
      const path = store.getSnapshot().active;
      if (path) void store.save(path);
    },
    compile: compileActive,
    syncToPdf: () => void syncToPdf(),
    suggest: {
      fetch: (request, signal, onText) =>
        streamSuggestion(id, request, signal, onText),
      context: () => {
        const { active, docs } = store.getSnapshot();
        const doc = docs.find((d) => d.path === active);
        return {
          enabled: suggestionsOn,
          paused: suggestError !== null,
          path: active,
          conflict: Boolean(doc?.conflict),
        };
      },
      cache: suggestionCache,
      onLoading: setSuggestLoading,
      onError: setSuggestError,
    },
    completion: () => ({
      path: store.getSnapshot().active,
      files: (tree.data?.entries ?? [])
        .filter((entry) => entry.kind === "file")
        .map((entry) => entry.path),
      symbols: symbols.data ?? null,
    }),
    imageInput: imageToLatex,
  };

  // --- live updates ------------------------------------------------------------------
  const onEvent = useRef<(event: ProjectEvent) => void>(() => {});
  onEvent.current = (event) => {
    switch (event.type) {
      case "filesChanged":
        void queryClient.invalidateQueries({ queryKey: ["tree", id] });
        void queryClient.invalidateQueries({ queryKey: ["symbols", id] });
        void queryClient.invalidateQueries({ queryKey: ["search", id] });
        void store.refresh(event.paths);
        break;
      case "compileStarted":
        if (event.runId === requested.current) setRunning(true);
        break;
      case "compileFinished": {
        finished.current = event.result;
        const mine = event.result.runId === requested.current;
        if (mine) {
          requested.current = null;
          setRunning(false);
        }
        if (
          mine ||
          (!starting.current &&
            !requested.current &&
            event.result.status !== "cancelled")
        )
          showResult(event.result);
        // The outline shows the numbers of the document's last PDF.
        if (event.result.hasPdf && !event.result.target)
          void queryClient.invalidateQueries({ queryKey: ["symbols", id] });
        break;
      }
      case "historyChanged":
        void queryClient.invalidateQueries({ queryKey: ["history", id] });
        break;
      case "membersChanged":
        // The stream of someone removed ends after this event; the list says whether it was us.
        queryClient
          .fetchQuery({
            queryKey: membersKey(id),
            queryFn: () => fetchMembers(id),
            // Always ask: a cached list from seconds ago is exactly what changed.
            staleTime: 0,
          })
          .catch((error: unknown) => {
            if (error instanceof ApiError && error.status === 404) {
              setLostAccess(true);
            }
          });
        break;
      case "resync":
        void queryClient.invalidateQueries({ queryKey: ["tree", id] });
        void queryClient.invalidateQueries({ queryKey: ["symbols", id] });
        void queryClient.invalidateQueries({ queryKey: ["search", id] });
        void queryClient.invalidateQueries({
          queryKey: ["compile-latest", id],
        });
        void store.refresh([""]);
        void queryClient.invalidateQueries({ queryKey: ["history", id] });
        break;
    }
  };
  // Whether the stream of this project opened before: a later opening (after a dropped
  // connection, or when this page is shown again) may have missed events. It outlives the
  // effect, which Next.js cleans up while the page is hidden.
  const eventsOpened = useRef<string | null>(null);
  useEffect(() => {
    // Removed from the project: its stream answers 404 from now on.
    if (lostAccess) return;
    return openEventStream(`/api/projects/${id}/events`, {
      onMessage: (data) => {
        try {
          onEvent.current(JSON.parse(data) as ProjectEvent);
        } catch {
          // Ignore malformed events.
        }
      },
      onOpen: () => {
        if (eventsOpened.current === id) onEvent.current({ type: "resync" });
        eventsOpened.current = id;
      },
    });
  }, [id, lostAccess]);

  /** Opens the search of the whole project, for the selected text if there is any. */
  const openProjectSearch = useCallback(() => {
    const text = searchableSelection(editor.current?.selection()?.text);
    if (text !== null)
      lastSearch.current = { ...lastSearch.current, text, regexp: false };
    // The column may have been dragged shut.
    if (filesColumn.current?.isCollapsed()) filesColumn.current.expand();
    setSearching(true);
    setSearchRequest((count) => count + 1);
  }, [filesColumn]);

  // Global shortcuts (also when the editor is not focused) and unsaved-changes guard.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // The editor's own key bindings already handled it.
      if (event.defaultPrevented) return;
      const mod = event.ctrlKey || event.metaKey;
      if (mod && event.key === "Enter") {
        event.preventDefault();
        actions.current.compile();
      } else if (mod && event.key.toLowerCase() === "s") {
        event.preventDefault();
        actions.current.save();
      } else if (findShortcut(event) === "file") {
        // The browser's find sees only the lines of the editor that are on screen.
        const handle = editor.current;
        if (!handle || document.querySelector("dialog[open]")) return;
        event.preventDefault();
        handle.openSearch();
      }
    };
    // Before the editor sees it: with Caps Lock, or Cmd on a Mac, the key is a lower-case "f",
    // which the editor takes for its own find.
    const onKeyFirst = (event: KeyboardEvent) => {
      if (findShortcut(event) !== "project") return;
      if (document.querySelector("dialog[open]")) return;
      event.preventDefault();
      event.stopPropagation();
      openProjectSearch();
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (store.hasUnsavedChanges()) event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keydown", onKeyFirst, true);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keydown", onKeyFirst, true);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [store, openProjectSearch]);

  // --- project settings and file operations ------------------------------------------
  const updateProject = async (patch: UpdateProjectRequest) => {
    const queryKey = ["project", id];
    try {
      await queryClient.cancelQueries({ queryKey });
      const updated = await apiJson<Project>(`/api/projects/${id}`, {
        method: "PATCH",
        json: patch,
      });
      queryClient.setQueryData<Project>(queryKey, (current) =>
        current && current.updatedAt > updated.updatedAt ? current : updated,
      );
      if (patch.name !== undefined) {
        void queryClient.invalidateQueries({ queryKey: ["projects"] });
      }
      if (patch.mainFile !== undefined) {
        // The outline starts at the main file.
        void queryClient.invalidateQueries({ queryKey: ["symbols", id] });
      }
    } catch (error) {
      setNotice(errorMessage(error));
    }
  };

  const renameProject = async () => {
    if (renamingProject) return;
    setRenamingProject(true);
    try {
      const name = await askText({
        title: "Rename project",
        label: "Project name",
        initial: project.name,
        confirmLabel: "Rename",
      });
      if (name && name !== project.name) await updateProject({ name });
    } finally {
      setRenamingProject(false);
    }
  };

  const fileOp = async (operation: FileOperation) => {
    await apiJson<void>(`/api/projects/${id}/file-ops`, {
      method: "POST",
      json: operation,
    });
    await queryClient.invalidateQueries({ queryKey: ["tree", id] });
  };

  const askName = async (
    title: string,
    label: string,
    initial: string,
  ): Promise<string | null> => {
    const value = await askText({
      title,
      label,
      initial,
      confirmLabel: "Create",
    });
    if (value === null) return null;
    const problem = validateName(value);
    if (problem) {
      setNotice(problem);
      return null;
    }
    return value;
  };

  const treeActions: TreeActions = {
    open: (path) => void store.open(path),
    createFile: async (dir) => {
      const name = await askName("New file", "File name", "untitled.tex");
      if (!name) return;
      const path = joinPath(dir, name);
      try {
        await fileOp({ op: "createFile", path });
        await store.open(path);
      } catch (error) {
        setNotice(errorMessage(error));
      }
    },
    createFolder: async (dir) => {
      const name = await askName("New folder", "Folder name", "figures");
      if (!name) return;
      try {
        await fileOp({ op: "mkdir", path: joinPath(dir, name) });
      } catch (error) {
        setNotice(errorMessage(error));
      }
    },
    upload: async (dir, files) => {
      const form = new FormData();
      for (const file of Array.from(files)) form.append("file", file);
      try {
        const query = dir ? `?dir=${encodeURIComponent(dir)}` : "";
        await apiFetch(`/api/projects/${id}/upload${query}`, {
          method: "POST",
          body: form,
        });
        await queryClient.invalidateQueries({ queryKey: ["tree", id] });
      } catch (error) {
        setNotice(`Upload failed: ${errorMessage(error)}`);
      }
    },
    rename: async (from) => {
      const to = await askText({
        title: "Rename or move",
        message: "Type a new name, or a path in the project to move it.",
        label: "Path in the project",
        initial: from,
        confirmLabel: "Rename",
      });
      if (!to || to === from) return;
      const target = to.replace(/^\/+/, "");
      try {
        await store.save(from);
        await fileOp({ op: "rename", from, to: target });
        store.renamed(from, target);
        if (isWithin(project.mainFile, from)) {
          await updateProject({
            mainFile: target + project.mainFile.slice(from.length),
          });
        }
      } catch (error) {
        setNotice(errorMessage(error));
      }
    },
    remove: async (path, kind) => {
      const ok = await confirmAction({
        title: kind === "dir" ? "Delete this folder?" : "Delete this file?",
        message: kind === "dir" ? `${path} and everything in it` : path,
        confirmLabel: "Delete",
        destructive: true,
      });
      if (!ok) return;
      try {
        await fileOp({ op: "delete", path });
        store.removed(path);
      } catch (error) {
        setNotice(errorMessage(error));
      }
    },
    setMain: (path) => void updateProject({ mainFile: path }),
  };

  // --- rendering ---------------------------------------------------------------------
  const diagnosticsFor = useMemo(() => {
    const byFile = new Map<string, Diagnostic[]>();
    for (const diagnostic of result?.diagnostics ?? []) {
      if (!diagnostic.file) continue;
      const list = byFile.get(diagnostic.file) ?? [];
      list.push(diagnostic);
      byFile.set(diagnostic.file, list);
    }
    return byFile;
  }, [result]);
  const activeDiagnostics = useMemo(
    () => (snapshot.active ? (diagnosticsFor.get(snapshot.active) ?? []) : []),
    [diagnosticsFor, snapshot.active],
  );
  const counts = countBySeverity(result?.diagnostics ?? []);
  const pdfUrl = pdfRun
    ? `/api/projects/${id}/runs/${pdfRun}/output.pdf`
    : null;
  const logUrl = result
    ? `/api/projects/${id}/runs/${result.runId}/output.log`
    : null;
  const attachView = useCallback(
    (view: EditorView | null) => store.attachView(view),
    [store],
  );
  const getState = useCallback((path: string) => store.getState(path), [store]);
  const onChange = useCallback(
    (path: string, state: Parameters<DocumentStore["update"]>[1]) => {
      store.update(path, state);
      cursor.set(path, state.doc.lineAt(state.selection.main.head).number);
      memory.touch();
    },
    [store, cursor, memory],
  );
  // A file just shown has its cursor somewhere already.
  useEffect(() => {
    const path = snapshot.active;
    const state = path ? store.getState(path) : null;
    if (path && state)
      cursor.set(path, state.doc.lineAt(state.selection.main.head).number);
  }, [snapshot, store, cursor]);

  const filesSwitcher = (
    <>
      <Segmented
        label="Project panel"
        compact
        className="min-w-0 flex-1"
        value={filesPanel}
        options={FILES_PANELS}
        onChange={(next) => {
          setFilesPanel(next);
          try {
            window.localStorage.setItem(FILES_PANEL_KEY, next);
          } catch {
            // Storage may be unavailable; the choice then lasts for this page only.
          }
        }}
      />
      <IconButton
        label="Search the project"
        title="Search the project (Ctrl+Shift+F)"
        className="size-7!"
        onClick={openProjectSearch}
      >
        <Search className="size-4" />
      </IconButton>
    </>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="glass relative z-20 flex h-12 shrink-0 items-center gap-1.5 border-b border-border px-2">
        <BackButton />
        <div className="flex min-w-0 flex-col leading-tight">
          <h1 className="min-w-0 text-sm font-semibold">
            <button
              type="button"
              title="Rename project"
              aria-haspopup="dialog"
              aria-disabled={renamingProject}
              onClick={() => void renameProject()}
              className="flex max-w-full items-center gap-1.5 rounded-sm text-left hover:text-accent focus-visible:outline-2 focus-visible:outline-accent aria-disabled:cursor-wait"
            >
              <span className="truncate">{project.name}</span>
              <Pencil
                aria-hidden="true"
                className="size-3 shrink-0 text-muted"
              />
            </button>
          </h1>
          <span className="hidden truncate text-[11px] text-muted sm:inline">
            main: {project.mainFile}
          </span>
        </div>
        <span className="flex-1" />
        <CompileStatus running={running} result={result} counts={counts} />
        <div className="flex items-center">
          <Button
            variant="primary"
            onClick={compileActive}
            title={`Compile ${basename(compileTarget ?? project.mainFile)} (Ctrl+Enter)`}
            className="rounded-r-none pr-3"
          >
            {running ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <Play className="size-3.5 fill-current" />
            )}
            Compile
          </Button>
          <Menu
            label="Compile options"
            width="w-64"
            trigger={(props) => (
              <Button
                {...props}
                variant="primary"
                aria-label="Compile options"
                title="Compile options"
                className="rounded-l-none border-l border-on-accent/25 px-2"
              >
                <ChevronDown className="size-3.5" />
              </Button>
            )}
          >
            <MenuCheckbox
              checked={autoCompile}
              description="Compile after every save"
              onChange={(checked) => {
                setAutoCompile(checked);
                try {
                  window.localStorage.setItem(
                    AUTO_COMPILE_KEY,
                    checked ? "on" : "off",
                  );
                } catch {
                  // Storage may be unavailable; the setting then lasts for this page only.
                }
              }}
            >
              Compile on save
            </MenuCheckbox>
            <MenuSeparator />
            <MenuLabel>Engine</MenuLabel>
            {ENGINES.map((engine) => (
              <MenuRadio
                key={engine.value}
                checked={project.engine === engine.value}
                onSelect={() => void updateProject({ engine: engine.value })}
              >
                {engine.label}
              </MenuRadio>
            ))}
          </Menu>
        </div>
        <span aria-hidden="true" className="mx-1 h-5 w-px bg-border" />
        <IconButton
          label={assistantOpen ? "Hide the assistant" : "Show the assistant"}
          aria-pressed={assistantOpen}
          onClick={() => toggleAssistant(!assistantOpen)}
        >
          <Bot className="size-[18px]" />
        </IconButton>
        <IconButton
          label={
            sidebar === "history" ? "Hide the history" : "Show the history"
          }
          aria-pressed={sidebar === "history"}
          onClick={() => showSidebar(sidebar === "history" ? null : "history")}
        >
          <History className="size-[18px]" />
        </IconButton>
        <Menu
          label="More"
          trigger={(props) => (
            <MenuIconTrigger {...props} label="More">
              <Ellipsis className="size-[18px]" />
            </MenuIconTrigger>
          )}
        >
          <MenuLabel>Download project</MenuLabel>
          <MenuItem
            icon={<Download />}
            href={`/api/projects/${id}/export?format=zip`}
          >
            ZIP
          </MenuItem>
          <MenuItem
            icon={<Download />}
            href={`/api/projects/${id}/export?format=7z`}
          >
            7z
          </MenuItem>
          <MenuSeparator />
          {server && (
            <MenuItem icon={<Users />} onSelect={() => setMembersOpen(true)}>
              Members…
            </MenuItem>
          )}
          <MenuItem
            icon={<Settings />}
            onSelect={() => router.push("/settings")}
          >
            Settings
          </MenuItem>
        </Menu>
        <UserMenu compact />
        <ProjectMembersDialog
          projectId={id}
          projectName={project.name}
          open={membersOpen}
          onClose={() => setMembersOpen(false)}
        />
      </header>

      {lostAccess && (
        <div
          role="alert"
          className="flex items-center gap-3 border-b border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger"
        >
          <span className="flex-1">
            You are no longer a member of this project: it was removed from your
            list, and changes you make here are not saved.
          </span>
          <Link href="/" className="font-medium underline">
            All projects
          </Link>
        </div>
      )}

      {notice && (
        <output className="flex items-center gap-2 border-b border-border bg-accent-soft px-3 py-1.5 text-xs">
          <span className="flex-1">{notice}</span>
          <IconButton
            label="Dismiss"
            className="size-5"
            onClick={() => setNotice(null)}
          >
            <X className="size-3.5" />
          </IconButton>
        </output>
      )}

      <Group orientation="horizontal" className="min-h-0 flex-1">
        <Panel
          id="files"
          panelRef={filesColumn}
          defaultSize="18"
          minSize="10"
          collapsible
          className="bg-panel"
        >
          {searching ? (
            <ProjectSearch
              projectId={id}
              initial={() => lastSearch.current}
              focusRequest={searchRequest}
              onQuery={(query) => {
                lastSearch.current = query;
              }}
              onSelect={(path, match) =>
                void openAt(path, match.line, match.column, match.length)
              }
              onClose={() => {
                setSearching(false);
                editor.current?.focus();
              }}
            />
          ) : filesPanel === "outline" ? (
            <Outline
              headings={symbols.data?.outline ?? null}
              error={symbols.error ? errorMessage(symbols.error) : null}
              cursor={cursor}
              onSelect={(heading) => void openAt(heading.file, heading.line)}
              switcher={filesSwitcher}
            />
          ) : tree.error ? (
            <p className="p-3 text-xs text-danger">
              {errorMessage(tree.error)}
            </p>
          ) : (
            <FileTree
              nodes={nodes}
              active={snapshot.active}
              mainFile={project.mainFile}
              dirty={dirtyPaths}
              actions={treeActions}
              switcher={filesSwitcher}
            />
          )}
        </Panel>
        <Separator className="w-px bg-border transition-colors hover:bg-accent data-[separator=active]:bg-accent" />
        <Panel id="editor" defaultSize="42" minSize="20">
          <Group orientation="vertical" className="h-full">
            <Panel minSize="20">
              <div className="relative flex h-full min-h-0 flex-col">
                <div className="flex h-9 shrink-0 items-center border-b border-border bg-panel pr-14">
                  <Tabs
                    docs={snapshot.docs}
                    active={snapshot.active}
                    onSelect={(path) => store.activate(path)}
                    onClose={(path) => void store.close(path)}
                  />
                  <div className="flex shrink-0 items-center gap-1 px-1">
                    <Type aria-hidden="true" className="size-3.5 text-muted" />
                    <NumberField
                      label="Editor font size"
                      value={fontSize}
                      min={MIN_FONT_SIZE}
                      max={MAX_FONT_SIZE}
                      unit="px"
                      onCommit={changeFontSize}
                    />
                    <SuggestionsToggle
                      on={suggestionsOn}
                      loading={suggestLoading}
                      error={suggestError}
                      onToggle={toggleSuggestions}
                    />
                  </div>
                </div>
                <InlineActions
                  projectId={id}
                  getSelection={() => editor.current?.selection() ?? null}
                  onReplace={(selection, text) =>
                    editor.current?.replace(
                      selection.from,
                      selection.to,
                      selection.text,
                      text,
                    ) ?? false
                  }
                  onNotice={setNotice}
                  onImageFile={(file) => {
                    if (!imageToLatex(file))
                      setNotice(
                        "Open a LaTeX file (.tex) to turn an image into LaTeX.",
                      );
                  }}
                  onRun={imageLatex.close}
                  ref={inlineActions}
                />
                {imageLatex.run && (
                  <ImageToLatex
                    run={imageLatex.run}
                    onInsert={imageLatex.insert}
                    onClose={imageLatex.close}
                  />
                )}
                {activeDoc?.conflict && (
                  <ConflictBanner
                    kind={activeDoc.conflict.kind}
                    onKeepMine={() =>
                      void store.resolve(activeDoc.path, "mine")
                    }
                    onTakeTheirs={() =>
                      void store.resolve(activeDoc.path, "theirs")
                    }
                  />
                )}
                {activeDoc?.error && !activeDoc.conflict && (
                  <p className="border-b border-border px-3 py-1.5 text-xs text-danger">
                    {activeDoc.error}
                  </p>
                )}
                <div className="min-h-0 flex-1">
                  {!activeDoc ? (
                    <p className="mt-16 text-center text-sm text-muted">
                      Open a file from the list on the left.
                    </p>
                  ) : activeDoc.loading ? (
                    <p className="mt-16 text-center text-sm text-muted">
                      Loading…
                    </p>
                  ) : activeDoc.kind === "text" ? (
                    store.getState(activeDoc.path) && (
                      <CodeEditor
                        handle={editor}
                        path={activeDoc.path}
                        revision={activeDoc.revision}
                        fontSize={fontSize}
                        getState={getState}
                        diagnostics={activeDiagnostics}
                        tops={tops}
                        onChange={onChange}
                        onScroll={memory.touch}
                        onView={attachView}
                      />
                    )
                  ) : activeDoc.kind === "image" ? (
                    <div className="flex h-full items-center justify-center overflow-auto bg-[conic-gradient(#e4e4e7_25%,transparent_0_50%,#e4e4e7_0_75%,transparent_0)] bg-[length:16px_16px] p-6 dark:bg-[conic-gradient(#27272a_25%,transparent_0_50%,#27272a_0_75%,transparent_0)]">
                      {/* biome-ignore lint/performance/noImgElement: project files are served by the API, not optimisable. */}
                      <img
                        src={`${fileUrl(id, activeDoc.path)}?r=${activeDoc.revision}`}
                        alt={basename(activeDoc.path)}
                        className="max-h-full max-w-full shadow"
                      />
                    </div>
                  ) : (
                    <div className="mt-16 text-center text-sm text-muted">
                      <p>This file cannot be edited here.</p>
                      <a
                        href={fileUrl(id, activeDoc.path)}
                        download={basename(activeDoc.path)}
                        className="text-accent hover:underline"
                      >
                        Download {basename(activeDoc.path)}
                      </a>
                    </div>
                  )}
                </div>
              </div>
            </Panel>
            <Separator className="h-px bg-border transition-colors hover:bg-accent data-[separator=active]:bg-accent" />
            <Panel
              defaultSize="22"
              minSize="8"
              collapsible
              className="bg-panel"
            >
              <ProblemsPanel
                result={result}
                logUrl={logUrl}
                onFix={fixWithAi}
                onSelect={(diagnostic) => {
                  if (isProjectFile(diagnostic.file))
                    void openAt(diagnostic.file, diagnostic.line ?? 1);
                }}
              />
            </Panel>
          </Group>
        </Panel>
        <Separator className="w-px bg-border transition-colors hover:bg-accent data-[separator=active]:bg-accent" />
        <Panel id="pdf" defaultSize="40" minSize="15">
          <PdfViewer
            url={pdfUrl}
            documentKey={pdf?.target ?? project.mainFile}
            sourcePath={pdf?.target}
            downloadName={`${pdf?.target ? basename(pdf.target).replace(/\.[^.]+$/, "") : project.name}.pdf`}
            highlight={highlight}
            startAt={saved?.pdf ?? null}
            onPlace={(place) => {
              pdfPlace.current = place;
              memory.touch();
            }}
            onInverseSearch={(page, x, y) => void inverseSearch(page, x, y)}
            onCapture={(capture) => void captureToChat(capture)}
            onNotice={setNotice}
          />
        </Panel>
        {sidebar === "history" && (
          <>
            <Separator className="w-px bg-border transition-colors hover:bg-accent data-[separator=active]:bg-accent" />
            <Panel id="history" defaultSize="28" minSize="18">
              <HistoryPanel
                projectId={id}
                store={store}
                onOpenFile={(path) => void store.open(path)}
                onNotice={setNotice}
                onRestored={() => {
                  if (autoCompile) void compile(null);
                }}
              />
            </Panel>
          </>
        )}
        {assistantOpen && (
          <>
            <Separator className="w-px bg-border transition-colors hover:bg-accent data-[separator=active]:bg-accent" />
            <Panel id="assistant" defaultSize="28" minSize="18">
              <AssistantPanel
                handle={assistant}
                projectId={id}
                store={store}
                editorContext={editorContext}
                images={draftImages}
                onImagesChange={changeDraftImages}
                onFilesAdd={addFilesToDraft}
                preparingImages={preparingImages}
                imageProblem={imageProblem}
                compileResult={result}
                compiling={running}
                onCompile={() => void compile(result?.target ?? null)}
                onOpenFile={(path) => void store.open(path)}
              />
            </Panel>
          </>
        )}
      </Group>
    </div>
  );
}

type FilesPanel = "files" | "outline";

const FILES_PANELS: ReadonlyArray<{ value: FilesPanel; label: string }> = [
  { value: "files", label: "Files" },
  { value: "outline", label: "Outline" },
];

const FILES_PANEL_KEY = "openprism:files-panel";

function readFilesPanel(): FilesPanel {
  try {
    return window.localStorage.getItem(FILES_PANEL_KEY) === "outline"
      ? "outline"
      : "files";
  } catch {
    return "files";
  }
}

type Sidebar = "assistant" | "history" | null;

const SUGGESTIONS_KEY = "openprism:suggestions";

const SIDEBAR_KEY = "openprism:sidebar";

/** The remembered right-hand panel; reads the older `openprism:assistant` key once. */
function loadSidebar(): Sidebar {
  try {
    const stored = window.localStorage.getItem(SIDEBAR_KEY);
    if (stored === "assistant" || stored === "history") return stored;
    if (stored === null) {
      const legacy = window.localStorage.getItem("openprism:assistant");
      window.localStorage.removeItem("openprism:assistant");
      if (legacy === "open") {
        window.localStorage.setItem(SIDEBAR_KEY, "assistant");
        return "assistant";
      }
    }
  } catch {
    // Closed by default.
  }
  return null;
}

function CompileStatus({
  running,
  result,
  counts,
}: {
  running: boolean;
  result: CompileResult | null;
  counts: { error: number; warning: number };
}) {
  if (running) return <span className="text-xs text-muted">Compiling…</span>;
  if (!result) return null;
  const seconds = (result.durationMs / 1000).toFixed(1);
  switch (result.status) {
    case "success":
      return (
        <span
          className="flex items-center gap-1 text-xs text-muted"
          title={`${counts.warning} warnings`}
        >
          <CircleCheck className="size-3.5 text-success" />
          {seconds} s{counts.warning > 0 && ` · ${counts.warning} warnings`}
        </span>
      );
    case "failed":
      return (
        <span className="flex items-center gap-1 text-xs text-danger">
          <CircleX className="size-3.5" />
          {counts.error > 0
            ? `${counts.error} error${counts.error === 1 ? "" : "s"}`
            : "Failed"}
        </span>
      );
    case "timedOut":
      return <span className="text-xs text-danger">Timed out</span>;
    case "cancelled":
      return <span className="text-xs text-muted">Cancelled</span>;
    case "error":
      return (
        <span
          className="text-xs text-danger"
          title={result.message ?? undefined}
        >
          Cannot compile
        </span>
      );
  }
}

function Tabs({
  docs,
  active,
  onSelect,
  onClose,
}: {
  docs: Array<{
    path: string;
    dirty: boolean;
    saving: boolean;
    conflict: unknown;
  }>;
  active: string | null;
  onSelect: (path: string) => void;
  onClose: (path: string) => void;
}) {
  return (
    <div
      role="tablist"
      className="flex h-full min-w-0 flex-1 items-center gap-1 overflow-x-auto px-1.5"
    >
      {docs.map((doc) => {
        const selected = doc.path === active;
        return (
          <div
            key={doc.path}
            className={`group flex h-7 max-w-56 shrink-0 items-center gap-1 rounded-lg pr-1 pl-2.5 text-xs transition-colors ${
              selected
                ? "bg-background font-medium text-foreground shadow-card"
                : "text-muted hover:bg-fill hover:text-foreground"
            }`}
          >
            <button
              type="button"
              role="tab"
              aria-selected={selected}
              title={doc.path}
              onClick={() => onSelect(doc.path)}
              className="truncate"
            >
              {basename(doc.path)}
            </button>
            {doc.saving ? (
              <LoaderCircle
                className="size-3 shrink-0 animate-spin"
                aria-label="Saving"
              />
            ) : doc.conflict ? (
              <CircleX
                className="size-3 shrink-0 text-danger"
                aria-label="Conflict"
              />
            ) : doc.dirty ? (
              <span
                className="size-1.5 shrink-0 rounded-full bg-foreground/60"
                title="Unsaved changes"
              >
                <span className="sr-only">Unsaved changes</span>
              </span>
            ) : null}
            <button
              type="button"
              aria-label={`Close ${basename(doc.path)}`}
              onClick={() => onClose(doc.path)}
              className="rounded-md p-0.5 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-fill-strong focus-visible:opacity-100"
            >
              <X className="size-3" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

function ConflictBanner({
  kind,
  onKeepMine,
  onTakeTheirs,
}: {
  kind: "external" | "rejected" | "deleted";
  onKeepMine: () => void;
  onTakeTheirs: () => void;
}) {
  const message =
    kind === "deleted"
      ? "This file was deleted on disk while you had unsaved changes."
      : "This file changed on disk while you had unsaved changes.";
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 border-b border-warning/30 bg-warning/10 px-3 py-1.5 text-xs"
    >
      <span className="flex-1">{message}</span>
      <Button onClick={onTakeTheirs} className="py-1 text-xs">
        {kind === "deleted" ? "Discard my changes" : "Load the disk version"}
      </Button>
      <Button variant="primary" onClick={onKeepMine} className="py-1 text-xs">
        Keep my version
      </Button>
    </div>
  );
}
