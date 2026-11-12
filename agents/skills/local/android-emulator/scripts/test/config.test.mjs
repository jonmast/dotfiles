import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const sandbox = mkdtempSync(join(tmpdir(), "emu-config-test-"));

process.env.EMULATOR_HOME = join(sandbox, "home");
process.env.EMULATOR_LOCK_DIR = join(sandbox, "run");
delete process.env.EMULATOR_CONFIG;
delete process.env.EMULATOR_PROJECT;

const { project } = await import("../lib/config.mjs");

test.after(() => rmSync(sandbox, { recursive: true, force: true }));

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });

  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr.trim()}`);

  return result.stdout.trim();
}

function inDirectory(directory, run) {
  const previous = process.cwd();

  process.chdir(directory);

  try {
    return run();
  } finally {
    process.chdir(previous);
  }
}

test("a linked worktree uses the main worktree's project name", () => {
  const main = join(sandbox, "kitty-hawk-pos-app");
  const linked = join(sandbox, "khk-46");

  mkdirSync(main);
  git(main, "init", "-b", "main");
  git(main, "config", "user.email", "test@example.com");
  git(main, "config", "user.name", "Test");
  writeFileSync(join(main, "README.md"), "test\n");
  git(main, "add", "README.md");
  git(main, "commit", "-m", "init");
  git(main, "worktree", "add", "-b", "khk-46", linked);

  const { root, slug, configPath } = inDirectory(linked, () => project());

  assert.equal(slug, "kitty-hawk-pos-app");
  assert.equal(configPath, join(sandbox, "home", "projects", "kitty-hawk-pos-app.json"));
  assert.equal(realpathSync(root), realpathSync(linked), "the checkout root stays the hook's working directory");
});

test("EMULATOR_PROJECT overrides the project name", () => {
  process.env.EMULATOR_PROJECT = "another-project";

  try {
    assert.equal(inDirectory(sandbox, () => project().slug), "another-project");
  } finally {
    delete process.env.EMULATOR_PROJECT;
  }
});

test("a non-git directory falls back to its own name", () => {
  const plain = join(sandbox, "plain-dir");

  mkdirSync(plain);

  assert.equal(inDirectory(plain, () => project().slug), "plain-dir");
});
