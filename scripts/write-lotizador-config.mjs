import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

function loadEnvFile(name) {
  const path = resolve(root, name);
  if (!existsSync(path)) return {};
  return parseEnv(readFileSync(path, "utf8"));
}

const lifecycle = process.env.npm_lifecycle_event || "";
const mode = lifecycle === "prebuild" || lifecycle === "build" ? "production" : "development";
const fromFiles = {};
for (const file of [".env", ".env.local", `.env.${mode}`, `.env.${mode}.local`]) {
  Object.assign(fromFiles, loadEnvFile(file));
}

function pick(name) {
  const fromProcess = process.env[name];
  if (fromProcess != null && String(fromProcess).trim() !== "") return String(fromProcess).trim();
  return String(fromFiles[name] || "").trim();
}

const config = {
  dataMode: pick("VITE_DATA_MODE") || "local",
  supabaseUrl: pick("VITE_SUPABASE_URL"),
  supabaseAnonKey: pick("VITE_SUPABASE_ANON_KEY"),
  projectSlug: pick("VITE_LOTIZADOR_PROJECT_SLUG") || "bosques-del-sol-ii",
  projectId: pick("VITE_LOTIZADOR_PROJECT_ID"),
};

const dest = resolve(root, "public/lotizador/config.js");
mkdirSync(dirname(dest), { recursive: true });
writeFileSync(dest, `window.LOTIZADOR_CONFIG = ${JSON.stringify(config, null, 2)};\n`);
