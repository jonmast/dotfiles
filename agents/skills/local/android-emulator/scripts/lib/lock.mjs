import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { CLI } from "./config.mjs";
import { commandExists, log } from "./process.mjs";

// One emulator, one display and one app login exist per project, so only one agent drives it at a time. A `hold`
// keeps the lock across many commands; a single command takes it for its own lifetime. State lives in /run/user/<uid>
// (or /tmp) so it survives checkouts and worktrees.

export const DEFAULT_IDLE_MINUTES = 20;
const RELEASE_TIMEOUT_MS = 10_000;

// EMULATOR_LOCK_DIR moves the lock files off the runtime directory; the tests use a temp dir.
export function lockDir() {
  if (process.env.EMULATOR_LOCK_DIR) return process.env.EMULATOR_LOCK_DIR;

  const uid = process.getuid?.();

  if (uid !== undefined && existsSync(join("/run/user", String(uid)))) return join("/run/user", String(uid));

  return "/tmp";
}

export function lockPaths(slug) {
  const dir = lockDir();
  const base = join(dir, `emu-${slug}`);

  return { lock: `${base}.lock`, owner: `${base}.owner`, used: `${base}.used` };
}

const ALIVE = (pid) => {
  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
};

export function readOwner(slug) {
  try {
    const text = readFileSync(lockPaths(slug).owner, "utf8");
    const values = new Map();

    for (const line of text.split(/\r?\n/)) {
      const separator = line.indexOf("=");

      if (separator > 0) values.set(line.slice(0, separator), line.slice(separator + 1));
    }

    const pid = Number(values.get("pid"));
    const since = new Date(values.get("since") ?? "");

    if (!Number.isInteger(pid) || pid <= 0 || Number.isNaN(since.getTime())) return undefined;

    const idleMinutes = values.get("idleMinutes");

    return {
      kind: values.get("kind") === "hold" ? "hold" : "command",
      checkout: values.get("checkout") ?? "unknown",
      pid,
      what: values.get("what") ?? "",
      since,
      idleMinutes: idleMinutes === undefined ? undefined : Number(idleMinutes),
    };
  } catch {
    return undefined;
  }
}

export function writeOwner(slug, owner) {
  const lines = [
    `kind=${owner.kind}`,
    `checkout=${owner.checkout}`,
    `pid=${owner.pid}`,
    `what=${owner.what.replaceAll(/\r\n|[\r\n]/g, " ")}`,
    `since=${owner.since.toISOString()}`,
  ];

  if (owner.kind === "hold" && owner.idleMinutes !== undefined) lines.push(`idleMinutes=${owner.idleMinutes}`);

  writeFileSync(lockPaths(slug).owner, `${lines.join("\n")}\n`);
}

export function idleDeadline(slug, owner) {
  if (owner?.kind !== "hold") return undefined;

  try {
    return new Date(Number(readFileSync(lockPaths(slug).used, "utf8") || 0) + (owner.idleMinutes ?? DEFAULT_IDLE_MINUTES) * 60_000);
  } catch {
    return undefined;
  }
}

export function touchUsed(slug) {
  const { used } = lockPaths(slug);

  writeFileSync(used, String(Date.now()));
}

// flock -n tells us whether someone holds it without blocking; the blocking form is what waits.
export function lockBusy(slug) {
  const result = spawnSync("flock", ["--exclusive", "--nonblock", lockPaths(slug).lock, "true"], { stdio: "ignore" });

  return result.status === 1;
}

export function describeOwner(slug, owner) {
  if (owner === undefined) return "holder unknown";

  const who = `${owner.checkout} for "${owner.what}" since ${clock(owner.since)}`;

  if (owner.kind !== "hold") return `command by ${who}`;

  const until = idleDeadline(slug, owner);
  const ends = until === undefined ? "" : `, ends by ${clock(until)}`;

  return `hold by ${who} (${owner.idleMinutes ?? DEFAULT_IDLE_MINUTES} idle minutes${ends})`;
}

export function lockStatus(slug, checkout) {
  if (!lockBusy(slug)) return { state: "free" };

  const owner = readOwner(slug);
  const mine = owner !== undefined && owner.kind === "hold" && owner.checkout === checkout && ALIVE(owner.pid);

  return { state: "held", mine, owner };
}

