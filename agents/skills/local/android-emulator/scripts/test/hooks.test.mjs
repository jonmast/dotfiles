import assert from "node:assert/strict";
import test from "node:test";

delete process.env.EMULATOR_PROJECT;

const { hookEnv } = await import("../lib/hooks.mjs");

test("hooks get the project root as EMULATOR_ROOT, not EMULATOR_PROJECT", () => {
  const config = { avd: { name: "demo" }, serial: "emulator-5580" };
  const env = hookEnv(config, "/home/work/src/app", "/home/work/.local/share/android-emulator/projects/app.json");

  assert.equal(env.EMULATOR_ROOT, "/home/work/src/app");
  assert.equal(env.EMULATOR_PROJECT, undefined, "EMULATOR_PROJECT keeps its project-name meaning");
  assert.equal(env.EMULATOR_CONFIG, "/home/work/.local/share/android-emulator/projects/app.json");
  assert.equal(env.EMULATOR_SERIAL, "emulator-5580");
});
