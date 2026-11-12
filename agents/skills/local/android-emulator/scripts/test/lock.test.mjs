import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

// Keep the lock files out of /run/user, where a real emulator may be held.
const dir = mkdtempSync(join(tmpdir(), "emu-lock-test-"));

process.env.EMULATOR_LOCK_DIR = dir;

const { lockBusy, lockPaths, readOwner, runLocked, writeOwner } = await import("../lib/lock.mjs");

test.after(() => rmSync(dir, { recursive: true, force: true }));

async function waitFor(predicate, label, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(25);
  }

  assert.fail(`timed out waiting for ${label}`);
}

async function takeHold(slug, checkout) {
  const keeper = spawn("flock", ["--exclusive", "--close", lockPaths(slug).lock, "sleep", "30"], {
    stdio: "ignore",
  });

  await waitFor(() => lockBusy(slug), "the test keeper to take the lock");
  writeOwner(slug, {
    kind: "hold",
    checkout,
    pid: keeper.pid,
    what: "test hold",
    since: new Date(),
    idleMinutes: 20,
  });

  return keeper;
}

test("a locked command runs in-process inside the caller's own hold", async () => {
  const slug = `lock-test-${process.pid}`;
  const checkout = "/tmp/test-checkout";
  const { used } = lockPaths(slug);
  const keeper = await takeHold(slug, checkout);

  try {
    writeFileSync(used, "1");

    const delegated = runLocked(slug, checkout, "emulator snapshots", ["snapshots"]);

    assert.equal(delegated, false, "the command should run here, not in a flock child");
    assert.ok(Number(readFileSync(used, "utf8")) > 1, "the run refreshes the idle clock");

    const owner = readOwner(slug);

    assert.equal(owner?.kind, "hold", "the hold stays the owner");
    assert.equal(owner?.what, "test hold");
    assert.equal(owner?.pid, keeper.pid);
  } finally {
    keeper.kill("SIGKILL");
    await waitFor(() => !lockBusy(slug), "the test keeper to release the lock");
  }
});

test("a locked command actually runs inside the caller's own hold", async () => {
  const slug = `cli-test-${process.pid}`;
  const checkout = join(dir, "checkout");
  const configPath = join(dir, `${slug}.json`);
  const keeper = await takeHold(slug, checkout);

  mkdirSync(checkout);

  try {
    const env = {
      ...process.env,
      EMULATOR_HOME: join(dir, "home"),
      EMULATOR_CONFIG: configPath,
      EMULATOR_LOCK_DIR: dir,
    };

    delete env.EMULATOR_PROJECT;
    delete env.EMULATOR_LOCKED;

    // The command fails on the missing config, which proves it ran instead of exiting silently at the lock.
    const result = spawnSync(process.execPath, [join(import.meta.dirname, "..", "emulator.mjs"), "start"], {
      cwd: checkout,
      env,
      encoding: "utf8",
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /No emulator config/);
  } finally {
    keeper.kill("SIGKILL");
    await waitFor(() => !lockBusy(slug), "the test keeper to release the lock");
  }
});
