"use client";

import {
  ArrowLeftRight,
  Download,
  LoaderCircle,
  Maximize2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import * as pdfjs from "pdfjs-dist";
import {
  type MouseEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { IconButton } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { NumberField } from "@/components/ui/number-field";
import type { PdfRect } from "@/lib/api/types/PdfRect";
import {
  captureScale,
  clampRect,
  classifyGesture,
  type Point,
  type Rect,
} from "@/lib/pdf/capture";
import type { PdfPlace } from "@/lib/workspace/memory";
import { PageDownload } from "./page-download";

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url,
).toString();

export type Highlight = { rects: PdfRect[]; nonce: number };

type Size = { width: number; height: number };

type ExplicitDestination = [
  page: number | { num: number; gen: number },
  mode: { name: string },
  ...coordinates: (number | null)[],
];
type Destination = string | ExplicitDestination;
type PageLink = { id: string; destination: Destination; rect: Rect };

const PADDING = 16;
const GAP = 12;
const MIN_ZOOM = 25;
const MAX_ZOOM = 500;
const clampZoom = (percent: number) =>
  Math.min(Math.max(percent, MIN_ZOOM), MAX_ZOOM);

/** Where the reader is, or the point under the cursor during a trackpad gesture. */
type Anchor = {
  page: number;
  ratio: number;
  offsetY: number;
  horizontal?: { points: number; offsetX: number };
};
type ZoomGesture = Event & { scale: number; clientX: number; clientY: number };

function pageLeft(sizes: Size[], scale: number, viewportWidth: number): number {
  const width = Math.max(...sizes.map((size) => size.width)) * scale;
  return Math.max(PADDING, (viewportWidth - width) / 2);
}

function pageTops(sizes: Size[], scale: number): number[] {
  const tops: number[] = [];
  let y = PADDING;
  for (const size of sizes) {
    tops.push(y);
    y += size.height * scale + GAP;
  }
  return tops;
}

export function PdfViewer({
  url,
  documentKey,
  sourcePath,
  downloadName,
  highlight,
  startAt,
  onPlace,
  onInverseSearch,
  onCapture,
  onNotice,
}: {
  /** PDF to show; changing it keeps the old pages on screen until the new ones are ready. */
  url: string | null;
  documentKey: string;
  sourcePath?: string;
  downloadName: string;
  highlight: Highlight | null;
  /** Where the reader was the last time; used for the first PDF shown. */
  startAt: PdfPlace | null;
  /** Called while the reader scrolls. */
  onPlace: (place: PdfPlace) => void;
  /** A click on a page: 1-based page and point in PDF points. */
  onInverseSearch?: (page: number, x: number, y: number) => void;
  /** A region dragged on a page, rendered as a PNG: 1-based page, region in PDF points. */
  onCapture?: (capture: { page: number; rect: Rect; image: Blob }) => void;
  /** Something to tell the user, such as a capture that failed. */
  onNotice?: (message: string) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<pdfjs.PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<Size[]>([]);
  const [zoomPercent, setZoomPercent] = useState(100);
  const scale = zoomPercent / 100;
  const [fitWidth, setFitWidth] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const expandButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const anchor = useRef<Anchor | null>(null);
  const loadedKey = useRef<string | null>(null);
  const start = useRef(startAt);
  const shownHighlight = useRef<Highlight | null>(null);
  const layout = useRef({ sizes, scale });
  layout.current = { sizes, scale };
  const activeDoc = useRef(doc);
  activeDoc.current = doc;
  const navigation = useRef(0);
  /** The page asked for in the page field, while the view stays where that put it. */
  const jumped = useRef<{ page: number; scrollTop: number } | null>(null);

  const captureAnchor = useCallback((point?: Point) => {
    const element = container.current;
    const { sizes: current, scale: currentScale } = layout.current;
    if (!element?.clientHeight || current.length === 0) return;
    const bounds = point && element.getBoundingClientRect();
    const offsetY = point && bounds ? point.y - bounds.top : 0;
    const tops = pageTops(current, currentScale);
    const y = element.scrollTop + offsetY;
    let page = 0;
    while (page + 1 < tops.length && tops[page + 1] <= y) page += 1;
    const height = current[page].height * currentScale;
    const saved: Anchor = { page, ratio: (y - tops[page]) / height, offsetY };
    if (point && bounds) {
      const offsetX = point.x - bounds.left;
      const left = pageLeft(current, currentScale, element.clientWidth);
      saved.horizontal = {
        points: (element.scrollLeft + offsetX - left) / currentScale,
        offsetX,
      };
    }
    anchor.current = saved;
  }, []);

  // Load the document; keep the previous one visible meanwhile.
  useEffect(() => {
    if (!url) {
      setDoc(null);
      setSizes([]);
      loadedKey.current = null;
      return;
    }
    let cancelled = false;
    let adopted = false;
    const task = pdfjs.getDocument({ url });
    setLoading(true);
    task.promise
      .then(async (loaded) => {
        const pages = await Promise.all(
          Array.from({ length: loaded.numPages }, (_, i) =>
            loaded.getPage(i + 1),
          ),
        );
        if (cancelled) return;
        const from = loadedKey.current === null ? start.current : null;
        if (loadedKey.current === documentKey) {
          captureAnchor();
        } else if (from?.document === documentKey) {
          const page = Math.min(from.page, loaded.numPages);
          anchor.current = { page: page - 1, ratio: from.ratio, offsetY: 0 };
          setCurrentPage(page);
        } else {
          anchor.current = null;
          container.current?.scrollTo(0, 0);
          setCurrentPage(1);
        }
        loadedKey.current = documentKey;
        setSizes(
          pages.map((page) => {
            const viewport = page.getViewport({ scale: 1 });
            return { width: viewport.width, height: viewport.height };
          }),
        );
        adopted = true;
        setDoc(loaded);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(String(reason));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      // A document on screen is released by the effect below once it is replaced.
      if (!adopted) void task.destroy();
    };
  }, [url, documentKey, captureAnchor]);

  useEffect(() => () => void doc?.loadingTask.destroy(), [doc]);

  // Fit to width when asked, and whenever the panel is resized.
  // biome-ignore lint/correctness/useExhaustiveDependencies: expanding replaces the scroll container.
  useEffect(() => {
    const element = container.current;
    if (!element || !fitWidth || sizes.length === 0) return;
    const widest = Math.max(...sizes.map((size) => size.width));
    const fit = () => {
      const next = (element.clientWidth - 2 * PADDING) / widest;
      if (next > 0) {
        captureAnchor();
        // Round down so the page never grows past the available width.
        setZoomPercent(clampZoom(Math.floor(next * 10_000) / 100));
      }
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [fitWidth, sizes, captureAnchor, expanded]);

  // Restore the reading position after a reload, zoom, or change of viewport.
  useLayoutEffect(() => {
    if (!expanded && restoreFocus.current) {
      expandButton.current?.focus({ preventScroll: true });
      restoreFocus.current = false;
    }
    const element = container.current;
    const saved = anchor.current;
    if (!element || !saved || sizes.length === 0) return;
    const page = Math.min(saved.page, sizes.length - 1);
    const tops = pageTops(sizes, scale);
    element.scrollTop =
      tops[page] + saved.ratio * sizes[page].height * scale - saved.offsetY;
    if (saved.horizontal) {
      const { points, offsetX } = saved.horizontal;
      element.scrollLeft =
        pageLeft(sizes, scale, element.clientWidth) + points * scale - offsetX;
    }
    anchor.current = null;
  }, [sizes, scale, expanded]);

  // Scroll to and flash SyncTeX rectangles.
  useEffect(() => {
    const element = container.current;
    const first = highlight?.rects[0];
    if (
      !element ||
      !first ||
      first.page > sizes.length ||
      shownHighlight.current === highlight
    )
      return;
    shownHighlight.current = highlight;
    const tops = pageTops(sizes, scale);
    element.scrollTo({
      top: Math.max(
        tops[first.page - 1] + first.y * scale - element.clientHeight / 3,
        0,
      ),
      behavior: "smooth",
    });
  }, [highlight, sizes, scale]);

  const zoom = useCallback(
    (factor: number, point?: Point) => {
      if (factor === 1) return;
      const current = layout.current.scale;
      const apply = (percent: number) =>
        clampZoom(Math.round(percent * factor * 100) / 100);
      const next = apply(current * 100) / 100;
      if (!Number.isFinite(next) || current === next) return;
      captureAnchor(point);
      setFitWidth(false);
      setZoomPercent(apply);
    },
    [captureAnchor],
  );

  // Chromium and Firefox deliver a pinch as Ctrl+wheel. Safari also has gesture events.
  // biome-ignore lint/correctness/useExhaustiveDependencies: expanding replaces the scroll container.
  useEffect(() => {
    const element = container.current;
    if (!element || !doc) return;
    let gestureScale: number | null = null;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey || !event.cancelable) return;
      event.preventDefault();
      if (gestureScale !== null) return;
      const unit =
        event.deltaMode === 1
          ? 16
          : event.deltaMode === 2
            ? element.clientHeight
            : 1;
      zoom(Math.exp(-event.deltaY * unit * 0.01), {
        x: event.clientX,
        y: event.clientY,
      });
    };
    const onGestureStart = (event: Event) => {
      event.preventDefault();
      gestureScale = 1;
    };
    const onGestureChange = (event: Event) => {
      if (gestureScale === null) return;
      event.preventDefault();
      const { scale: next, clientX, clientY } = event as ZoomGesture;
      if (!Number.isFinite(next) || next <= 0) return;
      const point =
        Number.isFinite(clientX) && Number.isFinite(clientY)
          ? { x: clientX, y: clientY }
          : undefined;
      zoom(next / gestureScale, point);
      gestureScale = next;
    };
    const onGestureEnd = (event: Event) => {
      event.preventDefault();
      gestureScale = null;
    };
    const onKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        !event.ctrlKey ||
        !event.altKey ||
        event.metaKey ||
        event.shiftKey ||
        event.getModifierState("AltGraph")
      )
        return;
      const factor =
        event.code === "Equal" ? 1.2 : event.code === "Minus" ? 1 / 1.2 : null;
      if (factor === null) return;
      event.preventDefault();
      zoom(factor);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    element.addEventListener("gesturestart", onGestureStart, {
      passive: false,
    });
    element.addEventListener("gesturechange", onGestureChange, {
      passive: false,
    });
    element.addEventListener("gestureend", onGestureEnd, { passive: false });
    window.addEventListener("keydown", onKey);
    return () => {
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("gesturestart", onGestureStart);
      element.removeEventListener("gesturechange", onGestureChange);
      element.removeEventListener("gestureend", onGestureEnd);
      window.removeEventListener("keydown", onKey);
    };
  }, [doc, expanded, zoom]);

  /** Renders a region of a page again from the PDF, sharper than the screen, as a PNG. */
  const capture = async (pageIndex: number, rect: Rect) => {
    if (!doc || !onCapture) return;
    try {
      const page = await doc.getPage(pageIndex + 1);
      const pixels = captureScale(rect, scale, window.devicePixelRatio || 1);
      const viewport = page.getViewport({
        scale: pixels,
        offsetX: -rect.x * pixels,
        offsetY: -rect.y * pixels,
      });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(rect.width * pixels));
      canvas.height = Math.max(1, Math.round(rect.height * pixels));
      await page.render({ canvas, viewport, background: "white" }).promise;
      const image = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/png"),
      );
      if (image) onCapture({ page: pageIndex + 1, rect, image });
    } catch (cause) {
      onNotice?.(`Cannot capture this region: ${String(cause)}`);
    }
  };

  const onScroll = () => {
    const element = container.current;
    if (!element?.clientHeight || sizes.length === 0) return;
    const tops = pageTops(sizes, scale);
    let first = 0;
    while (first + 1 < tops.length && tops[first + 1] <= element.scrollTop)
      first += 1;
    if (loadedKey.current !== null)
      onPlace({
        document: loadedKey.current,
        page: first + 1,
        ratio:
          (element.scrollTop - tops[first]) / (sizes[first].height * scale),
      });
    const pinned = jumped.current;
    if (
      pinned &&
      pinned.page <= sizes.length &&
      Math.abs(element.scrollTop - pinned.scrollTop) < 1
    ) {
      setCurrentPage(pinned.page);
      return;
    }
    jumped.current = null;
    const middle = element.scrollTop + element.clientHeight / 2;
    let page = 0;
    while (page + 1 < tops.length && tops[page + 1] <= middle) page += 1;
    setCurrentPage(page + 1);
  };

  /**
   * Shows `page` (1-based) from its top. It stays the current page until the view moves, even
   * when it is too close to the end of the document to reach the top.
   */
  const goToPage = (page: number) => {
    const element = container.current;
    const top = pageTops(sizes, scale)[page - 1];
    if (!element || top === undefined) return;
    // A link still being resolved must not move the view afterwards.
    navigation.current += 1;
    element.scrollTop = top - PADDING;
    jumped.current = { page, scrollTop: element.scrollTop };
    setCurrentPage(page);
  };

  const followLink = async (target: Destination) => {
    if (!doc) return;
    const request = ++navigation.current;
    try {
      const dest =
        typeof target === "string" ? await doc.getDestination(target) : target;
      if (!dest || !pdfjs.isValidExplicitDest(dest)) return;
      const [page, mode, left, top, , upper] = dest as ExplicitDestination;
      const index =
        typeof page === "number" ? page : await doc.getPageIndex(page);
      const targetPage = await doc.getPage(index + 1);
      const element = container.current;
      if (
        !element ||
        activeDoc.current !== doc ||
        request !== navigation.current
      ) {
        return;
      }
      const { sizes: currentSizes, scale: currentScale } = layout.current;
      const viewport = targetPage.getViewport({ scale: currentScale });
      let y: number | null | undefined;
      if (mode.name === "XYZ") y = top;
      if (mode.name === "FitH" || mode.name === "FitBH") y = left;
      if (mode.name === "FitR") y = upper;
      const offset = y == null ? 0 : viewport.convertToViewportPoint(0, y)[1];
      const pageTop = pageTops(currentSizes, currentScale)[index];
      if (pageTop !== undefined) {
        element.scrollTop =
          pageTop + Math.min(viewport.height, Math.max(0, offset)) - PADDING;
      }
    } catch {
      // A broken destination does not prevent reading the rest of the PDF.
    }
  };

  const viewer = (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border bg-background px-2 text-xs text-muted">
        {sizes.length > 0 ? (
          <NumberField
            label="Current page"
            title={`Go to page (1–${sizes.length})`}
            value={currentPage}
            min={1}
            max={sizes.length}
            step={1}
            unit={`/ ${sizes.length}`}
            onCommit={goToPage}
          />
        ) : (
          <span className="px-1">—</span>
        )}
        {sourcePath && (
          <span className="min-w-0 truncate px-1" title={sourcePath}>
            {sourcePath.split("/").at(-1)}
          </span>
        )}
        <span className="flex-1" />
        {loading && <LoaderCircle className="size-3.5 animate-spin" />}
        <IconButton
          label="Zoom out"
          title="Zoom out (Ctrl+Alt+−)"
          aria-keyshortcuts="Control+Alt+-"
          onClick={() => zoom(1 / 1.2)}
          disabled={!doc}
        >
          <ZoomOut className="size-4" />
        </IconButton>
        <NumberField
          label="PDF zoom percentage"
          value={zoomPercent}
          min={MIN_ZOOM}
          max={MAX_ZOOM}
          unit="%"
          disabled={!doc}
          onCommit={(percent) => {
            if (percent !== zoomPercent) captureAnchor();
            setFitWidth(false);
            setZoomPercent(percent);
          }}
        />
        <IconButton
          label="Zoom in"
          title="Zoom in (Ctrl+Alt+=)"
          aria-keyshortcuts="Control+Alt+="
          onClick={() => zoom(1.2)}
          disabled={!doc}
        >
          <ZoomIn className="size-4" />
        </IconButton>
        <IconButton
          label="Fit width"
          onClick={() => setFitWidth(true)}
          disabled={!doc}
          aria-pressed={fitWidth}
        >
          <ArrowLeftRight className="size-4" />
        </IconButton>
        {!expanded && (
          <IconButton
            ref={expandButton}
            label="Expand PDF"
            aria-haspopup="dialog"
            onClick={() => {
              captureAnchor();
              setExpanded(true);
            }}
            disabled={!doc}
          >
            <Maximize2 className="size-4" />
          </IconButton>
        )}
        {url && (
          <PageDownload
            pdfUrl={url}
            currentPage={currentPage}
            disabled={!doc}
          />
        )}
        {url && (
          <a
            href={url}
            download={downloadName}
            aria-label="Download PDF"
            title="Download PDF"
            className="inline-flex size-7 items-center justify-center rounded-md hover:bg-fill hover:text-foreground"
          >
            <Download className="size-4" />
          </a>
        )}
      </div>
      <div
        ref={container}
        onScroll={onScroll}
        className="scrollbar-visible relative min-h-0 flex-1 overflow-auto"
        style={{ padding: PADDING }}
      >
        {error && !doc && (
          <p className="text-sm text-danger">Cannot open the PDF: {error}</p>
        )}
        {!url && !error && (
          <p className="mt-16 text-center text-sm text-muted">
            Compile the project to see the PDF.
          </p>
        )}
        {doc && (
          <div className="mx-auto flex w-max flex-col" style={{ gap: GAP }}>
            {sizes.map((size, index) => (
              <PdfPage
                // Keyed by position so canvases survive a reload without flashing.
                // biome-ignore lint/suspicious/noArrayIndexKey: pages are positional.
                key={index}
                doc={doc}
                index={index}
                size={size}
                scale={scale}
                root={container}
                rects={
                  highlight?.rects.filter((r) => r.page === index + 1) ?? []
                }
                highlightNonce={highlight?.nonce ?? 0}
                onPoint={(point) =>
                  onInverseSearch?.(index + 1, point.x, point.y)
                }
                onRegion={(rect) => void capture(index, rect)}
                onLink={(destination) => void followLink(destination)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      {!expanded && viewer}
      <Modal
        viewport
        open={expanded}
        title="PDF preview"
        onClose={() => {
          captureAnchor();
          restoreFocus.current = true;
          setExpanded(false);
        }}
      >
        {expanded && viewer}
      </Modal>
    </>
  );
}

function PdfPage({
  doc,
  index,
  size,
  scale,
  root,
  rects,
  highlightNonce,
  onPoint,
  onRegion,
  onLink,
}: {
  doc: pdfjs.PDFDocumentProxy;
  index: number;
  size: Size;
  scale: number;
  root: React.RefObject<HTMLDivElement | null>;
  rects: PdfRect[];
  highlightNonce: number;
  /** A click, at a point in PDF points. */
  onPoint: (point: Point) => void;
  /** A region dragged with the mouse, in PDF points. */
  onRegion: (rect: Rect) => void;
  onLink: (destination: Destination) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  // The drag in progress, in CSS pixels from the page's corner.
  const drag = useRef<{
    start: Point;
    dragging: boolean;
    cancelled: boolean;
    stop: () => void;
  } | null>(null);
  // The click that ends a drag (or a cancelled one) is not a click.
  const ignoreClick = useRef(false);
  const [selection, setSelection] = useState<Rect | null>(null);
  const [pageLinks, setPageLinks] = useState<{
    doc: pdfjs.PDFDocumentProxy;
    links: PageLink[];
  } | null>(null);
  const links = pageLinks?.doc === doc ? pageLinks.links : [];

  const local = (event: { clientX: number; clientY: number }): Point => {
    const bounds = box.current?.getBoundingClientRect();
    return {
      x: event.clientX - (bounds?.left ?? 0),
      y: event.clientY - (bounds?.top ?? 0),
    };
  };

  const capturePointer = (event: PointerEvent<HTMLDivElement>) => {
    try {
      // Keep receiving the moves when the pointer leaves the page.
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // A pointer the browser does not track (scripted events): moves over the page only.
    }
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || event.pointerType === "touch") return;
    ignoreClick.current = false;
    // A link needs its own click. Capture only if it becomes a drag.
    if (!(event.target instanceof HTMLButtonElement)) capturePointer(event);
    // Esc cancels the drag; the page has no focus, so listen on the window.
    const onKey = (key: KeyboardEvent) => {
      const current = drag.current;
      if (key.key !== "Escape" || !current) return;
      key.preventDefault();
      current.cancelled = true;
      setSelection(null);
    };
    window.addEventListener("keydown", onKey, true);
    drag.current = {
      start: local(event),
      dragging: false,
      cancelled: false,
      stop: () => window.removeEventListener("keydown", onKey, true),
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.cancelled) return;
    const point = local(event);
    if (!current.dragging) {
      if (classifyGesture(current.start, point) === "click") return;
      current.dragging = true;
      capturePointer(event);
    }
    setSelection(clampRect(current.start, point, size, scale));
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    current.stop();
    setSelection(null);
    if (current.cancelled || current.dragging) ignoreClick.current = true;
    if (current.cancelled || !current.dragging) return;
    const rect = clampRect(current.start, local(event), size, scale);
    if (rect.width > 0 && rect.height > 0) onRegion(rect);
  };

  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    if (ignoreClick.current) {
      ignoreClick.current = false;
      return;
    }
    // The second click of a double-click: the first one already went to the source.
    if (event.detail > 1) return;
    const point = local(event);
    onPoint({ x: point.x / scale, y: point.y / scale });
  };

  useEffect(() => () => drag.current?.stop(), []);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      ([entry]) => setVisible(entry.isIntersecting),
      { root: root.current, rootMargin: "800px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [root]);

  useEffect(() => {
    if (!visible || pageLinks?.doc === doc) return;
    let cancelled = false;
    (async () => {
      const page = await doc.getPage(index + 1);
      const viewport = page.getViewport({ scale: 1 });
      const annotations = await page.getAnnotations({ intent: "display" });
      if (cancelled) return;
      const links: PageLink[] = [];
      for (const annotation of annotations) {
        if (
          annotation.annotationType !== pdfjs.AnnotationType.LINK ||
          !annotation.dest ||
          !annotation.rect
        )
          continue;
        const [x1, y1, x2, y2] = annotation.rect;
        const [left, top] = viewport.convertToViewportPoint(x1, y1);
        const [right, bottom] = viewport.convertToViewportPoint(x2, y2);
        links.push({
          id: annotation.id,
          destination: annotation.dest,
          rect: {
            x: Math.min(left, right),
            y: Math.min(top, bottom),
            width: Math.abs(right - left),
            height: Math.abs(bottom - top),
          },
        });
      }
      setPageLinks({ doc, links });
    })().catch(() => {
      // The PDF may have been replaced while reading its annotations.
    });
    return () => {
      cancelled = true;
    };
  }, [doc, index, pageLinks, visible]);

  useEffect(() => {
    const target = canvas.current;
    if (!visible || !target) return;
    let cancelled = false;
    let task: pdfjs.RenderTask | null = null;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    (async () => {
      const page = await doc.getPage(index + 1);
      if (cancelled) return;
      const viewport = page.getViewport({ scale: scale * pixelRatio });
      // Draw off-screen, then swap: the old image stays until the new one is ready.
      const offscreen = document.createElement("canvas");
      offscreen.width = Math.floor(viewport.width);
      offscreen.height = Math.floor(viewport.height);
      task = page.render({ canvas: offscreen, viewport });
      await task.promise;
      if (cancelled) return;
      target.width = offscreen.width;
      target.height = offscreen.height;
      target.getContext("2d")?.drawImage(offscreen, 0, 0);
    })().catch(() => {
      // Cancelled renders reject; nothing to do.
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, index, scale, visible]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: mouse-only shortcut; the editor offers the keyboard path.
    // biome-ignore lint/a11y/useKeyWithClickEvents: see above.
    <div
      ref={box}
      onClick={onClick}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      className="relative bg-white shadow-sm ring-1 ring-black/5 select-none"
      style={{ width: size.width * scale, height: size.height * scale }}
    >
      <canvas
        ref={canvas}
        className="absolute inset-0 size-full"
        aria-label={`Page ${index + 1}`}
      />
      {links.map(({ id, rect, destination }) => (
        <button
          key={id}
          type="button"
          aria-label="Go to linked PDF location"
          className="absolute cursor-pointer rounded-sm hover:bg-sky-500/10 focus-visible:outline-2 focus-visible:outline-sky-600"
          style={{
            left: rect.x * scale,
            top: rect.y * scale,
            width: rect.width * scale,
            height: rect.height * scale,
          }}
          onClick={(event) => {
            event.stopPropagation();
            if (!ignoreClick.current && event.detail <= 1) onLink(destination);
            ignoreClick.current = false;
          }}
        />
      ))}
      {rects.map((rect, i) => (
        <div
          // Restart the animation for every new search.
          // biome-ignore lint/suspicious/noArrayIndexKey: rects have no identity.
          key={`${highlightNonce}-${i}`}
          className="synctex-highlight pointer-events-none absolute rounded-sm bg-yellow-300/50 ring-1 ring-yellow-500/60"
          style={{
            left: rect.x * scale - 2,
            top: rect.y * scale - 2,
            width: rect.width * scale + 4,
            height: rect.height * scale + 4,
          }}
        />
      ))}
      {selection && (
        <div
          data-testid="pdf-selection"
          className="pointer-events-none absolute border border-dashed border-accent bg-accent/10"
          style={{
            left: selection.x * scale,
            top: selection.y * scale,
            width: selection.width * scale,
            height: selection.height * scale,
          }}
        />
      )}
    </div>
  );
}
