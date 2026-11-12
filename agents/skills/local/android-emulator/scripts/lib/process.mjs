import { spawnSync } from "node:child_process";
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export { sleep };

export function log(line) {
  console.error(`[emu] ${line}`);
}

export function shellQuote(value) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    env: options.env ?? process.env,
    input: options.input,
    cwd: options.cwd,
    maxBuffer: 64 * 1024 * 1024,
    stdio: options.inherit ? [options.input === undefined ? "ignore" : "pipe", "inherit", "inherit"] : undefined,
  });

  if (result.error) throw new Error(`${basename(command)}: ${result.error.message}`);

  if (result.status !== 0) {
    const output = `${result.stderr ?? ""}${result.stdout ?? ""}`.trim();
    throw new Error(
      `${basename(command)} ${args.join(" ")} failed (${result.status ?? result.signal})${output === "" ? "" : `: ${output}`}`,
    );
  }

  return result.stdout ?? "";
}

export function tryRun(command, args, options = {}) {
  try {
    return run(command, args, options);
  } catch {
    return undefined;
  }
}

export function commandExists(command) {
  return tryRun("sh", ["-c", `command -v ${command}`]) !== undefined;
}

// --- systemd user units -------------------------------------------------------
// The emulator and its scrcpy mirror outlive the CLI call that started them, and sd_notify-free transient units give
// that for free: logs in journalctl, state via systemctl, and no pidfile bookkeeping.

function unitState(unit) {
  return tryRun("systemctl", ["--user", "show", "--property=ActiveState", "--value", unit])?.trim() ?? "";
}

export function unitRunning(unit) {
  return ["active", "activating", "reloading", "deactivating"].includes(unitState(unit));
}

export function startUnit(unit, command, env, properties = []) {
  tryRun("systemctl", ["--user", "reset-failed", unit]);
  run("systemd-run", [
    "--user",
    `--unit=${unit}`,
    "--collect",
    "--quiet",
    ...properties.map((property) => `--property=${property}`),
    ...Object.entries(env).map(([key, value]) => `--setenv=${key}=${value}`),
    ...command,
  ]);
}

export async function stopUnit(unit, timeoutMs = 30_000) {
  if (!unitRunning(unit)) return;
  tryRun("systemctl", ["--user", "stop", unit]);

  if (!(await waitUnitStopped(unit, timeoutMs))) throw new Error(`${unit} did not stop`);
}

export async function waitUnitStopped(unit, timeoutMs) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (!unitRunning(unit)) return true;
    await sleep(500);
  }

  return false;
}
