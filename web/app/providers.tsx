"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Suspense, useState } from "react";
import { AlertHost } from "@/components/ui/alert";
import { NavigationTracker } from "@/components/ui/back-button";
import { UpdateNotice } from "@/components/ui/update-notice";

export function Providers({ children }: { children: React.ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: 10_000, retry: 1, refetchOnWindowFocus: false },
        },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <Suspense fallback={null}>
        <NavigationTracker />
      </Suspense>
      {children}
      <UpdateNotice />
      <AlertHost />
    </QueryClientProvider>
  );
}
