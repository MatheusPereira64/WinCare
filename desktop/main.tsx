import { QueryClient } from "@tanstack/react-query";
import { RouterProvider, createHashHistory, createRouter } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";

import { routeTree } from "@/routeTree.gen";
import { hydrateStore } from "@/lib/wincare/store";
import "@/styles.css";

/**
 * Entrada da interface no app desktop (Tauri): a página vem embutida no exe,
 * então o roteador roda só no cliente, com histórico por hash (#/rota).
 */
const router = createRouter({
  routeTree,
  context: { queryClient: new QueryClient() },
  history: createHashHistory(),
  defaultPreloadStaleTime: 0,
  scrollRestoration: false,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

hydrateStore();

createRoot(document.getElementById("root")!).render(<RouterProvider router={router} />);
