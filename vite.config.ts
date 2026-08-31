import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { execSync } from "child_process";
import fs from "fs";

// Get app version
const packageJson = JSON.parse(fs.readFileSync("./package.json", "utf-8"));
const appVersion = packageJson.version;

// Get commit hash with CI environment variables and Git command fallback
let commitHash = process.env.NOVEL_READER_COMMIT_HASH || "unknown";
if (commitHash === "unknown") {
  try {
    commitHash = execSync("git rev-parse --short HEAD").toString().trim();
  } catch (e) {
    // Git command not available or not inside git repository
  }
}

// Get build time with SOURCE_DATE_EPOCH / NOVEL_READER_BUILD_TIME / current time
let buildTime = "";
if (process.env.SOURCE_DATE_EPOCH) {
  buildTime = new Date(parseInt(process.env.SOURCE_DATE_EPOCH, 10) * 1000).toISOString();
} else if (process.env.NOVEL_READER_BUILD_TIME) {
  buildTime = process.env.NOVEL_READER_BUILD_TIME;
} else {
  buildTime = new Date().toISOString();
}

export default defineConfig({
  plugins: [react()],
  server: {
  port: 3005,
  proxy: {
    "/api/publisher": {
      target: "http://127.0.0.1:3006",
      changeOrigin: true
    },
    "/novels": {
      target: "http://127.0.0.1:3001",
      changeOrigin: true,
      rewrite: (path) => path.replace(/^\/novels/, "")
    }
  }
},
  define: {
    "import.meta.env.VITE_APP_VERSION": JSON.stringify(appVersion),
    "import.meta.env.VITE_BUILD_TIME": JSON.stringify(buildTime),
    "import.meta.env.VITE_COMMIT_HASH": JSON.stringify(commitHash),
    "import.meta.env.VITE_SUPPORTED_NOVEL_SCHEMAS": JSON.stringify('["1.0.0"]')
  }
});
