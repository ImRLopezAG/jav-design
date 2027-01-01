import assert from "node:assert/strict";
import test from "node:test";
import { shutdownOwnedApp } from "../../../../scripts/bench/nightly-bun/exec.ts";
import type { NativeSampler, V7 } from "../../../../scripts/bench/nightly-bun/v7.ts";

test("no launch needs no cleanup, but an unidentified attempted launch retains ownership", async () => {
  const unavailable = new Proxy({}, { get() { throw new Error("must not inspect or signal ambiguous processes"); } });
  const v7 = unavailable as V7, sampler = unavailable as NativeSampler;
  assert.deepEqual(await shutdownOwnedApp(v7, sampler, undefined, new Map(), () => {}, false), []);
  const errors = await shutdownOwnedApp(v7, sampler, undefined, new Map(), () => {}, true);
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /^cierre:.*desconocido/);
});

test("identified app can confirm cleanup after its exact identity has disappeared", async () => {
  let samples = 0;
  const sampler = { tick: async () => { samples++; return { procs: [] }; } } as unknown as NativeSampler;
  const v7 = { platform: { mayTerminate: () => false } } as unknown as V7;
  const root = { pid: 123, startUs: 456, path: "/isolated/app" };
  assert.deepEqual(await shutdownOwnedApp(v7, sampler, root, new Map(), () => {}, true), []);
  assert.ok(samples >= 2, "cleanup checks the identified root after the initial sample");
});
