import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { DOWNLOADS_PINNED, TOOLS } from "./config.mjs";
import { log, run, startUnit, stopUnit, tryRun, unitRunning } from "./process.mjs";

// scrcpy mirrors the windowless emulator into a window on the agent-browser's headless sway; each window gets a sway
// output of its own, and VNC shows one output at a time. Without the agent-browser the emulator still runs headless.

const AGENT_BROWSER_ENV = join(homedir(), ".local", "state", "agent-browser", "env");

export function parseWindowList(list, title) {
  for (const line of list.split("\n")) {
    const match = /^(\S+)( \[vnc\])? \d+x\d+: (.*)$/.exec(line.trim());

    if (match?.[3].split(" | ").includes(title)) return { output: match[1], onVnc: match[2] !== undefined };
  }

  return undefined;
}

function swayEnv() {
  if (!existsSync(AGENT_BROWSER_ENV)) return undefined;
  const env = Object.fromEntries(
    readFileSync(AGENT_BROWSER_ENV, "utf8")
      .split("\n")
      .map((line) => /^([A-Z_]+)=(.*)$/.exec(line.trim()))
      .filter((match) => match !== null)
      .map((match) => [match[1], match[2]]),
  );

  return env.WAYLAND_DISPLAY && env.SWAYSOCK ? env : undefined;
}

export function displayAvailable() {
  return existsSync(join(DOWNLOADS_PINNED.scrcpy.dir, "scrcpy")) && tryRun("agent-window", ["list"]) !== undefined;
}

export function displayRunning(config) {
  return unitRunning(config.units.display);
}

export function startDisplay(config) {
  if (displayRunning(config)) return;

  if (!displayAvailable()) {
    log("No display to mirror to (needs the agent-browser's sway and scrcpy): the emulator runs headless");
    return;
  }

  const sway = swayEnv();

  if (sway === undefined) {
    log(`No sway environment at ${AGENT_BROWSER_ENV}: the emulator runs without a display`);
    return;
  }

  startUnit(
    config.units.display,
    [
      join(DOWNLOADS_PINNED.scrcpy.dir, "scrcpy"),
      `--serial=${config.serial}`,
      `--window-title=${config.windowTitle}`,
      "--no-audio",
    ],
    {
      WAYLAND_DISPLAY: sway.WAYLAND_DISPLAY,
      SWAYSOCK: sway.SWAYSOCK,
      XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.()}`,
      SDL_VIDEODRIVER: "wayland",
      // scrcpy ships its own adb; a second version restarts the shared adb server
      ADB: TOOLS.adb,
    },
    // scrcpy exits when its connection drops, as it does when a snapshot loads
    ["Restart=on-failure", "RestartSec=2"],
  );
}

export async function stopDisplay(config) {
  await stopUnit(config.units.display);
}

export function findDisplay(config) {
  const list = tryRun("agent-window", ["list"]);

  return list === undefined ? undefined : parseWindowList(list, config.windowTitle);
}

export async function waitForDisplay(config, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const display = findDisplay(config);

    if (display !== undefined) return display;
    if (!displayRunning(config)) return undefined;
    await sleep(500);
  }

  return undefined;
}

export function showOnVnc(output) {
  run("agent-window", ["show", output]);
}

// Loading a snapshot drops scrcpy's connection, so its window comes back on a new output and VNC falls back to the
// browser; this puts VNC back when it was showing the emulator.
export async function keepingVnc(config, action) {
  const before = findDisplay(config);
  const pidBefore = tryRun("systemctl", ["--user", "show", "--property=MainPID", "--value", config.units.display])?.trim();
  const result = await action();

  if (before?.onVnc !== true) return result;

  const started = Date.now();

  while (Date.now() - started < 15_000) {
    const pid = tryRun("systemctl", ["--user", "show", "--property=MainPID", "--value", config.units.display])?.trim();
    const display = findDisplay(config);

    if (display !== undefined && pid !== pidBefore) {
      if (!display.onVnc) showOnVnc(display.output);

      return result;
    }

    if (display?.onVnc === true && Date.now() - started > 5000) return result;
    await sleep(500);
  }

  return result;
}
