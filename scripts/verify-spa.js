import fs from "fs";
import path from "path";
import { exec } from "child_process";
import http from "http";

const distPath = path.resolve("dist");
const redirectsFile = path.join(distPath, "_redirects");
const vercelFile = path.resolve("vercel.json");

console.log("=== Running SPA Fallback Verification ===");

// 1. Verify dist/_redirects
if (!fs.existsSync(redirectsFile)) {
  console.error("❌ Error: dist/_redirects does not exist after build!");
  process.exit(1);
}
const redirectsContent = fs.readFileSync(redirectsFile, "utf-8").trim();
if (!redirectsContent.includes("/*") || !redirectsContent.includes("/index.html")) {
  console.error("❌ Error: dist/_redirects has incorrect content:", redirectsContent);
  process.exit(1);
}
console.log("✔ dist/_redirects verified successfully.");

// 2. Verify vercel.json at root
if (!fs.existsSync(vercelFile)) {
  console.error("❌ Error: vercel.json does not exist in project root!");
  process.exit(1);
}
try {
  const vercelContent = JSON.parse(fs.readFileSync(vercelFile, "utf-8"));
  const hasRewrite = vercelContent.rewrites?.some(r => r.source === "/(.*)" && r.destination === "/index.html");
  if (!hasRewrite) {
    console.error("❌ Error: vercel.json has incorrect rewrite rules!");
    process.exit(1);
  }
} catch (e) {
  console.error("❌ Error: vercel.json is not valid JSON:", e);
  process.exit(1);
}
console.log("✔ vercel.json verified successfully.");

// 3. Spin up preview server
const port = 3006;
console.log(`Starting preview server on port ${port}...`);
const previewProcess = exec(`npx vite preview --port ${port} --host 127.0.0.1`);

// Helper to make request
function makeRequest(urlPath) {
  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${port}${urlPath}`, (res) => {
      let data = "";
      res.on("data", chunk => { data += chunk; });
      res.on("end", () => {
        resolve({ statusCode: res.statusCode, headers: res.headers, data });
      });
    }).on("error", reject);
  });
}

// Wait for server to boot (poll for 200/404/ok response)
let retries = 15;
function checkServer() {
  return makeRequest("/")
    .then(() => true)
    .catch(() => {
      if (retries-- > 0) {
        return new Promise(r => setTimeout(r, 400)).then(checkServer);
      }
      throw new Error("Preview server failed to start within timeout.");
    });
}

checkServer()
  .then(async () => {
    console.log("Preview server is up. Verifying rewrite and asset responses...");

    // Verify Deep link fallback
    const deepResponse = await makeRequest("/truyen/nguoi-giu-nhung-vi-sao/chuong-1");
    if (deepResponse.statusCode !== 200 || !deepResponse.data.toLowerCase().includes("<!doctype html>")) {
      throw new Error(`Deep link rewrite failed. Status: ${deepResponse.statusCode}, Response format invalid.`);
    }
    console.log("✔ Deep link SPA fallback verified successfully.");

    // Verify Asset check: static asset is NOT rewritten to index.html
    const assetsDir = path.join(distPath, "assets");
    if (fs.existsSync(assetsDir)) {
      const files = fs.readdirSync(assetsDir);
      const jsFile = files.find(f => f.endsWith(".js"));
      if (jsFile) {
        const assetResponse = await makeRequest(`/assets/${jsFile}`);
        if (assetResponse.statusCode !== 200 || assetResponse.data.toLowerCase().includes("<!doctype html>")) {
          throw new Error(`Static asset was rewritten to index.html instead of returned directly! Asset path: /assets/${jsFile}`);
        }
        console.log(`✔ Static asset (/assets/${jsFile}) verified successfully.`);
      }
    }

    // Verify invalid route does not crash and gets index.html
    const invalidResponse = await makeRequest("/non-existent-route-random");
    if (invalidResponse.statusCode !== 200 || !invalidResponse.data.toLowerCase().includes("<!doctype html>")) {
      throw new Error("Invalid route fallback check failed.");
    }
    console.log("✔ Invalid route handles SPA fallback gracefully.");

    console.log("🎉 SPA Fallback Verification: ALL TESTS PASSED!");
    previewProcess.kill();
    process.exit(0);
  })
  .catch(err => {
    console.error("❌ Verification failed:", err.message);
    previewProcess.kill();
    process.exit(1);
  });
