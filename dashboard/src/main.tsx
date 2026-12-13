import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { newQueryClient } from "./api/queries.js";
import { connectToHub, LiveProvider } from "./live/live.js";
import { newRouter } from "./routes.js";
import "./styles/index.css";

const root = document.getElementById("root");
if (root === null) {
  throw new Error("dashboard: #root element is missing from index.html");
}

const queryClient = newQueryClient();
// The shell opens the stream when it renders (useStartLive): the public
// /oauth/result page renders outside it and reaches nothing.
const connection = connectToHub(queryClient);
const router = newRouter();

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <LiveProvider live={connection}>
        <RouterProvider router={router} />
      </LiveProvider>
    </QueryClientProvider>
  </StrictMode>,
);
