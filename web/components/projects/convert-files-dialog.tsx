"use client";

import { ChevronDown, ChevronUp, Download, LoaderCircle } from "lucide-react";
import { type SubmitEvent, useEffect, useRef, useState } from "react";
import { Button, IconButton } from "@/components/ui/button";
import { Field, INPUT } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { apiFetch, errorMessage } from "@/lib/api/client";
import { fileNameFromDisposition, saveBlob } from "@/lib/pdf/download";

const MAX_UPLOAD = 25 * 1024 * 1024;
const MAX_IMAGES = 20;

const FORMATS = {
  "pdf-to-word": {
    label: "PDF to Word (.docx)",
    accept: ".pdf",
    output: "converted.docx",
    hint: "Extracts editable text. Images and page layout are omitted. Scans require OCR first.",
  },
  "word-to-pdf": {
    label: "Word (.doc, .docx) to PDF",
    accept: ".doc,.docx",
    output: "converted.pdf",
    hint: "",
  },
  "images-to-pdf": {
    label: "JPG / PNG to PDF",
    accept: ".jpg,.jpeg,.png",
    output: "images.pdf",
    hint: "Combine up to 20 images, one image per page. Use the arrows to set page order.",
  },
  "pdf-to-text": {
    label: "PDF to text (.txt)",
    accept: ".pdf",
    output: "converted.txt",
    hint: "Extracts selectable text. Scans require OCR first.",
  },
};

type Format = keyof typeof FORMATS;
type Selection = { file: File; id: number };

export function ConvertFilesDialog({ onClose }: { onClose: () => void }) {
  const [format, setFormat] = useState<Format>("pdf-to-word");
  const [files, setFiles] = useState<Selection[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const settings = FORMATS[format];
  const multiple = format === "images-to-pdf";
  const validation =
    files.length > MAX_IMAGES
      ? "Choose up to 20 JPG or PNG images."
      : files.reduce((size, { file }) => size + file.size, 0) > MAX_UPLOAD
        ? "Choose files with a combined size of 25 MiB or less."
        : null;

  useEffect(() => () => request.current?.abort(), []);

  const close = () => {
    request.current?.abort();
    onClose();
  };

  const moveImage = (from: number, to: number) => {
    setFiles((previous) => {
      const next = [...previous];
      [next[from], next[to]] = [next[to], next[from]];
      return next;
    });
  };

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (request.current || files.length === 0 || validation) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    const body = new FormData();
    for (const { file } of files) body.append("file", file);
    try {
      const response = await apiFetch(`/api/conversions/${format}`, {
        method: "POST",
        body,
        signal: controller.signal,
      });
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      const downloadName =
        fileNameFromDisposition(response.headers.get("content-disposition")) ??
        settings.output;
      saveBlob(blob, downloadName);
      onClose();
    } catch (problem) {
      if (!controller.signal.aborted) setError(errorMessage(problem));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  return (
    <Modal title="Convert files" open onClose={close}>
      <form className="flex flex-col gap-4" onSubmit={submit} aria-busy={busy}>
        <Field label="Conversion" hint={settings.hint}>
          {(id) => (
            <select
              id={id}
              className={INPUT}
              value={format}
              disabled={busy}
              onChange={(event) => {
                setFormat(event.target.value as Format);
                setFiles([]);
                setError(null);
              }}
            >
              {Object.entries(FORMATS).map(([value, { label }]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label={multiple ? "Images" : "File"} hint="Up to 25 MiB total.">
          {(id) => (
            <input
              key={format}
              id={id}
              type="file"
              accept={settings.accept}
              multiple={multiple}
              disabled={busy}
              className="min-w-0 text-sm text-muted file:mr-3 file:h-8 file:rounded-full file:border-0 file:bg-fill file:px-3.5 file:text-sm file:font-medium file:text-foreground hover:file:bg-fill-strong disabled:opacity-50"
              onChange={(event) => {
                setFiles(
                  Array.from(event.target.files ?? [], (file, id) => ({
                    file,
                    id,
                  })),
                );
                setError(null);
              }}
            />
          )}
        </Field>
        {multiple && files.length > 0 && files.length <= MAX_IMAGES && (
          <ol
            aria-label="PDF page order"
            className="max-h-44 overflow-y-auto rounded-xl bg-fill/65 p-1.5"
          >
            {files.map(({ file, id }, index) => (
              <li key={id} className="flex items-center gap-2 px-2 text-sm">
                <span className="shrink-0 text-xs text-muted">
                  {index + 1}.
                </span>
                <span className="min-w-0 flex-1 truncate" title={file.name}>
                  {file.name}
                </span>
                <IconButton
                  label={`Move ${file.name} up`}
                  disabled={busy || index === 0}
                  onClick={() => moveImage(index, index - 1)}
                >
                  <ChevronUp className="size-4" />
                </IconButton>
                <IconButton
                  label={`Move ${file.name} down`}
                  disabled={busy || index === files.length - 1}
                  onClick={() => moveImage(index, index + 1)}
                >
                  <ChevronDown className="size-4" />
                </IconButton>
              </li>
            ))}
          </ol>
        )}
        {(validation ?? error) && (
          <p role="alert" className="text-sm text-danger">
            {validation ?? error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button onClick={close}>Cancel</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={busy || files.length === 0 || validation !== null}
          >
            {busy ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <Download className="size-4" />
            )}
            {busy ? "Converting…" : "Convert and download"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
