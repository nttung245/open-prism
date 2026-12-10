"use client";

import { Check, Monitor, Moon, Sun } from "lucide-react";
import { Group, Row, Section } from "@/components/ui/group";
import { Segmented } from "@/components/ui/segmented";
import {
  ACCENTS,
  type Accent,
  BACKGROUNDS,
  type Background,
  type Theme,
} from "@/lib/appearance";
import { useAppearance } from "@/lib/use-appearance";

const THEME_OPTIONS = [
  { value: "system", label: "System", icon: <Monitor className="size-3.5" /> },
  { value: "light", label: "Light", icon: <Sun className="size-3.5" /> },
  { value: "dark", label: "Dark", icon: <Moon className="size-3.5" /> },
] as const satisfies ReadonlyArray<{
  value: Theme;
  label: string;
  icon: React.ReactNode;
}>;

const ACCENT_LABELS: Record<Accent, string> = {
  blue: "Blue",
  purple: "Purple",
  pink: "Pink",
  orange: "Orange",
  yellow: "Yellow",
  green: "Green",
  teal: "Teal",
  graphite: "Graphite",
};

const BACKGROUND_LABELS: Record<Background, string> = {
  neutral: "Neutral",
  accent: "Accent tint",
  warm: "Warm",
  cool: "Cool",
};

/** Light or dark, the accent colour, and the background tint. Kept in this browser. */
export function AppearanceSection() {
  const [appearance, change] = useAppearance();
  return (
    <Section
      id="appearance"
      title="Appearance"
      description="Saved in this browser. The accent colors buttons, links and selections; the background sets the mood of every page, light or dark."
    >
      <Group>
        <Row title="Theme">
          <Segmented
            label="Theme"
            value={appearance.theme}
            options={THEME_OPTIONS}
            onChange={(theme) => change({ theme })}
            className="w-full min-w-64 sm:w-auto"
          />
        </Row>
        <Row title="Accent color" detail={ACCENT_LABELS[appearance.accent]}>
          <fieldset className="flex flex-wrap gap-2">
            <legend className="sr-only">Accent color</legend>
            {ACCENTS.map((accent) => (
              <Swatch
                key={accent}
                name="accent"
                label={ACCENT_LABELS[accent]}
                checked={appearance.accent === accent}
                onChange={() => change({ accent })}
                // The attribute gives the swatch that accent's own colours.
                data-accent={accent}
                className="bg-accent"
              />
            ))}
          </fieldset>
        </Row>
        <Row
          title="Background"
          detail={BACKGROUND_LABELS[appearance.background]}
        >
          <fieldset className="flex flex-wrap gap-2">
            <legend className="sr-only">Background</legend>
            {BACKGROUNDS.map((background) => (
              <Swatch
                key={background}
                name="background"
                label={BACKGROUND_LABELS[background]}
                checked={appearance.background === background}
                onChange={() => change({ background })}
                data-background={background}
                className="swatch-background ring-1 ring-border ring-inset"
              />
            ))}
          </fieldset>
        </Row>
      </Group>
    </Section>
  );
}

function Swatch({
  name,
  label,
  checked,
  onChange,
  className,
  ...data
}: {
  name: string;
  label: string;
  checked: boolean;
  onChange: () => void;
  className: string;
  "data-accent"?: string;
  "data-background"?: string;
}) {
  return (
    <label title={label} className="relative cursor-pointer">
      <input
        type="radio"
        name={name}
        checked={checked}
        onChange={onChange}
        aria-label={label}
        className="peer sr-only"
      />
      <span
        {...data}
        aria-hidden="true"
        className={`flex size-7 items-center justify-center rounded-full transition-[box-shadow,transform] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent hover:scale-105 ${checked ? "shadow-[0_0_0_2px_var(--card),0_0_0_4px_var(--accent)]" : ""} ${className}`}
      >
        {checked && (
          <Check
            className={`size-3.5 ${name === "accent" ? "text-on-accent" : "text-foreground"}`}
            strokeWidth={3}
          />
        )}
      </span>
    </label>
  );
}
