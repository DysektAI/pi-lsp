import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { existsSync, lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadConfig, saveConfig } from "../src/config.ts";
import lspExtension from "../src/index.ts";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const original = process.env.PI_CODING_AGENT_DIR;
let directory: string | undefined;
afterEach(() => {
  if (directory) rmSync(directory, { recursive: true, force: true });
  directory = undefined;
  if (original === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = original;
});

function isolate() {
  directory = mkdtempSync(join(tmpdir(), "pi-lsp-config-"));
  process.env.PI_CODING_AGENT_DIR = directory;
}

describe("configuration", () => {
  it("uses consent-preserving defaults", () => {
    isolate();
    assert.deepEqual(loadConfig(), { installMode: "prompt", warmup: true });
  });

  it("loads supported values", () => {
    isolate();
    writeFileSync(join(directory!, "lsp.json"), JSON.stringify({ installMode: "off", warmup: false }));
    assert.deepEqual(loadConfig(), { installMode: "off", warmup: false });
  });

  it("falls back safely for malformed or unknown values", () => {
    isolate();
    writeFileSync(join(directory!, "lsp.json"), JSON.stringify({ installMode: "always", warmup: "yes" }));
    assert.deepEqual(loadConfig(), { installMode: "prompt", warmup: true });
    writeFileSync(join(directory!, "lsp.json"), "not-json");
    assert.deepEqual(loadConfig(), { installMode: "prompt", warmup: true });
  });
  it("persists partial updates without discarding other config keys", () => {
    isolate();
    const config = join(directory!, "lsp.json");
    writeFileSync(config, JSON.stringify({ other: "retained", installMode: "auto" }));
    assert.deepEqual(saveConfig({ warmup: false }), { installMode: "auto", warmup: false });
    assert.deepEqual(JSON.parse(readFileSync(config, "utf8")), { other: "retained", installMode: "auto", warmup: false });
    assert.equal(existsSync(`${config}.lock`), false);
  });

  it("does not replace malformed JSON with defaults", () => {
    isolate();
    const config = join(directory!, "lsp.json");
    writeFileSync(config, "{broken");
    assert.throws(() => saveConfig({ warmup: false }), SyntaxError);
    assert.equal(readFileSync(config, "utf8"), "{broken");
    assert.equal(existsSync(`${config}.lock`), false);
  });

  it("serializes partial updates in separate Pi processes", { timeout: 5000 }, async () => {
    isolate();
    const config = join(directory!, "lsp.json");
    const lock = `${config}.lock`;
    writeFileSync(lock, JSON.stringify({ installMode: "auto", warmup: true }), { flag: "wx" });
    const module = new URL("../src/config.ts", import.meta.url).href;
    const child = spawn(process.execPath, [
      "--experimental-strip-types", "--input-type=module", "-e",
      `import { saveConfig } from ${JSON.stringify(module)}; console.log("ready"); saveConfig({ warmup: false });`,
    ], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    const closed = once(child, "close");
    try {
      const [chunk] = await once(child.stdout!, "data");
      assert.match(String(chunk), /ready/);
      await delay(100);
      assert.equal(existsSync(config), false, "the second process must wait for the first to commit");
      renameSync(lock, config);
      assert.deepEqual(await closed, [0, null]);
      assert.deepEqual(loadConfig(), { installMode: "auto", warmup: false });
      assert.equal(existsSync(lock), false);
    } finally {
      if (child.exitCode === null) child.kill();
      await closed;
    }
  });

  it("reports a persistent lock without replacing the config or the lock", () => {
    isolate();
    const config = join(directory!, "lsp.json");
    const lock = `${config}.lock`;
    const original = JSON.stringify({ installMode: "auto", warmup: true });
    writeFileSync(config, original);
    writeFileSync(lock, "pending update");
    assert.throws(() => saveConfig({ warmup: false }), /LSP configuration is busy/);
    assert.equal(readFileSync(config, "utf8"), original);
    assert.equal(readFileSync(lock, "utf8"), "pending update");
  });

  it("preserves a symlink and updates only its target", (t) => {
    isolate();
    const config = join(directory!, "lsp.json");
    const target = join(directory!, "target.json");
    writeFileSync(target, JSON.stringify({ installMode: "auto" }), { mode: 0o640 });
    try {
      symlinkSync("target.json", config, "file");
    } catch (error) {
      if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM") {
        t.skip("Creating file symlinks requires Windows developer mode or elevated privileges");
        return;
      }
      throw error;
    }
    assert.deepEqual(saveConfig({ warmup: false }), { installMode: "auto", warmup: false });
    assert.equal(lstatSync(config).isSymbolicLink(), true);
    assert.deepEqual(JSON.parse(readFileSync(target, "utf8")), { installMode: "auto", warmup: false });
    if (process.platform !== "win32") assert.equal(statSync(target).mode & 0o777, 0o640);
  });

  it("exposes both settings and opens the manager via the /config registry", async () => {
    isolate();
    type Setting = { group: string; values: string[]; get: () => string; set: (value: string) => void; kind?: string; portable?: boolean; run?: (ctx: ExtensionContext) => Promise<void> };
    const g = globalThis as typeof globalThis & { __piConfigSettings?: Map<string, Setting> };
    const previous = g.__piConfigSettings;
    try {
      g.__piConfigSettings = new Map();
      lspExtension({ on: () => {}, registerTool: () => {}, registerCommand: () => {} } as unknown as ExtensionAPI);
      const install = g.__piConfigSettings.get("lsp-install-mode")!;
      const warmup = g.__piConfigSettings.get("lsp-warmup")!;
      const manager = g.__piConfigSettings.get("lsp-manager")!;
      assert.equal(install.group, "LSP");
      assert.equal(install.get(), "prompt");
      install.set("off");
      assert.equal(warmup.get(), "on");
      warmup.set("off");
      warmup.set("invalid");
      assert.deepEqual(loadConfig(), { installMode: "off", warmup: false });
      assert.equal(manager.kind, "action");
      assert.equal(manager.portable, false);
      assert.equal(manager.get(), "Use /lsp");
      assert.deepEqual(manager.values, [manager.get()]);
      manager.set(manager.get()); // Older menus cycle this single value without modifying configuration.
      assert.deepEqual(loadConfig(), { installMode: "off", warmup: false });
      let managerOpened = false;
      await manager.run!({
        cwd: directory,
        hasUI: true,
        ui: { select: async () => { managerOpened = true; return undefined; } },
      } as unknown as ExtensionContext);
      assert.equal(managerOpened, true);
    } finally {
      g.__piConfigSettings = previous;
    }
  });
});
