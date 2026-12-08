import {
  closeSync, fchmodSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type InstallMode = "prompt" | "auto" | "off";
export type LspConfig = { installMode: InstallMode; warmup: boolean };
export const DEFAULT_CONFIG: LspConfig = { installMode: "prompt", warmup: true };

export function configDir(): string {
  return process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
}

function isInstallMode(value: unknown): value is InstallMode {
  return value === "prompt" || value === "auto" || value === "off";
}

function readConfig(path: string): Record<string, unknown> {
  let content: string;
  try {
    content = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  const value: unknown = JSON.parse(content);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("lsp.json must contain a JSON object");
  return value as Record<string, unknown>;
}

function normalizeConfig(value: Record<string, unknown>): LspConfig {
  return {
    installMode: isInstallMode(value.installMode) ? value.installMode : DEFAULT_CONFIG.installMode,
    warmup: typeof value.warmup === "boolean" ? value.warmup : DEFAULT_CONFIG.warmup,
  };
}

export function loadConfig(): LspConfig {
  try {
    return normalizeConfig(readConfig(join(configDir(), "lsp.json")));
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function resolveConfigPath(): string {
  const dir = configDir();
  mkdirSync(dir, { recursive: true });
  const path = join(realpathSync(dir), "lsp.json");
  try {
    return realpathSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    // A dangling link has no safe existing destination; never replace the link itself.
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error("Cannot update lsp.json: its symbolic-link target is missing.", { cause: error });
    }
    return path;
  }
}

function acquireConfigLock(path: string): number {
  const deadline = performance.now() + 1000;
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  while (true) {
    try {
      return openSync(path, "wx", 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (performance.now() >= deadline) {
        throw new Error(`LSP configuration is busy. Retry, or close all Pi instances before removing the stale lock at ${path}.`, { cause: error });
      }
      // Config setting setters are synchronous; cap contention wait rather than hanging the UI.
      Atomics.wait(sleeper, 0, 0, 20);
    }
  }
}

function syncConfigDirectory(dir: string): void {
  if (process.platform === "win32") return; // Node cannot open a Windows directory for fsync.
  const fd = openSync(dir, "r");
  try {
    fsyncSync(fd);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EINVAL" && code !== "ENOTSUP") throw error;
  } finally {
    closeSync(fd);
  }
}

export function saveConfig(next: Partial<LspConfig>): LspConfig {
  const path = resolveConfigPath();
  const lock = `${path}.lock`;
  // The lock file is also the replacement: rename commits and releases it atomically.
  const fd = acquireConfigLock(lock);
  let committed = false;
  try {
    let merged: LspConfig;
    try {
      const existing = statSync(path, { throwIfNoEntry: false });
      if (existing && !existing.isFile()) throw new Error("lsp.json must be a regular file");
      const raw = readConfig(path);
      const current = normalizeConfig(raw);
      merged = {
        installMode: isInstallMode(next.installMode) ? next.installMode : current.installMode,
        warmup: typeof next.warmup === "boolean" ? next.warmup : current.warmup,
      };
      if (existing && process.platform !== "win32") fchmodSync(fd, existing.mode & 0o777);
      writeFileSync(fd, `${JSON.stringify({ ...raw, ...merged }, null, 2)}\n`, "utf8");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(lock, path);
    committed = true;
    syncConfigDirectory(dirname(path));
    return merged;
  } finally {
    if (!committed) rmSync(lock, { force: true });
  }
}
