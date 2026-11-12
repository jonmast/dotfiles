#!/usr/bin/env node
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

import {
  adbShell,
  afterBoot,
  bootSnapshot,
  emulatorRunning,
  fillField,
  launchApp,
  loadSnapshot,
  packageInfo,
  packageInstalled,
  saveSnapshot,
  savedSnapshots,
  screen,
  screenshot,
  startEmulator,
  stopEmulator,
  tapNode,
  tapPoint,
  typeText,
} from "./lib/android.mjs";
import { HOME, initConfig, project, readConfig, SDK, TOOLS } from "./lib/config.mjs";
import { displayRunning, findDisplay, keepingVnc, showOnVnc, startDisplay, stopDisplay, waitForDisplay } from "./lib/display.mjs";
import { beginCommand, describeOwner, endCommand, hold, keepHold, lockStatus, release, runLocked, touchUsed } from "./lib/lock.mjs";
import { log, sleep, tryRun } from "./lib/process.mjs";
import { findNode, formatNode, toJson } from "./lib/ui.mjs";

// A shared Android emulator for one project: setup once, hold it, drive it, release it.
// See SKILL.md for the workflow and reference.md for every command and config field.

const [name, ...args] = process.argv.slice(2);
const { root, slug, configPath } = project();

if (name === "__keep-hold") {
  await keepHold(slug, root);
  process.exit(0);
}

function flag(args, key) {
  const index = args.indexOf(key);

  return index === -1 ? undefined : args[index + 1];
}

function has(args, key) {
  return args.includes(key);
}

function positional(args, ...valued) {
  return args.filter((arg, index) => !arg.startsWith("--") && !valued.includes(args[index - 1]));
}

function config() {
  return readConfig(configPath);
}

function usage() {
  return `usage: emulator <command> [args]

  init [--package <pkg>] [--apk <path|url>] [--name <name>] [--force]
  setup                       install the SDK, the AVD and the app; boot and save the base snapshot
  start | stop                boot from the ready (else base) snapshot / stop the emulator
  status                      config, lock, emulator, app, snapshots, display
  restore [name]              load a snapshot (default: ready) and put VNC back on it
  save [name]                 save the running emulator as a snapshot (default: ready)
  snapshots                   list snapshots
  configure                   run the configure hook, then save the ready snapshot
  show                        put the emulator on VNC for a human to watch or take over
  hold [--minutes N] "<why>"  hold the emulator across commands (default 20 idle minutes)
  release                     end this checkout's hold
  ui [regex] [--json]         list on-screen elements with tap coordinates
  wait <regex> [--timeout N]  wait until an element's text appears (default 60s)
  tap <x> <y>                 tap a point
  tap-text <regex>            tap the first visible element matching text
  type <text>                 type into the focused field
  fill "<label>" "<text>"...  fill text fields by their labels
  key <KEYCODE>               send a key event, e.g. KEYCODE_BACK
  launch [package]            launch the app (config app.package)
  open <url>                  open a URL (deeplinks: app links, exp://, etc.)
  shot [file]                 screenshot to a PNG file
  adb -- <args>               run adb against the emulator
  hook <name> [args]          run config.hooks.<name> in the project directory
`;
}

function appStatus(c) {
  if (c.app.package === undefined) return "App: none";

  return packageInstalled(c, c.app.package)
    ? `App: ${c.app.package} ${packageInfo(c, c.app.package).versionName ?? ""}`
    : `App: ${c.app.package} (not installed)`;
}

function requireRunning(c) {
  if (!emulatorRunning(c)) throw new Error("The emulator isn't running: emulator start");
}

function hookEnv(c) {
  return {
    ...process.env,
    EMULATOR_HOME: HOME,
    EMULATOR_CONFIG: configPath,
    EMULATOR_PROJECT: root,
    EMULATOR_AVD: c.avd.name,
    EMULATOR_SERIAL: c.serial,
    EMULATOR_ADB: TOOLS.adb,
    ANDROID_HOME: SDK,
    ANDROID_SDK_ROOT: SDK,
    ANDROID_AVD_HOME: join(HOME, "avd"),
  };
}

