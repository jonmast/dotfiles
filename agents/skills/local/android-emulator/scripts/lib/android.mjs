import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { AVD_HOME, HOME, SCREENS, TOOLS } from "./config.mjs";
import { log, run, startUnit, stopUnit, tryRun, unitRunning, waitUnitStopped } from "./process.mjs";
import { parseUiXml, isVisible, nodeLabel, center, findById, findField, focusedField, isTextField, sameField } from "./ui.mjs";

export function androidEnv() {
  return {
    ...process.env,
    ANDROID_HOME: TOOLS.adb.replace(/\/platform-tools\/adb$/, ""),
    ANDROID_SDK_ROOT: TOOLS.adb.replace(/\/platform-tools\/adb$/, ""),
    ANDROID_AVD_HOME: AVD_HOME,
  };
}

export function adb(config, ...args) {
  return run(TOOLS.adb, ["-s", config.serial, ...args]);
}

export function tryAdb(config, ...args) {
  return tryRun(TOOLS.adb, ["-s", config.serial, ...args]);
}

export function adbShell(config, command) {
  return adb(config, "shell", command).trim();
}

// --- emulator lifecycle -------------------------------------------------------

export function avdExists(config) {
  return existsSync(join(config.avdDir, "config.ini"));
}

export function savedSnapshots(config) {
  const dir = join(config.avdDir, "snapshots");

  if (!existsSync(dir)) return [];

  return readdirSync(dir).filter((name) => existsSync(join(dir, name, "snapshot.pb")));
}

export function bootSnapshot(config) {
  const saved = savedSnapshots(config);

  return [config.snapshots.ready, config.snapshots.base].find((name) => saved.includes(name));
}

export function emulatorRunning(config) {
  return unitRunning(config.units.emulator);
}

function deviceBooted(config) {
  if (tryAdb(config, "get-state")?.trim() !== "device") return false;
  if (tryAdb(config, "shell", "getprop", "sys.boot_completed")?.trim() !== "1") return false;

  return tryAdb(config, "shell", "pm", "path", "android")?.includes("package:") ?? false;
}

export async function waitForBoot(config, timeoutMs = 300_000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (!emulatorRunning(config)) {
      throw new Error(`The emulator stopped while booting: journalctl --user -u ${config.units.emulator} -n 50`);
    }

    if (deviceBooted(config)) return;
    await sleep(2000);
  }

  throw new Error(`The emulator did not finish booting in ${timeoutMs / 1000}s`);
}

export function portBusy(config) {
  return tryRun("sh", ["-c", `ss -ltn | grep -q ':${config.consolePort} '`]) !== undefined;
}

export async function startEmulator(config, snapshot) {
  if (!avdExists(config)) throw new Error(`There is no AVD ${config.avd.name}: run \`emulator setup\``);
  if (portBusy(config)) throw new Error(`Port ${config.consolePort} is already in use (another emulator?)`);

  log(snapshot ? `Starting ${config.avd.name} from snapshot ${snapshot}` : `Cold-booting ${config.avd.name}`);
  startUnit(
    config.units.emulator,
    [
      TOOLS.emulator,
      "-avd",
      config.avd.name,
      "-port",
      String(config.consolePort),
      "-no-window",
      "-no-audio",
      "-no-boot-anim",
      "-no-metrics",
      "-gpu",
      "swiftshader_indirect",
      "-no-snapshot-save",
      ...(snapshot ? ["-snapshot", snapshot] : ["-no-snapshot-load"]),
    ],
    androidEnv(),
  );
  await waitForBoot(config);
}

export async function stopEmulator(config) {
  if (!emulatorRunning(config)) return;
  tryAdb(config, "emu", "kill");

  if (await waitUnitStopped(config.units.emulator, 30_000)) return;
  await stopUnit(config.units.emulator);
}

export function emulatorConsole(config, ...args) {
  const output = adb(config, "emu", ...args);

  if (/^KO/m.test(output)) throw new Error(`adb emu ${args.join(" ")}: ${output.trim()}`);

  return output;
}

export function saveSnapshot(config, name) {
  emulatorConsole(config, "avd", "snapshot", "save", name);
}

export async function loadSnapshot(config, name) {
  emulatorConsole(config, "avd", "snapshot", "load", name);
  await waitForBoot(config, 120_000);
}

// A snapshot resumes with the clock it was saved with; stale time breaks token expiry and TLS.
export function syncClock(config) {
  const now = Math.round(Date.now() / 1000);

  if (tryAdb(config, "shell", `su 0 date -u @${now}`) !== undefined) return;
  if (tryAdb(config, "root") !== undefined && tryAdb(config, "wait-for-device", "shell", `date -u @${now}`) !== undefined) {
    return;
  }

  log("Could not set the emulator's clock (no root); time-sensitive apps may see a stale clock");
}

