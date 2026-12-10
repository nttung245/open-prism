"use client";

import { Check } from "lucide-react";
import {
  type ComponentPropsWithRef,
  createContext,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

type TriggerProps = {
  ref: Ref<HTMLButtonElement>;
  onClick: () => void;
  "aria-haspopup": "menu";
  "aria-expanded": boolean;
  "aria-controls": string | undefined;
};

const MenuContext = createContext<{ close: (refocus?: boolean) => void }>({
  close: () => {},
});

const ITEMS = '[role^="menuitem"]:not([aria-disabled="true"])';

/**
 * A pop-up menu, as iOS shows from a button: rounded, on a blurred card, closed by Escape, a
 * click outside or choosing an item. Arrow keys move between items.
 *
 * It is drawn in a portal on `<body>`, so a panel that clips its content or a translucent tool
 * bar does not cut it off. `trigger` gets the props to spread on its button.
 */
export function Menu({
  label,
  trigger,
  align = "end",
  width = "w-60",
  children,
}: {
  label: string;
  trigger: (props: TriggerProps) => ReactNode;
  align?: "start" | "end";
  width?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<React.CSSProperties | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  const close = useCallback((refocus = true) => {
    setOpen(false);
    setPosition(null);
    if (refocus) button.current?.focus();
  }, []);

  // Place the menu under its button, or above it when there is no room below.
  useLayoutEffect(() => {
    if (!open || !button.current || !menu.current) return;
    const rect = button.current.getBoundingClientRect();
    const height = menu.current.offsetHeight;
    const gap = 6;
    const below = window.innerHeight - rect.bottom - gap - 8;
    const above = rect.top - gap - 8;
    const up = height > below && above > below;
    setPosition({
      position: "fixed",
      maxHeight: Math.max(120, up ? above : below),
      ...(up
        ? { bottom: window.innerHeight - rect.top + gap }
        : { top: rect.bottom + gap }),
      ...(align === "end"
        ? { right: Math.max(8, window.innerWidth - rect.right) }
        : { left: Math.max(8, rect.left) }),
    });
  }, [open, align]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (menu.current?.contains(target) || button.current?.contains(target))
        return;
      close(false);
    };
    const onResize = () => close(false);
    window.addEventListener("mousedown", outside);
    window.addEventListener("scroll", outside, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("mousedown", outside);
      window.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open, close]);

  // Focus the first item once the menu has its place.
  useEffect(() => {
    if (open && position)
      menu.current?.querySelector<HTMLElement>(ITEMS)?.focus();
  }, [open, position]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      menu.current?.querySelectorAll<HTMLElement>(ITEMS) ?? [],
    );
    const index = items.indexOf(document.activeElement as HTMLElement);
    const move = (to: number) =>
      items[(to + items.length) % items.length]?.focus();
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      move(index + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      move(index - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      move(0);
    } else if (event.key === "End") {
      event.preventDefault();
      move(items.length - 1);
    } else if (event.key === "Tab") {
      close(false);
    }
  };

  return (
    <MenuContext.Provider value={{ close }}>
      {trigger({
        ref: button,
        onClick: () => (open ? close(false) : setOpen(true)),
        "aria-haspopup": "menu",
        "aria-expanded": open,
        "aria-controls": open ? id : undefined,
      })}
      {open &&
        createPortal(
          <div
            ref={menu}
            id={id}
            role="menu"
            aria-label={label}
            tabIndex={-1}
            onKeyDown={onKeyDown}
            style={position ?? { position: "fixed", top: -9999, left: -9999 }}
            className={`animate-pop-in z-50 flex ${width} flex-col overflow-y-auto rounded-2xl bg-card/90 p-1.5 text-sm text-foreground shadow-popover backdrop-blur-xl backdrop-saturate-150 ${align === "start" ? "origin-top-left" : ""}`}
          >
            {children}
          </div>,
          document.body,
        )}
    </MenuContext.Provider>
  );
}

const ITEM =
  "flex w-full min-w-0 items-center gap-2.5 rounded-[10px] px-2.5 py-1.5 text-left outline-none transition-colors hover:bg-fill focus-visible:bg-fill aria-disabled:pointer-events-none aria-disabled:opacity-40";

function ItemBody({
  icon,
  children,
  description,
  trailing,
}: {
  icon?: ReactNode;
  children: ReactNode;
  description?: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <>
      {icon !== undefined && (
        <span
          aria-hidden="true"
          className="flex size-4 shrink-0 items-center justify-center text-current opacity-80 [&>svg]:size-4"
        >
          {icon}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{children}</span>
        {description && (
          <span aria-hidden="true" className="truncate text-xs text-muted">
            {description}
          </span>
        )}
      </span>
      {trailing}
    </>
  );
}

/** One action. A `href` makes it a link (for downloads); otherwise `onSelect` runs. */
export function MenuItem({
  icon,
  description,
  destructive = false,
  disabled = false,
  href,
  download,
  onSelect,
  children,
}: {
  icon?: ReactNode;
  description?: string;
  destructive?: boolean;
  disabled?: boolean;
  href?: string;
  download?: boolean | string;
  onSelect?: () => void;
  children: string;
}) {
  const { close } = useContext(MenuContext);
  const className = `${ITEM} ${destructive ? "text-danger" : ""}`;
  const shared = {
    role: "menuitem",
    tabIndex: -1,
    "aria-disabled": disabled || undefined,
    // The name stays the label alone; the description is read as a description.
    "aria-label": description ? children : undefined,
    "aria-description": description,
    className,
  } as const;
  const body = (
    <ItemBody icon={icon} description={description}>
      {children}
    </ItemBody>
  );
  if (href) {
    return (
      <a
        {...shared}
        href={href}
        download={download === true ? "" : download || undefined}
        onClick={() => close(false)}
      >
        {body}
      </a>
    );
  }
  return (
    <button
      {...shared}
      type="button"
      onClick={() => {
        if (disabled) return;
        close(false);
        onSelect?.();
      }}
    >
      {body}
    </button>
  );
}

/** An on/off item; the menu stays open so several can be changed. */
export function MenuCheckbox({
  checked,
  onChange,
  icon,
  description,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  icon?: ReactNode;
  description?: string;
  children: string;
}) {
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={checked}
      aria-label={description ? children : undefined}
      aria-description={description}
      tabIndex={-1}
      className={ITEM}
      onClick={() => onChange(!checked)}
    >
      <ItemBody
        icon={icon}
        description={description}
        trailing={
          <span
            aria-hidden="true"
            className={`relative h-5 w-8 shrink-0 rounded-full transition-colors ${checked ? "bg-success" : "bg-fill-strong"}`}
          >
            <span
              className={`absolute top-0.5 size-4 rounded-full bg-white shadow transition-[left] ${checked ? "left-3.5" : "left-0.5"}`}
            />
          </span>
        }
      >
        {children}
      </ItemBody>
    </button>
  );
}

/** One choice among several, marked with a check. */
export function MenuRadio({
  checked,
  onSelect,
  description,
  children,
}: {
  checked: boolean;
  onSelect: () => void;
  description?: string;
  children: string;
}) {
  const { close } = useContext(MenuContext);
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      aria-label={description ? children : undefined}
      aria-description={description}
      tabIndex={-1}
      className={ITEM}
      onClick={() => {
        close(false);
        onSelect();
      }}
    >
      <ItemBody
        icon={checked ? <Check className="text-accent" /> : <span />}
        description={description}
      >
        {children}
      </ItemBody>
    </button>
  );
}

export function MenuSeparator() {
  return <hr className="mx-2.5 my-1 border-0 border-t border-border" />;
}

/** A small heading over a group of items. */
export function MenuLabel({ children }: { children: ReactNode }) {
  return (
    <p className="px-2.5 pt-1.5 pb-1 text-xs font-medium text-muted">
      {children}
    </p>
  );
}

/** The trigger most menus use: a round icon button. */
export function MenuIconTrigger({
  label,
  children,
  className = "",
  ...props
}: Omit<ComponentPropsWithRef<"button">, "children"> & {
  label: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`inline-flex size-8 shrink-0 items-center justify-center rounded-full text-muted transition-colors hover:bg-fill hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent aria-expanded:bg-fill aria-expanded:text-foreground ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}
