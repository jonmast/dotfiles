import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import {
  adb,
  afterBoot,
  avdExists,
  bootSnapshot,
  emulatorRunning,
  keepAwake,
  launchApp,
  packageInfo,
  packageInstalled,
  savedSnapshots,
  saveSnapshot,
  startEmulator,
  syncClock,
} from "./android.mjs";
import { androidEnv } from "./android.mjs";
import { AVD_HOME, avdConfigValues, DOWNLOADS, DOWNLOADS_PINNED, HOME, patchIni, SCRCPY_ROOT, SDK, TOOLS } from "./config.mjs";
import { commandExists, log, run, tryRun } from "./process.mjs";

// First run installs the SDK, the system image and an AVD of this project's own under EMULATOR_HOME. Every step is
// idempotent, so `setup` is also the repair command.

export async function setup(config) {
  checkHost();
  const javaHome = findJavaHome();

  mkdirSync(DOWNLOADS, { recursive: true });
  await installCommandLineTools();
  installSdkPackages(config, javaHome);
  await installScrcpy();
  createAvd(config, javaHome);

  if (emulatorRunning(config)) log("The emulator is already running");
  else await startEmulator(config, bootSnapshot(config));

  syncClock(config);
  keepAwake(config);

  await installApp(config);
  await afterBoot(config);

  if (config.app.package !== undefined && packageInstalled(config, config.app.package)) {
    launchApp(config);
    log(`Launched ${config.app.package}`);
  }

  const saved = savedSnapshots(config);

  if (!saved.includes(config.snapshots.base)) {
    saveSnapshot(config, config.snapshots.base);
    log(`Saved snapshot ${config.snapshots.base}`);
  }

  if (saved.includes(config.snapshots.ready)) {
    log(`Setup is complete; snapshot ${config.snapshots.ready} exists (emulator restore)`);
  } else {
    log(
      "Next: log the app in once (emulator show, then a human does it over VNC), run `emulator configure`, " +
        "and from then on `emulator start` boots logged in.",
    );
  }
}

function checkHost() {
  if (process.platform !== "linux" || process.arch !== "x64") {
    throw new Error(`This harness needs Linux on x86_64; this is ${process.platform} ${process.arch}`);
  }

  try {
    accessSync("/dev/kvm", constants.R_OK | constants.W_OK);
  } catch {
    throw new Error("The emulator needs KVM: /dev/kvm is missing or not readable and writable by this user");
  }

  for (const command of ["flock", "systemd-run", "unzip", "tar", "curl"]) {
    if (!commandExists(command)) throw new Error(`${command} is not installed`);
  }
}

function javaMajor(home) {
  const java = join(home, "bin", "java");

  if (!existsSync(java)) return undefined;
  const output = tryRun("sh", ["-c", `"${java}" -version 2>&1`]) ?? "";
  const version = /version "(\d+)(?:\.(\d+))?/.exec(output);

  if (version === null) return undefined;

  return version[1] === "1" ? Number(version[2]) : Number(version[1]);
}

// sdkmanager and avdmanager need Java 17+, which need not be the system default.
export function findJavaHome() {
  const jvm = "/usr/lib/jvm";
  const candidates = [
    ...(process.env.JAVA_HOME === undefined ? [] : [process.env.JAVA_HOME]),
    ...(existsSync(jvm) ? readdirSync(jvm).map((name) => join(jvm, name)) : []),
  ];
  const found = candidates
    .map((home) => ({ home, major: javaMajor(home) ?? 0 }))
    .filter((candidate) => candidate.major >= 17)
    .sort((a, b) => b.major - a.major)[0];

  if (found === undefined) throw new Error("sdkmanager needs Java 17 or newer: install a JDK or set JAVA_HOME");

  return found.home;
}

async function fetchTo(url, file, describes) {
  log(`Downloading ${url}`);
  const response = await fetch(url);

  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  writeFileSync(file, Buffer.from(await response.arrayBuffer()));

  return describes?.(file) ?? file;
}