export function keepAwake(config) {
  for (const command of [
    "svc power stayon true",
    "settings put system screen_off_timeout 2147483647",
    "locksettings set-disabled true",
    "settings put global window_animation_scale 0",
    "settings put global transition_animation_scale 0",
    "settings put global animator_duration_scale 0",
    "settings put system accelerometer_rotation 0",
    `settings put system user_rotation ${config.avd.rotation}`,
    "input keyevent KEYCODE_WAKEUP",
    "wm dismiss-keyguard",
  ]) {
    tryAdb(config, "shell", command);
  }
}

export async function afterBoot(config) {
  syncClock(config);
  keepAwake(config);
}

// --- apps ----------------------------------------------------------------------

export function packageInstalled(config, name) {
  return tryAdb(config, "shell", "pm", "path", name)?.includes("package:") ?? false;
}

export function packageInfo(config, name) {
  const dumpsys = adbShell(config, `dumpsys package ${name}`);
  const field = (key) => {
    const value = new RegExp(`\\b${key}=(\\S+)`).exec(dumpsys)?.[1];

    return value === undefined || value === "null" ? undefined : value;
  };

  return { versionName: field("versionName"), versionCode: field("versionCode"), primaryCpuAbi: field("primaryCpuAbi") };
}

export function launchApp(config, name = config.app.package) {
  if (name === undefined) throw new Error("No app package: set app.package in the emulator config");

  if (config.app.activity !== undefined) {
    return adbShell(config, `am start -n ${name}/${config.app.activity}`);
  }

  adbShell(config, `monkey -p ${name} -c android.intent.category.LAUNCHER 1`);
}

