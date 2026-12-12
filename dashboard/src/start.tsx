import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { newQueryClient } from "./api/queries.js";
import { connectToHub, LiveProvider } from "./live/live.js";
import { startConnection, takeSignInLink } from "./live/signInLink.js";
import { newRouter } from "./routes.js";

/**
 * Starts the dashboard in root: the connection to the hub, the router and
 * the React tree. Returns a function that stops it all.
 */
export function startDashboard(root: HTMLElement): () => void {
  // First of all: a sign-in link's secret leaves the URL before any request
  // or render could carry it (ADR-0033 §9).
  const link = takeSignInLink(window.location, window.history);
  const queryClient = newQueryClient();
  const connection = connectToHub(queryClient);
  void startConnection(connection, link);
  const router = newRouter();
  const reactRoot = createRoot(root);
  reactRoot.render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <LiveProvider live={connection}>
          <RouterProvider router={router} />
        </LiveProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
  return () => {
    reactRoot.unmount();
    connection.stop();
  };
}