async function downloadPinned(url, algorithm, digest) {
  const file = join(DOWNLOADS, basename(new URL(url).pathname));
  const matches = (data) => createHash(algorithm).update(data).digest("hex") === digest;

  if (existsSync(file) && matches(readFileSync(file))) return file;

  return fetchTo(url, file, (path) => {
    if (!matches(readFileSync(path))) throw new Error(`${url} does not match its pinned ${algorithm}`);

    return path;
  });
}

async function installCommandLineTools() {
  if (existsSync(TOOLS.sdkmanager)) return;
  const pinned = DOWNLOADS_PINNED.commandLineTools;
  const zip = await downloadPinned(pinned.url, "sha1", pinned.sha1);
  const tools = join(SDK, "cmdline-tools");

  mkdirSync(tools, { recursive: true });
  run("sh", ["-c", `cd "${tools}" && rm -rf cmdline-tools latest && unzip -q "${zip}" && mv cmdline-tools latest`]);
}

function installSdkPackages(config, javaHome) {
  const packages = ["platform-tools", "emulator", config.avd.systemImage];
  const missing = packages.filter((name) => !existsSync(join(SDK, ...name.split(";"), "package.xml")));

  if (missing.length === 0) return;

  const env = { ...androidEnv(), JAVA_HOME: javaHome };
  log(`Installing ${missing.join(", ")} (the system image is about 1.5 GB)`);
  run(TOOLS.sdkmanager, [`--sdk_root=${SDK}`, "--licenses"], { env, input: "y\n".repeat(20) });
  run(TOOLS.sdkmanager, [`--sdk_root=${SDK}`, ...missing], { env, inherit: true, input: "y\n" });
}

async function installScrcpy() {
  if (!commandExists("agent-window")) {
    log("No agent-window (the agent-browser skill): no VNC mirror to install");
    return;
  }

  if (existsSync(join(DOWNLOADS_PINNED.scrcpy.dir, "scrcpy"))) return;
  const pinned = DOWNLOADS_PINNED.scrcpy;
  const archive = await downloadPinned(pinned.url, "sha256", pinned.sha256);

  mkdirSync(SCRCPY_ROOT, { recursive: true });
  run("tar", ["xzf", archive, "-C", SCRCPY_ROOT]);
}

function createAvd(config, javaHome) {
  if (!avdExists(config)) {
    log(`Creating the AVD ${config.avd.name} (${config.avd.systemImage}, ${config.avd.device})`);
    // avdmanager ignores ANDROID_AVD_HOME until the directory exists
    mkdirSync(AVD_HOME, { recursive: true });
    run(
      TOOLS.avdmanager,
      ["create", "avd", "--name", config.avd.name, "--package", config.avd.systemImage, "--device", config.avd.device, "--force"],
      { env: { ...androidEnv(), JAVA_HOME: javaHome }, input: "no\n", inherit: true },
    );
  }

  const configPath = join(config.avdDir, "config.ini");
  const current = readFileSync(configPath, "utf8");
  const patched = patchIni(current, avdConfigValues(config));

  if (patched === current) return;

  if (savedSnapshots(config).length > 0) log("The AVD's hardware changed; its snapshots may cold-boot until saved again");
  writeFileSync(configPath, patched);
}

async function installApp(config) {
  const apk = config.app.apk;

  if (apk === undefined) {
    if (config.app.package !== undefined && !packageInstalled(config, config.app.package)) {
      log(
        `${config.app.package} is not installed. Set app.apk (a path or an https URL) and run setup again, ` +
          "or install it by hand: emulator adb -- install -r /path/app.apk",
      );
    }

    return;
  }

  const local =
    /^https?:\/\//.test(apk) && !existsSync(apk)
      ? await fetchTo(apk, join(DOWNLOADS, basename(new URL(apk).pathname)))
      : apk;

  if (!existsSync(local)) throw new Error(`app.apk ${local} does not exist`);

  if (config.app.package !== undefined && packageInstalled(config, config.app.package)) {
    const info = packageInfo(config, config.app.package);

    log(`${config.app.package} ${info.versionName ?? ""} is already installed; reinstall by hand if it changed`);
    return;
  }

  log(`Installing ${basename(local)}`);
  adb(config, "install", "-r", "-g", local);
}

export function describeHome() {
  return HOME;
}
