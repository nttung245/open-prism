import type { Metadata } from "next";
import "@fontsource-variable/inter";
import "./globals.css";
import { APPEARANCE_SCRIPT } from "@/lib/appearance";
import { Providers } from "./providers";

export const metadata: Metadata = {
  title: "Open Prism",
  description:
    "LaTeX editor with AI assistance that works with any LLM provider.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // The appearance script sets data-theme, data-accent and data-background before React runs.
    <html lang="en" className="h-full antialiased" suppressHydrationWarning>
      <head>
        <script
          // biome-ignore lint/security/noDangerouslySetInnerHtml: a fixed script, built from constants, that must run before the first paint.
          dangerouslySetInnerHTML={{ __html: APPEARANCE_SCRIPT }}
        />
      </head>
      <body className="flex h-full min-h-full flex-col">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
