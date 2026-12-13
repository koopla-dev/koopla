import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { newQueryClient } from "./api/queries.js";
import { connectToHub, LiveProvider } from "./live/live.js";
import { takeInviteLink, watchInviteLink } from "./live/inviteLink.js";
import { redeemSignInLink, takeSignInLink } from "./live/signInLink.js";
import { newRouter } from "./routes.js";

/**
 * Starts the dashboard in root: the connection to the hub, the router and
 * the React tree. Returns a function that stops it all.
 *
 * The shell opens the stream when it renders (useStartLive): the public
 * /oauth/result page renders outside it and reaches nothing. With a sign-in
 * link, nothing renders until the link is redeemed, so the stream's first
 * attempt already has the session cookie.
 */
export function startDashboard(root: HTMLElement): () => void {
  // First of all: a sign-in link's secret leaves the URL before any request
  // or render could carry it (ADR-0036 §9).
  const link = takeSignInLink(window.location, window.history);
  // An invite's secret leaves the URL the same way, before the router reads
  // it (settings spec §5.1).
  takeInviteLink(window.location, window.history);
  const stopWatching = watchInviteLink(window);
  const queryClient = newQueryClient();
  const connection = connectToHub(queryClient);
  const router = newRouter();
  const reactRoot = createRoot(root);
  let stopped = false;
  const render = (): void => {
    if (stopped) return;
    reactRoot.render(
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <LiveProvider live={connection}>
            <RouterProvider router={router} />
          </LiveProvider>
        </QueryClientProvider>
      </StrictMode>,
    );
  };
  if (link === undefined) render();
  else void redeemSignInLink(connection, link).then(render);
  return () => {
    stopped = true;
    reactRoot.unmount();
    stopWatching();
    connection.stop();
  };
}