// Commands that drive the emulator take the lock. The child of flock re-execs this CLI with EMULATOR_LOCKED=1 and
// records who holds it, so every command in this process tree is inside the lock. Returns true when a flock child ran
// the command; false means this checkout already holds it and the caller should run the command itself.
export function runLocked(slug, checkout, what, argv) {
  if (!commandExists("flock")) throw new Error("flock is not installed (util-linux)");

  const status = lockStatus(slug, checkout);

  if (status.mine) {
    touchUsed(slug);
    // A command can outlast the hold's idle minutes; keep the hold in use until this process exits.
    setInterval(() => touchUsed(slug), 30_000).unref();

    return false;
  }

  if (status.state === "held") log(`Waiting for the emulator lock: ${describeOwner(slug, status.owner)}`);

  const result = spawnSync(
    "flock",
    ["--exclusive", lockPaths(slug).lock, process.execPath, CLI, ...argv],
    { stdio: "inherit", env: { ...process.env, EMULATOR_LOCKED: "1", EMULATOR_LOCK_WHAT: what } },
  );

  process.exitCode = result.status ?? 1;

  return true;
}

// The child of flock records who holds it for the length of one command, so `status` from another checkout names the
// command instead of "holder unknown".
export function beginCommand(slug, checkout, what) {
  const status = lockStatus(slug, checkout);

  if (status.mine) return;

  writeOwner(slug, { kind: "command", checkout, pid: process.pid, what, since: new Date() });
  touchUsed(slug);
}

export function endCommand(slug) {
  const owner = readOwner(slug);

  if (owner?.pid !== process.pid) return;

  try {
    unlinkSync(lockPaths(slug).owner);
  } catch {
    // already removed
  }
}

export async function hold(slug, checkout, what, idleMinutes) {
  const status = lockStatus(slug, checkout);

  if (status.mine) {
    const owner = { ...status.owner, what, idleMinutes };

    writeOwner(slug, owner);
    touchUsed(slug);
    log(`Extended this checkout's hold for "${what}" (${idleMinutes} idle minutes; emulator release ends it).`);

    return;
  }

  const spawnedAt = Date.now();
  const keeper = spawn(
    "flock",
    ["--exclusive", lockPaths(slug).lock, process.execPath, CLI, "__keep-hold"],
    {
      detached: true,
      stdio: ["ignore", "ignore", "ignore"],
      cwd: checkout,
      env: {
        ...process.env,
        EMULATOR_LOCKED: "1",
        EMULATOR_KEEPER_PID: "",
        EMULATOR_HOLD: what,
        EMULATOR_HOLD_MINUTES: String(idleMinutes),
      },
    },
  );

  keeper.unref();

  const deadline = Date.now() + 6 * 60 * 60_000;
  let announced = false;

  while (Date.now() < deadline) {
    const owner = readOwner(slug);

    if (owner?.kind === "hold" && owner.checkout === checkout && owner.since.getTime() >= spawnedAt - 1000) {
      log(`Holding the emulator for "${what}" (pid ${owner.pid}); release with \`emulator release\`.`);
      log(`The hold ends after ${idleMinutes} minutes without an emulator command.`);

      return;
    }

    const current = readOwner(slug);

    if (!announced && current !== undefined) {
      log(`Waiting for the emulator lock: ${describeOwner(slug, current)}`);
      announced = true;
    }

    await sleep(500);
  }

  throw new Error("Timed out waiting for the emulator lock");
}

export async function release(slug, checkout) {
  const status = lockStatus(slug, checkout);

  if (!status.mine) {
    log(
      status.state === "free"
        ? "There is no hold to release."
        : `This checkout has no hold; ${describeOwner(slug, status.owner)}.`,
    );

    return;
  }

  try {
    process.kill(status.owner.pid, "SIGTERM");
  } catch (error) {
    if (error?.code !== "ESRCH") throw error;
  }

  const deadline = Date.now() + RELEASE_TIMEOUT_MS;

  while (Date.now() < deadline) {
    if (!lockBusy(slug)) {
      log("Released the emulator.");

      return;
    }

    await sleep(100);
  }

  log("The hold's keeper did not stop; it is still in place.");
}

// The keeper is flock's child: when it exits, flock exits, and the OS drops the lock.
export async function keepHold(slug, checkout) {
  const what = process.env.EMULATOR_HOLD || "walkthrough";
  const idleMinutes = Number(process.env.EMULATOR_HOLD_MINUTES || DEFAULT_IDLE_MINUTES);

  writeOwner(slug, { kind: "hold", checkout, pid: process.pid, what, since: new Date(), idleMinutes });
  touchUsed(slug);

  const stop = () => {
    const owner = readOwner(slug);

    if (owner?.pid === process.pid) {
      try {
        unlinkSync(lockPaths(slug).owner);
      } catch {
        // already gone
      }
    }

    process.exit(0);
  };

  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.once(signal, stop);

  for (;;) {
    const owner = readOwner(slug);

    if (owner?.pid !== process.pid) {
      stop();
    } else {
      const deadline = idleDeadline(slug, owner);

      if (deadline !== undefined && Date.now() >= deadline.getTime()) stop();
    }

    await sleep(2000);
  }
}

function clock(date) {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}