export function foregroundPackage(config) {
  const activities = adbShell(config, "dumpsys activity activities");

  return /topResumedActivity=ActivityRecord\{\S+ \S+ ([^/\s]+)\//.exec(activities)?.[1];
}

// --- screen ---------------------------------------------------------------------

// Android's own uiautomator, so the harness needs nothing beyond the SDK. Slow (roughly a second) but universal;
// a project that needs speed can drive mobile-mcp or Maestro itself through a hook.
export async function screen(config) {
  let failure = "";

  for (let attempt = 0; attempt < 3; attempt++) {
    const dump = tryAdb(config, "shell", "uiautomator dump /sdcard/emu-window.xml");

    if (dump?.includes("dumped to") === true || dump?.includes("/sdcard/emu-window.xml") === true) {
      const xml = tryAdb(config, "exec-out", "cat", "/sdcard/emu-window.xml");

      if (xml?.includes("<hierarchy") === true) return parseUiXml(xml);
      failure = "the dump was empty";
    } else {
      failure = dump?.trim() || "uiautomator dump failed";
    }

    await sleep(800);
  }

  throw new Error(`Could not read the screen: ${failure.slice(0, 300)}`);
}

export function keyboardShown(config) {
  return /\bmInputShown=true\b/.test(adbShell(config, "dumpsys input_method"));
}

export function tapPoint(config, x, y) {
  adbShell(config, `input tap ${Math.round(x)} ${Math.round(y)}`);
}

export function tapNode(config, node) {
  tapPoint(config, center(node.bounds).x, center(node.bounds).y);
}

export function pressBack(config) {
  adbShell(config, "input keyevent KEYCODE_BACK");
}

export function screenSize(config) {
  const size = /(\d+)x(\d+)/.exec(adbShell(config, "wm size"));
  const width = Number(size?.[1] ?? config.avd.width);
  const height = Number(size?.[2] ?? config.avd.height);

  return { width, height };
}

export function swipe(config, fromX, fromY, toX, toY, durationMs = 300) {
  adbShell(config, `input swipe ${Math.round(fromX)} ${Math.round(fromY)} ${Math.round(toX)} ${Math.round(toY)} ${durationMs}`);
}

export function swipeVertically(config, from, to) {
  const { width, height } = screenSize(config);

  swipe(config, width / 2, height * from, width / 2, height * to);
}

// `input text` types at the cursor: spaces travel as %s, and the single quotes keep the remote shell from reading the
// text as syntax.
export function typeText(config, text) {
  const escaped = text.replaceAll(" ", "%s");

  adbShell(config, `input text '${escaped.replaceAll("'", "'\\''")}'`);
}

export function deleteChars(config, count) {
  if (count <= 0) return;

  adbShell(config, `for i in $(seq 1 ${Math.min(count, 200)}); do input keyevent 67; done`);
}

export function screenshot(config, file) {
  mkdirSync(file === undefined ? SCREENS : join(file, ".."), { recursive: true });
  const path = file ?? join(SCREENS, `${config.name}-${new Date().toISOString().replaceAll(/[:.]/g, "-")}.png`);

  const result = spawnSync(TOOLS.adb, ["-s", config.serial, "exec-out", "screencap", "-p"], { maxBuffer: 64 * 1024 * 1024 });

  if (result.error) throw new Error(`adb: ${result.error.message}`);
  if (result.status !== 0 || result.stdout.length === 0) throw new Error("screencap returned no image");
  writeFileSync(path, result.stdout);

  return path;
}

// --- filling fields ---------------------------------------------------------------

const SCROLLS = 6;
const HOME_FIELDS = join(HOME, "fields");

// Android drops a field's placeholder from its accessibility label once it holds text, so a label that found a field
// once is remembered by resource id for later fills (per project, outside git).
function fieldMemoryPath(config) {
  return join(HOME_FIELDS, `${config.slug}.json`);
}

function readFieldMemory(config) {
  try {
    return JSON.parse(readFileSync(fieldMemoryPath(config), "utf8"));
  } catch {
    return {};
  }
}

function rememberField(config, label, node) {
  if (node.resourceId === "") return;
  const memory = readFieldMemory(config);

  memory[collapse(label)] = node.resourceId;
  mkdirSync(HOME_FIELDS, { recursive: true });
  writeFileSync(fieldMemoryPath(config), `${JSON.stringify(memory, null, 2)}\n`);
}

function collapse(value) {
  return value.toLowerCase().replaceAll(/\s+/g, " ").trim();
}

export async function hideKeyboard(config) {
  if (!keyboardShown(config)) return;
  pressBack(config);
  await sleep(300);
}

async function scrollTo(config, label, find) {
  let nodes = await screen(config);
  const moves = [
    ...Array.from({ length: SCROLLS }, () => () => swipeVertically(config, 0.75, 0.3)),
    ...Array.from({ length: SCROLLS * 2 }, () => () => swipeVertically(config, 0.3, 0.75)),
  ];

  for (const move of [undefined, ...moves]) {
    if (move !== undefined) {
      move();
      await sleep(300);
      nodes = await screen(config);
    }

    const field = find(nodes);

    if (field !== undefined) return field;
  }

  const names = nodes
    .filter((node) => isTextField(node) && isVisible(node))
    .map((node) => (node.resourceId === "" ? nodeLabel(node) : `id:${node.resourceId}`));
  throw new Error(
    `No text field "${label}" on screen${names.length === 0 ? "" : `; fields: ${names.map((name) => `"${name}"`).join(", ")} (retry with its id: selector)`}`,
  );
}

async function waitForFocus(config, label, previous) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await sleep(300);
    const focused = focusedField(await screen(config));

    if (focused === undefined) continue;
    if (findField([focused], label) !== undefined) return focused;
    if (previous !== undefined && sameField(previous, focused)) return focused;
  }

  return undefined;
}

function fieldSelector(config, label, previous) {
  if (label.startsWith("id:")) return (nodes) => findById(nodes, label.slice(3));

  const remembered = readFieldMemory(config)[collapse(label)];

  return (nodes) =>
    findField(nodes, label) ??
    (remembered === undefined ? undefined : findById(nodes, remembered)) ??
    (previous?.resourceId ? findById(nodes, previous.resourceId) : undefined);
}

export async function fillField(config, label, text) {
  let problem = "";
  let previous;

  for (let attempt = 0; attempt < 2; attempt++) {
    await hideKeyboard(config);
    const target = await scrollTo(config, label, fieldSelector(config, label, previous));

    previous = target;

    tapNode(config, target);
    const focused = await waitForFocus(config, label, previous);

    if (focused === undefined) {
      const actual = focusedField(await screen(config));
      problem = `tapping "${label}" left ${actual === undefined ? "no field" : `"${nodeLabel(actual)}"`} focused`;
      continue;
    }

    deleteChars(config, focused.text.length);
    typeText(config, text);
    const filled = focusedField(await screen(config));

    await hideKeyboard(config);

    if (filled !== undefined && filled.text === text && sameField(target, filled)) {
      rememberField(config, label, filled);
      log(`Filled "${label}"`);

      return;
    }

    problem = filled === undefined ? "no field had focus after typing" : `"${label}" holds ${JSON.stringify(filled.text)}`;
  }

  throw new Error(`Could not fill "${label}": ${problem}`);
}
