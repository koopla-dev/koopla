import { startDashboard } from "./start.js";
import "./styles/index.css";

const root = document.getElementById("root");
if (root === null) {
  throw new Error("dashboard: #root element is missing from index.html");
}

startDashboard(root);
