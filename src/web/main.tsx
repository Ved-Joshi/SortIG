import React from "react";
import ReactDOM from "react-dom/client";
import "@/assets/app.css";
import { WebApp } from "@/web/WebApp";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <WebApp />
  </React.StrictMode>,
);
