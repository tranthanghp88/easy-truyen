import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const workspace = path.resolve(import.meta.dirname, "..");
const npmCli = process.env.npm_execpath;
const supabaseCli = path.join(workspace, "node_modules", "supabase", "dist", "supabase.js");

function invocation(command, args) {
  if (command === "npm") {
    if (!npmCli) throw new Error("npm_execpath is missing; run this verification through npm");
    return { command: process.execPath, args: [npmCli, ...args] };
  }
  if (command === "npx" && args[0] === "supabase") {
    return { command: process.execPath, args: [supabaseCli, ...args.slice(1)] };
  }
  return { command, args };
}

function execute(command, args, options = {}) {
  const resolved = invocation(command, args);
  return spawnSync(resolved.command, resolved.args, {
    cwd: workspace,
    env: options.env ?? process.env,
    encoding: options.capture ? "utf8" : undefined,
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
    shell: false,
  });
}

function runGate(label, command, args, env) {
  console.log(`\n[6B.5E] ${label}`);
  const result = execute(command, args, { env });
  if (result.error || result.status !== 0) {
    throw new Error(`${label} failed with exit code ${result.status ?? "unknown"}`);
  }
}

function readLocalSupabaseEnvironment() {
  const result = execute("npx", ["supabase", "status", "-o", "env"], { capture: true });
  if (result.error || result.status !== 0) {
    throw new Error("Supabase Local is required for Phase 6B.5E acceptance");
  }
  const values = {};
  for (const line of String(result.stdout).split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)="(.*)"$/);
    if (match) values[match[1]] = match[2];
  }
  const apiUrl = values.API_URL;
  const publishableKey = values.PUBLISHABLE_KEY || values.ANON_KEY;
  const databaseUrl = values.DB_URL;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(apiUrl || "")) {
    throw new Error("Phase 6B.5E only accepts a local Supabase API URL");
  }
  if (!publishableKey || publishableKey.length < 20) {
    throw new Error("Supabase Local publishable/anon key is unavailable");
  }
  if (!/^postgresql:\/\/[^@]+@127\.0\.0\.1:\d+\//.test(databaseUrl || "")) {
    throw new Error("Phase 6B.5E only accepts a local PostgreSQL URL");
  }
  return { apiUrl, publishableKey, databaseUrl };
}

function collectFiles(root) {
  const files = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const target = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...collectFiles(target));
    else if (/\.(?:js|css|html|json)$/i.test(entry.name)) files.push(target);
  }
  return files;
}

function scanProductionBundle() {
  const dist = path.join(workspace, "dist");
  if (!fs.existsSync(dist)) throw new Error("dist is missing after production build");
  const forbidden = [
    /__E2E_MODE__/,
    /__E2E_SYNC_TRANSPORT__/,
    /__MOCK_SUPABASE/,
    /fake-access-token/,
    /fake-refresh-token/,
    /SERVICE_ROLE_KEY/,
    // Supabase JS itself contains the literal prefix while detecting key types.
    // Only reject a value-shaped secret, not that defensive library check.
    /sb_secret_[A-Za-z0-9_-]{20,}/,
  ];
  const findings = [];
  for (const file of collectFiles(dist)) {
    const content = fs.readFileSync(file, "utf8");
    for (const pattern of forbidden) {
      if (pattern.test(content)) findings.push(`${path.relative(workspace, file)}: ${pattern}`);
    }
  }
  if (findings.length > 0) {
    throw new Error(`Production bundle contains forbidden test/secret markers:\n${findings.join("\n")}`);
  }
  console.log("[6B.5E] Production bundle scan PASS");
}

try {
  const local = readLocalSupabaseEnvironment();
  const acceptanceEnv = {
    ...process.env,
    VITE_SUPABASE_URL: local.apiUrl,
    VITE_SUPABASE_PUBLISHABLE_KEY: local.publishableKey,
    VITE_SUPABASE_ANON_KEY: local.publishableKey,
    DATABASE_URL: local.databaseUrl,
    REQUIRE_DATABASE_TESTS: "1",
    REQUIRE_REAL_SYNC_E2E: "1",
  };

  runGate("Unit contracts", "npm", ["run", "test:unit"], acceptanceEnv);
  runGate("pgTAP RLS/RPC contracts", "npm", ["run", "test:db"], acceptanceEnv);
  runGate("Real PostgreSQL concurrency", "npm", ["run", "test:concurrency:required"], acceptanceEnv);
  runGate("Real Supabase two-context convergence", "npm", ["run", "test:e2e:sync:real"], acceptanceEnv);
  runGate("Phase 1-6A Playwright regression", "npm", ["run", "test:e2e:regression"], acceptanceEnv);
  runGate("Publisher no-rebuild E2E", "npm", ["run", "test:e2e:publisher:no-rebuild"], acceptanceEnv);
  runGate("Publisher unit/integration", "npm", ["run", "test:publisher"], acceptanceEnv);
  runGate("ESLint", "npm", ["run", "lint"], acceptanceEnv);
  runGate("Production build", "npm", ["run", "build"], acceptanceEnv);
  runGate("Whitespace/error diff check", "git", ["diff", "--check"], acceptanceEnv);
  scanProductionBundle();
  console.log("\n[6B.5E] ALL REQUIRED GATES PASS");
} catch (error) {
  console.error(`\n[6B.5E] FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
