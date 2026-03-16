import React from "react";
import ReactDOM from "react-dom/client";
import "@/assets/app.css";
import { SidePanelApp } from "@/sidepanel/SidePanelApp";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <SidePanelApp />
  </React.StrictMode>,
);
