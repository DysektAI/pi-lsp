import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadConfig, saveConfig } from "../src/config.js";
import lspExtension from "../src/index.js";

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
    expect(loadConfig()).toEqual({ installMode: "prompt", warmup: true });
  });

  it("loads supported values", () => {
    isolate();
    writeFileSync(join(directory!, "lsp.json"), JSON.stringify({ installMode: "off", warmup: false }));
    expect(loadConfig()).toEqual({ installMode: "off", warmup: false });
  });

  it("falls back safely for malformed or unknown values", () => {
    isolate();
    writeFileSync(join(directory!, "lsp.json"), JSON.stringify({ installMode: "always", warmup: "yes" }));
    expect(loadConfig()).toEqual({ installMode: "prompt", warmup: true });
    writeFileSync(join(directory!, "lsp.json"), "not-json");
    expect(loadConfig()).toEqual({ installMode: "prompt", warmup: true });
  });

  it("persists partial updates via saveConfig and registers LSP settings into /config", () => {
    isolate();
    expect(saveConfig({ installMode: "auto" })).toEqual({ installMode: "auto", warmup: true });
    expect(saveConfig({ warmup: false })).toEqual({ installMode: "auto", warmup: false });
    expect(loadConfig()).toEqual({ installMode: "auto", warmup: false });

    const g = globalThis as typeof globalThis & { __piConfigSettings?: Map<string, any> };
    g.__piConfigSettings = new Map();
    lspExtension({
      on: () => {},
      registerTool: () => {},
      registerCommand: () => {},
    } as any);

    const install = g.__piConfigSettings.get("lsp-install-mode");
    const warmup = g.__piConfigSettings.get("lsp-warmup");
    const manager = g.__piConfigSettings.get("lsp-manager");
    expect(install?.group).toBe("LSP");
    expect(install?.get()).toBe("auto");
    install?.set("off");
    expect(loadConfig().installMode).toBe("off");
    expect(warmup?.group).toBe("LSP");
    expect(warmup?.get()).toBe("off");
    warmup?.set("on");
    expect(loadConfig().warmup).toBe(true);
    expect(manager?.kind).toBe("action");
    expect(manager?.portable).toBe(false);
  });
});
