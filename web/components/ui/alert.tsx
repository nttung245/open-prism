"use client";

import {
  type ReactNode,
  type SubmitEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "./button";
import { INPUT } from "./field";

/**
 * In-app replacements for `window.confirm` and `window.prompt`: a small alert in the iOS style,
 * shown by `<AlertHost />` and answered through a promise. Requests wait their turn.
 */

type Common = {
  title: string;
  message?: ReactNode;
  /** The button that answers yes, such as "Delete" or "Rename". */
  confirmLabel?: string;
};

export type ConfirmOptions = Common & {
  /** Red confirm button, with Cancel focused first. */
  destructive?: boolean;
};

export type TextOptions = Common & {
  /** Names the text field for screen readers. */
  label: string;
  initial?: string;
  placeholder?: string;
  maxLength?: number;
  /** Whether an empty answer is accepted (it comes back as ""). */
  allowEmpty?: boolean;
};

type Request =
  | (ConfirmOptions & {
      kind: "confirm";
      id: number;
      resolve: (ok: boolean) => void;
    })
  | (TextOptions & {
      kind: "text";
      id: number;
      resolve: (value: string | null) => void;
    });

let queue: Request[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function update(next: Request[]) {
  queue = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Asks a yes-or-no question; `true` when confirmed. */
export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) =>
    update([...queue, { ...options, kind: "confirm", id: nextId++, resolve }]),
  );
}

/** Asks for a line of text, trimmed; `null` when cancelled. */
export function askText(options: TextOptions): Promise<string | null> {
  return new Promise((resolve) =>
    update([...queue, { ...options, kind: "text", id: nextId++, resolve }]),
  );
}

/** Shows the first waiting request. Mounted once, by the app's providers. */
export function AlertHost() {
  const current = useSyncExternalStore(
    subscribe,
    () => queue[0] ?? null,
    () => null,
  );
  return current ? <AlertDialog key={current.id} request={current} /> : null;
}

function AlertDialog({ request }: { request: Request }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const answered = useRef(false);
  const titleId = useId();
  const messageId = useId();
  const [value, setValue] = useState(
    request.kind === "text" ? (request.initial ?? "") : "",
  );

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (!element.open) element.showModal();
    // The text, Cancel before a destructive answer, or else the answer.
    if (field.current) field.current.select();
    else button.current?.focus();
    return () => {
      if (element.open) element.close();
    };
  }, []);

  const answer = (ok: boolean) => {
    if (answered.current) return;
    answered.current = true;
    if (request.kind === "confirm") request.resolve(ok);
    else request.resolve(ok ? value.trim() : null);
    dialog.current?.close();
    update(queue.filter((one) => one.id !== request.id));
  };

  const destructive = request.kind === "confirm" && request.destructive;
  const blocked =
    request.kind === "text" && !request.allowEmpty && !value.trim();

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      aria-describedby={request.message ? messageId : undefined}
      onCancel={(event) => {
        event.preventDefault();
        answer(false);
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-[22rem] rounded-[22px] bg-card text-foreground shadow-popover backdrop:bg-black/30 backdrop:backdrop-blur-[2px] open:animate-pop-in"
    >
      <form
        className="flex flex-col gap-4 p-5"
        onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
          event.preventDefault();
          if (!blocked) answer(true);
        }}
      >
        <div className="flex flex-col gap-1.5 px-1 text-center">
          <h2 id={titleId} className="text-[17px] font-semibold tracking-tight">
            {request.title}
          </h2>
          {request.message && (
            <div
              id={messageId}
              className="text-[13px] leading-relaxed whitespace-pre-line text-muted"
            >
              {request.message}
            </div>
          )}
        </div>
        {request.kind === "text" && (
          <input
            ref={field}
            aria-label={request.label}
            value={value}
            placeholder={request.placeholder}
            maxLength={request.maxLength}
            onChange={(event) => setValue(event.currentTarget.value)}
            className={INPUT}
          />
        )}
        <div className="grid grid-cols-2 gap-2">
          <Button
            ref={destructive ? button : undefined}
            variant="secondary"
            className="h-10 w-full"
            onClick={() => answer(false)}
          >
            Cancel
          </Button>
          <Button
            ref={destructive ? undefined : button}
            type="submit"
            variant={destructive ? "danger" : "primary"}
            className="h-10 w-full"
            disabled={blocked}
          >
            {request.confirmLabel ?? "OK"}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
