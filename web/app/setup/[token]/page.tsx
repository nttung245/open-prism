import type { Metadata } from "next";
import { Suspense } from "react";
import { SetupForm } from "./setup-form";

export const metadata: Metadata = {
  title: "Set up your account · Open Prism",
  // The address holds a one-time token: never send it to another site.
  referrer: "no-referrer",
};

export default function SetupPage() {
  return (
    <main className="flex flex-1 items-center justify-center px-4 py-16">
      <div className="flex w-full max-w-sm flex-col gap-6 rounded-[28px] bg-card p-7 shadow-popover sm:p-8">
        <Suspense>
          <SetupForm />
        </Suspense>
      </div>
    </main>
  );
}
