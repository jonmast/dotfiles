import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

export const SKILL_DIR = resolve(import.meta.dirname, "..", "..");
export const CLI = join(import.meta.dirname, "..", "emulator.mjs");

export const HOME =
  process.env.EMULATOR_HOME || join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "android-emulator");

export const SDK = join(HOME, "android-sdk");
export const AVD_HOME = join(HOME, "avd");
export const DOWNLOADS = join(HOME, "downloads");
export const SCRCPY_ROOT = join(HOME, "scrcpy");
export const SCREENS = join(HOME, "screens");
export const PROJECTS = join(HOME, "projects");

export const TOOLS = {
  adb: join(SDK, "platform-tools", "adb"),
  emulator: join(SDK, "emulator", "emulator"),
  sdkmanager: join(SDK, "cmdline-tools", "latest", "bin", "sdkmanager"),
  avdmanager: join(SDK, "cmdline-tools", "latest", "bin", "avdmanager"),
};

const CMDLINE_TOOLS = {
  url: "https://dl.google.com/android/repository/commandlinetools-linux-13114758_latest.zip",
  sha1: "5fdcc763663eefb86a5b8879697aa6088b041e70",
};

const SCRCPY = {
  url: "https://github.com/Genymobile/scrcpy/releases/download/v5.0.1/scrcpy-linux-x86_64-v5.0.1.tar.gz",
  sha256: "9f969d30cc574816077edecda65719c1c70b0aee1df1ba5fa00779ac07b8fd6e",
  dir: join(SCRCPY_ROOT, "scrcpy-linux-x86_64-v5.0.1"),
};

export const DOWNLOADS_PINNED = { commandLineTools: CMDLINE_TOOLS, scrcpy: SCRCPY };

export const DEFAULTS = {
  systemImage: "system-images;android-35;google_apis;x86_64",
  device: "pixel_tablet",
  width: 1280,
  height: 800,
  density: 160,
  orientation: "landscape",
  ramMb: 4096,
  consolePort: 5580,
  baseSnapshot: "base",
  readySnapshot: "ready",
};

export function projectRoot(start = process.cwd()) {
  const result = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: start, encoding: "utf8" });
  const root = result.status === 0 ? result.stdout.trim() : "";

  return root === "" ? resolve(start) : root;
}

// A linked worktree's top level is its own directory, but its common git dir is the main worktree's `.git`. Fall back
// to the checkout root for non-git directories, bare repositories and older git versions.
export function mainWorktree(root) {
  const result = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd: root,
    encoding: "utf8",
  });
  const common = result.status === 0 ? result.stdout.trim() : "";

  return basename(common) === ".git" ? dirname(common) : root;
}

export function slugify(name) {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

  return slug === "" ? "android" : slug;
}

export function project(name) {
  const root = projectRoot();
  // Every worktree shares the project name; the checkout root stays the hook cwd and the lock's checkout identity.
  const wanted = slugify(name || process.env.EMULATOR_PROJECT || basename(mainWorktree(root)));
  const configPath = process.env.EMULATOR_CONFIG || join(PROJECTS, `${wanted}.json`);
  // A config shared by several checkouts keys the lock by its own name, so they contend for the same emulator.
  const slug = slugify(basename(configPath, ".json"));

  return { root, slug, configPath };
}

export function configExists(path) {
  return existsSync(path);
}

export function readConfig(path) {
  if (!existsSync(path)) {
    throw new Error(
      `No emulator config at ${path}.\nCreate one with: emulator init --package <app.package> [--apk <file>]`,
    );
  }

  let parsed;

  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }

  return normalizeConfig(parsed, path);
}

export function normalizeConfig(raw, path) {
  const slug = slugify(basename(path, ".json"));
  const avd = raw.avd ?? {};
  const snapshots = raw.snapshots ?? {};
  const consolePort = raw.consolePort ?? DEFAULTS.consolePort;
  const config = {
    name: raw.name ?? slug,
    avd: {
      name: slugify(avd.name || slug),
      systemImage: avd.systemImage ?? DEFAULTS.systemImage,
      device: avd.device ?? DEFAULTS.device,
      width: Number(avd.width ?? DEFAULTS.width),
      height: Number(avd.height ?? DEFAULTS.height),
      density: Number(avd.density ?? DEFAULTS.density),
      orientation: avd.orientation ?? DEFAULTS.orientation,
      rotation: Number(avd.rotation ?? 0),
      ramMb: Number(avd.ramMb ?? DEFAULTS.ramMb),
    },
    consolePort: Number(consolePort),
    app: {
      package: raw.app?.package,
      apk: raw.app?.apk,
      activity: raw.app?.activity,
    },
    snapshots: {
      base: snapshots.base ?? DEFAULTS.baseSnapshot,
      ready: snapshots.ready ?? DEFAULTS.readySnapshot,
    },
    hooks: raw.hooks ?? {},
  };

  if (!Number.isInteger(config.consolePort) || config.consolePort < 5554 || config.consolePort > 5680 || config.consolePort % 2 !== 0) {
    throw new Error(`${path}: consolePort must be an even number from 5554 to 5680`);
  }

  config.slug = slug;
  config.serial = `emulator-${config.consolePort}`;
  config.avdDir = join(AVD_HOME, `${config.avd.name}.avd`);
  config.units = {
    emulator: `emu-${slug}-emulator`,
    display: `emu-${slug}-display`,
  };
  config.windowTitle = `${config.name} emulator`;

  return config;
}

export function initConfig({ force, name, appPackage, apk, avdName, systemImage, device }) {
  const { slug, configPath, root } = project();
  const path = process.env.EMULATOR_CONFIG || configPath;

  if (existsSync(path) && !force) throw new Error(`${path} already exists; pass --force to replace it`);
  mkdirSync(join(path, ".."), { recursive: true });

  const config = {
    name: name ?? slug,
    avd: { name: slugify(avdName ?? slug), systemImage: systemImage ?? DEFAULTS.systemImage, device: device ?? DEFAULTS.device },
    app: { package: appPackage },
    snapshots: { base: DEFAULTS.baseSnapshot, ready: DEFAULTS.readySnapshot },
    hooks: {},
  };

  if (apk !== undefined) config.app.apk = resolve(apk);
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);

  return { path, root };
}

export function patchIni(text, values) {
  const pending = new Map(Object.entries(values).map(([key, value]) => [key, String(value)]));

  const lines = text
    .split("\n")
    .filter((line, index, all) => line !== "" || index < all.length - 1)
    .map((line) => {
      const separator = line.indexOf("=");

      if (separator < 0) return line;
      const key = line.slice(0, separator);
      const value = pending.get(key);

      if (value === undefined) return line;
      pending.delete(key);

      return `${key}=${value}`;
    });

  return `${[...lines, ...[...pending].map(([key, value]) => `${key}=${value}`)].join("\n")}\n`;
}

export function avdConfigValues(config) {
  const [width, height] =
    config.avd.orientation === "portrait" ? [config.avd.height, config.avd.width] : [config.avd.width, config.avd.height];

  return {
    "hw.lcd.width": width,
    "hw.lcd.height": height,
    "hw.lcd.density": config.avd.density,
    "hw.initialOrientation": config.avd.orientation,
    "hw.ramSize": config.avd.ramMb,
    "hw.cpu.ncore": 4,
    "disk.dataPartition.size": "8G",
    "hw.keyboard": "yes",
    "hw.audioInput": "no",
    "hw.audioOutput": "no",
    showDeviceFrame: "no",
    "hw.gpu.enabled": "yes",
    "hw.gpu.mode": "swiftshader_indirect",
  };
}
