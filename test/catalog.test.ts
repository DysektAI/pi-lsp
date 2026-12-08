import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SERVERS, serverForExtension } from "../src/catalog.ts";
import { selectResolvedCommand } from "../src/index.ts";
import { resolvePrerequisite, windowsNpmInvocation } from "../src/installer.ts";

describe("server catalog", () => {
  it("ships first-class C#/.NET support", () => {
    const server = serverForExtension("src/App/Service.cs");
    assert.ok(server);
    assert.equal(server.key, "csharp");
    assert.equal(server.cmd, "csharp-ls");
    assert.deepEqual(server.installer, { type: "dotnet", package: "csharp-ls", bin: "csharp-ls" });
  });

  it("routes the initial five language families", () => {
    assert.deepEqual(SERVERS.map((server) => server.key), ["typescript", "python", "rust", "go", "csharp", "json", "yaml"]);
    assert.equal(serverForExtension("app.tsx")?.key, "typescript");
    assert.equal(serverForExtension("app.py")?.key, "python");
    assert.equal(serverForExtension("main.rs")?.key, "rust");
    assert.equal(serverForExtension("main.go")?.key, "go");
    assert.equal(serverForExtension("settings.jsonc")?.key, "json");
    assert.equal(serverForExtension("workflow.yml")?.key, "yaml");
  });

  it("selects Windows-native shims", () => {
    const output = "C:\\npm\\pyright-langserver\r\nC:\\npm\\pyright-langserver.cmd\r\n";
    assert.equal(selectResolvedCommand(output, true), "C:\\npm\\pyright-langserver.cmd");
  });

  it("resolves native prerequisites without a shell", () => {
    const executable = resolvePrerequisite("node");
    assert.ok(executable);
    assert.match(executable.toLowerCase(), /node/);
  });

  it("launches npm's JavaScript CLI through Node on Windows without shell quoting", () => {
    assert.deepEqual(windowsNpmInvocation(
      ["install", "--prefix", "C:\\Users\\A User\\lsp", "typescript"],
      "C:\\Program Files\\nodejs\\node.exe",
      "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js",
    ), {
      command: "C:\\Program Files\\nodejs\\node.exe",
      args: [
        "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js",
        "install", "--prefix", "C:\\Users\\A User\\lsp", "typescript",
      ],
    });
  });
});
