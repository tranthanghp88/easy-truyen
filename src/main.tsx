import {StrictMode} from "react";
import {createRoot} from "react-dom/client";
import {BrowserRouter} from "react-router-dom";
import App from "./App";
import "./styles/globals.css";
import "./styles/production.css";

import { progressStorage } from "./services/storage";
import { applyTheme } from "./themes/registry";

// Initialize active theme tokens
applyTheme(progressStorage.getThemeId());

createRoot(document.getElementById("root")!).render(<StrictMode><BrowserRouter><App/></BrowserRouter></StrictMode>);
