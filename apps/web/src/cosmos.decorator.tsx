import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { useMemo } from "react";
import type { ReactNode } from "react";
import { IntlProvider } from "react-intl";
import en from "./locales/en.json";

function flattenMessages(tree: Record<string, unknown>, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(tree)) {
    const id = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") out[id] = value;
    else if (value && typeof value === "object" && !Array.isArray(value)) {
      Object.assign(out, flattenMessages(value as Record<string, unknown>, id));
    }
  }
  return out;
}

export default function CosmosDecorator({ children }: { children: ReactNode }) {
  const queryClient = useMemo(() => new QueryClient(), []);
  const router = useMemo(() => {
    const rootRoute = createRootRoute({ component: Outlet });
    const indexRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => <>{children}</>,
    });
    return createRouter({
      routeTree: rootRoute.addChildren([indexRoute]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
      context: { queryClient },
    });
  }, [children, queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      <IntlProvider locale="en" messages={flattenMessages(en)} onError={() => {}}>
        <RouterProvider router={router} />
      </IntlProvider>
    </QueryClientProvider>
  );
}
