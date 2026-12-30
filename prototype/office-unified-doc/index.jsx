import React from "react";
import { createRoot } from "react-dom/client";
import { View } from "react-native";
import { OfficeBoard } from "../../client/office-board";

const q = new URLSearchParams(location.search);
const action = JSON.parse(q.get("action") || "{}");
createRoot(document.getElementById("root")).render(
  <View style={{ flex: 1, backgroundColor: "transparent" }}>
    <OfficeBoard
      action={action}
      presenting
      playing
      leaderName="Leader"
      onReference={(t) => (window.__ref = t)}
      onClose={() => {}}
    />
  </View>
);