function runHook(c, hookName, hookArgs = []) {
  const command = c.hooks[hookName];

  if (command === undefined) throw new Error(`No hook "${hookName}" in ${configPath}; add hooks.${hookName}`);

  log(`Running hook ${hookName}`);
  const result = spawnSync("sh", ["-c", `${command} ${hookArgs.map(shellQuote).join(" ")}`], {
    cwd: root,
    env: hookEnv(c),
    stdio: "inherit",
  });

  if (result.status !== 0) throw new Error(`Hook ${hookName} exited with ${result.status ?? result.signal}`);
}

function shellQuote(value) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

async function start(c) {
  if (emulatorRunning(c)) {
    log("The emulator is already running");
  } else {
    await startEmulator(c, bootSnapshot(c));
  }

  await afterBoot(c);
  startDisplay(c);
  const display = await waitForDisplay(c);

  if (display !== undefined) log(`The emulator is on ${display.output}${display.onVnc ? ", which VNC shows" : ""}`);
  if (c.hooks.afterStart !== undefined) runHook(c, "afterStart");
}

const commands = {
  init: {
    locked: false,
    run: async () => {
      const { path, root: projectRoot } = initConfig({
        force: has(args, "--force"),
        name: flag(args, "--name"),
        appPackage: flag(args, "--package"),
        apk: flag(args, "--apk"),
        avdName: flag(args, "--avd"),
        systemImage: flag(args, "--system-image"),
        device: flag(args, "--device"),
      });

      console.log(path);
      log(`Config for ${projectRoot} written outside git. Edit it, then run \`emulator setup\`.`);
    },
  },
  setup: {
    locked: true,
    run: async () => {
      const { setup } = await import("./lib/setup.mjs");
      const c = config();

      await setup(c);
      startDisplay(c);
      if (c.hooks.afterStart !== undefined) runHook(c, "afterStart");
    },
  },
  start: {
    locked: true,
    run: () => start(config()),
  },
  stop: {
    locked: true,
    run: async () => {
      const c = config();

      await stopDisplay(c);
      await stopEmulator(c);
      log("Stopped the emulator");
    },
  },
  show: {
    locked: true,
    run: async () => {
      const c = config();

      requireRunning(c);
      startDisplay(c);
      const display = await waitForDisplay(c);

      if (display === undefined) throw new Error("The emulator has no display: is the agent-browser (sway, VNC) running?");
      showOnVnc(display.output);
      log(`VNC shows ${display.output}; a human can now watch or take over`);
    },
  },
  restore: {
    locked: true,
    run: async () => {
      const c = config();
      const wanted = positional(args)[0] ?? c.snapshots.ready;
      const saved = savedSnapshots(c);

      if (!saved.includes(wanted)) throw new Error(`No snapshot ${wanted}; saved: ${saved.join(", ") || "none"}`);

      if (emulatorRunning(c)) await keepingVnc(c, () => loadSnapshot(c, wanted));
      else await startEmulator(c, wanted);

      await afterBoot(c);
      startDisplay(c);
      const display = await waitForDisplay(c);

      if (c.hooks.afterStart !== undefined) runHook(c, "afterStart");
      if (display !== undefined) log(`Restored ${wanted} and synced the clock; display ${display.output}`);
      else log(`Restored ${wanted} and synced the clock`);
    },
  },
  save: {
    locked: true,
    run: async () => {
      const c = config();
      const wanted = positional(args)[0] ?? c.snapshots.ready;

      requireRunning(c);
      saveSnapshot(c, wanted);
      log(`Saved snapshot ${wanted}`);
    },
  },
  snapshots: {
    locked: false,
    run: async () => {
      console.log(savedSnapshots(config()).join("\n"));
    },
  },
  configure: {
    locked: true,
    run: async () => {
      const c = config();

      requireRunning(c);
      if (c.hooks.configure !== undefined) runHook(c, "configure");
      saveSnapshot(c, c.snapshots.ready);
      log(`Saved snapshot ${c.snapshots.ready}`);
    },
  },
  ui: {
    locked: true,
    run: async () => {
      const c = config();

      requireRunning(c);
      const nodes = await screen(c);

      if (has(args, "--json")) {
        console.log(toJson(nodes));

        return;
      }

      const filter = positional(args)[0];
      const regex = filter === undefined ? undefined : new RegExp(filter, "i");
      const visible = nodes.filter((node) => node.bounds.right > node.bounds.left && node.bounds.bottom > node.bounds.top);

      for (const node of visible) {
        const line = formatNode(node);

        if (line.endsWith("] ")) continue;
        if (regex !== undefined && !regex.test(line)) continue;
        console.log(line);
      }
    },
  },
  tap: {
    locked: true,
    run: async () => {
      const c = config();
      const [x, y] = positional(args).map(Number);

      requireRunning(c);

      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("usage: emulator tap <x> <y>");
      tapPoint(c, x, y);
      log(`Tapped ${x},${y}`);
    },
  },
  wait: {
    locked: true,
    run: async () => {
      const c = config();
      const pattern = positional(args)[0];
      const seconds = Number(flag(args, "--timeout") ?? 60);

      if (pattern === undefined) throw new Error("usage: emulator wait <regex> [--timeout seconds]");
      requireRunning(c);
      const regex = new RegExp(pattern, "i");
      const deadline = Date.now() + seconds * 1000;

      while (Date.now() < deadline) {
        if (findNode(await screen(c), regex) !== undefined) {
          log(`Saw /${pattern}/`);
          return;
        }

        await sleep(500);
      }

      throw new Error(`Did not see /${pattern}/ within ${seconds}s`);
    },
  },
  "tap-text": {
    locked: true,
    run: async () => {
      const c = config();
      const pattern = positional(args)[0];

      if (pattern === undefined) throw new Error("usage: emulator tap-text <regex>");
      requireRunning(c);
      const node = findNode(await screen(c), new RegExp(pattern, "i"));

      if (node === undefined) throw new Error(`Nothing on screen matches /${pattern}/`);
      tapNode(c, node);
      log(`Tapped "${formatNode(node).split("] ")[1]}"`);
    },
  },
  type: {
    locked: true,
    run: async () => {
      const c = config();
      const text = positional(args).join(" ");

      requireRunning(c);
      if (text === "") throw new Error("usage: emulator type <text>");
      typeText(c, text);
      log("Typed into the focused field");
    },
  },
  fill: {
    locked: true,
    run: async () => {
      const c = config();
      const fields = positional(args);

      if (fields.length === 0 || fields.length % 2 !== 0) {
        throw new Error('usage: emulator fill "<label>" "<text>" ["<label>" "<text>" ...]');
      }

      requireRunning(c);

      for (let index = 0; index < fields.length; index += 2) {
        await fillField(c, fields[index], fields[index + 1]);
      }
    },
  },
  key: {
    locked: true,
    run: async () => {
      const c = config();
      const key = positional(args)[0];

      if (key === undefined) throw new Error("usage: emulator key <KEYCODE>");
      requireRunning(c);
      adbShell(c, `input keyevent ${key}`);
    },
  },
  launch: {
    locked: true,
    run: async () => {
      const c = config();
      const wanted = positional(args)[0] ?? c.app.package;

      requireRunning(c);
      launchApp(c, wanted);
      log(`Launched ${wanted ?? "the app"}`);
    },
  },
  open: {
    locked: true,
    run: async () => {
      const c = config();
      const url = positional(args)[0];

      if (url === undefined) throw new Error("usage: emulator open <url>");
      requireRunning(c);
      adbShell(c, `am start -a android.intent.action.VIEW -d ${shellQuote(url)}`);
    },
  },
  shot: {
    locked: true,
    run: async () => {
      const c = config();
      const file = positional(args)[0];

      requireRunning(c);
      console.log(screenshot(c, file));
    },
  },
  adb: {
    locked: true,
    run: async () => {
      const c = config();
      const wanted = args.filter((arg) => arg !== "--");

      requireRunning(c);
      const result = spawnSync(TOOLS.adb, ["-s", c.serial, ...wanted], { stdio: "inherit" });

      if (result.status !== 0) throw new Error(`adb exited with ${result.status ?? result.signal}`);
    },
  },
  hook: {
    locked: false,
    run: async () => {
      const c = config();
      const [hookName, ...rest] = positional(args);

      if (hookName === undefined) throw new Error("usage: emulator hook <name> [args]");
      runHook(c, hookName, rest);
    },
  },
  hold: {
    locked: false,
    run: async () => {
      const c = config();
      const minutes = Number(flag(args, "--minutes") ?? 20);
      const why = args
        .filter((arg, index) => arg !== "--" && arg !== "--minutes" && args[index - 1] !== "--minutes")
        .join(" ");

      if (!(minutes > 0)) throw new Error("--minutes takes a positive number");
      await hold(slug, root, why || "walkthrough", minutes);
      touchUsed(slug);
    },
  },
  release: {
    locked: false,
    run: async () => {
      await release(slug, root);
    },
  },
  status: {
    locked: false,
    run: async () => {
      const state = lockStatus(slug, root);

      if (!existsSync(configPath)) {
        console.log(`Config: ${configPath} (missing; run \`emulator init\`)`);
        console.log(`Home: ${HOME}`);
        console.log(state.state === "free" ? "Lock: free" : `Lock: ${describeOwner(slug, state.owner)}`);
        return;
      }

      const c = config();
      const saved = savedSnapshots(c);
      const display = findDisplay(c);

      console.log(`Config: ${configPath}`);
      console.log(`Home: ${HOME}`);
      console.log(
        state.state === "free"
          ? "Lock: free"
          : `Lock: ${describeOwner(slug, state.owner)}${state.mine ? " (this checkout)" : ""}`,
      );
      console.log(`Emulator: ${emulatorRunning(c) ? `running (${c.serial})` : "stopped"}`);
      console.log(appStatus(c));
      console.log(`Snapshots: ${saved.join(", ") || "none"}`);
      console.log(
        `Display: ${display === undefined ? (displayRunning(c) ? "starting" : "none") : `${display.output}${display.onVnc ? ", on VNC" : ""}`}`,
      );
      if (emulatorRunning(c)) {
        const front = tryRun(TOOLS.adb, ["-s", c.serial, "shell", "dumpsys", "activity", "activities"]);
        const activity = /topResumedActivity=ActivityRecord\{\S+ \S+ ([^/\s]+)\//.exec(front ?? "")?.[1];

        if (activity !== undefined) console.log(`Foreground: ${activity}`);
      }
    },
  },
  help: {
    locked: false,
    run: async () => {
      console.log(usage());
    },
  },
};

if (name !== undefined && name.startsWith("--")) {
  console.log(usage());
  process.exit(0);
}

const command = name === undefined ? undefined : commands[name];

if (command === undefined) {
  console.error(usage());
  process.exit(name === undefined ? 0 : 2);
}

if (command.locked && process.env.EMULATOR_LOCKED !== "1") {
  runLocked(slug, root, `emulator ${name}`, [name, ...args]);
  process.exit();
}

if (process.env.EMULATOR_LOCKED === "1") beginCommand(slug, root, process.env.EMULATOR_LOCK_WHAT ?? `emulator ${name}`);

try {
  await command.run();
} catch (error) {
  console.error(`[emu] ${error instanceof Error ? error.message : String(error)}`);

  if (process.env.EMULATOR_DEBUG !== undefined) console.error(error);
  process.exitCode = 1;
} finally {
  if (process.env.EMULATOR_LOCKED === "1") endCommand(slug);
}
