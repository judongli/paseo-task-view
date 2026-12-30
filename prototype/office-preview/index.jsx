import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { OfficeScreen } from "../../client/office-screen";

const colors = {
  surface0: "#fff", surface1: "#f4f5f3", surface2: "#e8eeed",
  foreground: "#202929", foregroundMuted: "#526466", border: "#dce3e1",
  accent: "#006c64", accentForeground: "#fff",
  statusDanger: "#b83a2d", statusSuccess: "#2d7a56", statusWarning: "#c6862c",
};
createRoot(document.getElementById("root")).render(
  <QueryClientProvider client={new QueryClient()}>
    <OfficeScreen
      navigation={{
        openWorkspace: ({ workspaceId }) => { document.body.dataset.workspace = workspaceId; },
        openAgent: ({ agentId }) => { document.body.dataset.agent = agentId; },
      }}
      theme={{ colors }}
      host={{ id: "preview" }}
      layout={{ compact: innerWidth < 920 }}
    />
  </QueryClientProvider>,
);
