import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { HOME, SDK, TOOLS } from "./config.mjs";
import { log, shellQuote } from "./process.mjs";

// A hook is a shell command in the project config. It runs in the project root with the emulator's environment.
// EMULATOR_PROJECT already means the project name, so the root travels as EMULATOR_ROOT instead.
export function hookEnv(config, root, configPath) {
  return {
    ...process.env,
    EMULATOR_HOME: HOME,
    EMULATOR_CONFIG: configPath,
    EMULATOR_ROOT: root,
    EMULATOR_AVD: config.avd.name,
    EMULATOR_SERIAL: config.serial,
    EMULATOR_ADB: TOOLS.adb,
    ANDROID_HOME: SDK,
    ANDROID_SDK_ROOT: SDK,
    ANDROID_AVD_HOME: join(HOME, "avd"),
  };
}

export function runHook(config, root, configPath, hookName, hookArgs = []) {
  const command = config.hooks[hookName];

  if (command === undefined) throw new Error(`No hook "${hookName}" in ${configPath}; add hooks.${hookName}`);

  log(`Running hook ${hookName}`);
  const result = spawnSync("sh", ["-c", `${command} ${hookArgs.map(shellQuote).join(" ")}`], {
    cwd: root,
    env: hookEnv(config, root, configPath),
    stdio: "inherit",
  });

  if (result.status !== 0) throw new Error(`Hook ${hookName} exited with ${result.status ?? result.signal}`);
}
