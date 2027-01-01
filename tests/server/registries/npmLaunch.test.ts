import assert from "node:assert/strict";
import { test } from "node:test";
import { npmLaunch } from "../../../src/server/registries/runtimeResources.ts";

const lookup = (platform: NodeJS.Platform, env: Record<string, string>, files: string[] = []) =>
  ({ platform, env, home: platform === "win32" ? "C:\\Users\\x" : "/home/x", isFile: (path: string) => files.includes(path) });

test("npm en macOS y Linux se lanza tal cual", () => {
  for (const platform of ["darwin", "linux"] as const)
    assert.deepEqual(npmLaunch(["install"], lookup(platform, { PATH: "/usr/bin" })), { command: "npm", args: ["install"] });
});

test("en Windows usa node.exe con npm-cli.js de la misma carpeta, nunca npm.cmd ni una shell", () => {
  const files = ["C:\\node\\npm.cmd", "C:\\node\\node.exe", "C:\\node\\node_modules\\npm\\bin\\npm-cli.js"];
  assert.deepEqual(npmLaunch(["install", "--ignore-scripts"], lookup("win32", { Path: "C:\\otra;C:\\node" }, files)),
    { command: "C:\\node\\node.exe", args: ["C:\\node\\node_modules\\npm\\bin\\npm-cli.js", "install", "--ignore-scripts"] });
});

test("en Windows falla con claridad si falta npm, node.exe o npm-cli.js", () => {
  for (const files of [[], ["C:\\node\\npm.cmd"], ["C:\\node\\npm.cmd", "C:\\node\\node.exe"]])
    assert.throws(() => npmLaunch(["install"], lookup("win32", { Path: "C:\\node" }, files)), /no se encontró npm/);
});
