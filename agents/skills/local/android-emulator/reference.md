# Android emulator harness — reference

`scripts/emulator` is a dependency-free Node CLI (Node 22+, no npm install) over the Android SDK's `adb` and
`emulator`, systemd user units, and optionally scrcpy plus the agent-browser's sway for the VNC mirror.

## Layout

```
${EMULATOR_HOME:-~/.local/share/android-emulator}
├── android-sdk/            # platform-tools, emulator, cmdline-tools, system images
├── avd/<avd-name>.avd/     # the AVD and its snapshots
├── downloads/              # pinned command-line tools, scrcpy, APKs fetched by URL
├── scrcpy/                 # scrcpy release used for the VNC mirror
├── screens/                # `shot` output when no path is given
├── fields/<slug>.json      # label → resource-id memory for `fill`, per project
└── projects/<slug>.json    # this project's config (outside git)
```

The lock lives in `/run/user/<uid>/emu-<slug>.{lock,owner,used}` (or `/tmp`); `EMULATOR_LOCK_DIR` moves it. The
AVD, app login and lock are per project config, so different projects on one host don't interfere; checkouts and
worktrees of the same project share them.

## Commands

| Command | Does |
| --- | --- |
| `init [--package pkg] [--apk path\|url] [--name name] [--avd name] [--system-image img] [--device profile] [--force]` | Write the project config outside git and print its path. |
| `setup` | Check the host (Linux x86_64, KVM, Java 17+), install cmdline-tools, platform-tools, emulator and the system image, install scrcpy when `agent-window` exists, create and patch the AVD, boot it, install `app.apk`, keep it awake, save `base`. Idempotent. |
| `start` / `stop` | Boot from `ready` (else `base`) with the display / stop the emulator and display. |
| `status` | Config path, lock holder, emulator, app version, snapshots, display, foreground package. |
| `restore [name]` | Load a snapshot (default `ready`), sync the clock, put VNC back if it was showing the emulator. Starts the emulator if it is stopped. |
| `save [name]` | Save the running emulator as a snapshot (default `ready`). |
| `snapshots` | List snapshots. |
| `configure` | Run `hooks.configure`, then save `ready`. The login hand-off finishes here. |
| `show` | Start the scrcpy mirror and point VNC at it. |
| `hold [--minutes N] "<why>"` / `release` | Hold the emulator across commands (default 20 idle minutes) / end this checkout's hold. |
| `ui [regex] [--json]` | List visible elements with tap coordinates. `[c e x]` = clickable, text field, checked. |
| `wait <regex> [--timeout N]` | Poll the screen until an element matches (default 60 s). |
| `tap <x> <y>` / `tap-text <regex>` | Tap a point / the first matching element. |
| `fill "<label>" "<text>" ...` | Fill fields by label (or `id:<resource-id>`), replacing text and verifying it. |
| `type <text>` | Type into the focused field (spaces become `%s`). |
| `key <KEYCODE>` | `input keyevent`, e.g. `KEYCODE_BACK`, `KEYCODE_ENTER`. |
| `launch [package]` | Launch the app (`app.activity` if set, else the launcher intent). |
| `open <url>` | `am start -a android.intent.action.VIEW -d <url>`. |
| `shot [file]` | Screenshot via `adb exec-out screencap -p`; prints the path. |
| `adb -- <args>` | adb against this emulator, under the lock. |
| `hook <name> [args]` | Run `hooks.<name>` in the project root with the emulator environment. |
| `help` | Usage. |

Every command that touches the device takes the lock except `status`, `hold`, `release`, `snapshots`, `hook` and
`init`. A hook that drives the device should run inside a hold.

## Config

```json
{
  "name": "demo",
  "avd": {
    "name": "demo",
    "systemImage": "system-images;android-35;google_apis;x86_64",
    "device": "pixel_tablet",
    "width": 1280,
    "height": 800,
    "density": 160,
    "orientation": "landscape",
    "rotation": 0,
    "ramMb": 4096
  },
  "consolePort": 5580,
  "app": { "package": "com.example.app", "apk": "/abs/app.apk", "activity": ".MainActivity" },
  "snapshots": { "base": "base", "ready": "ready" },
  "hooks": {
    "afterStart": "…",
    "configure": "…",
    "fixtures": "…"
  }
}
```

- `avd.*` — anything omitted uses the defaults above. `device` is an `avdmanager` device profile; `width`, `height`,
  `density`, `orientation` and `ramMb` are written into the AVD's `config.ini`, so changing them re-patches it (and
  can invalidate snapshots). `rotation` is the locked `user_rotation` (0 = landscape on this tablet profile).
- `consolePort` — even, 5554–5680. The adb serial is `emulator-<port>`. Use a different port per project AVD.
- `app.apk` — a path or `https` URL. Installed with `-r -g` when the package is not already installed; reinstall by
  hand (`emulator adb -- install -r -g …`) or clear the package when iterating.
- `app.activity` — an explicit activity makes `launch` use `am start -n`; otherwise it uses the launcher intent.
- `snapshots.*` — the names `setup` writes and `start` boots from.
- `hooks.*` — shell commands. `afterStart` runs after `setup`, `start` and `restore`; `configure` runs in the login
  hand-off before `ready` is saved. Other names are only run by `emulator hook <name>`.

The config's filename is the project key: the lock, AVD default, systemd units (`emu-<key>-emulator`,
`emu-<key>-display`) and window title all derive from it. The default key is the main worktree's directory name, so
every linked worktree of a repository shares one project; `EMULATOR_PROJECT` overrides the name. `EMULATOR_CONFIG`
points at another file; `EMULATOR_HOME` moves the whole harness home.

## Hook environment

```
EMULATOR_HOME, EMULATOR_CONFIG, EMULATOR_ROOT   # paths
EMULATOR_AVD, EMULATOR_SERIAL, EMULATOR_ADB
ANDROID_HOME, ANDROID_SDK_ROOT, ANDROID_AVD_HOME
```

Hooks run with `sh -c "<command> <quoted args>"` in the project root (`EMULATOR_ROOT`), inheriting stdio. A non-zero
exit fails the command. The harness does not set `EMULATOR_PROJECT` for hooks: it names the project, so a nested
`emulator` call resolves the same config instead of treating the root path as a slug.

## Locking and holds

- `flock` on `emu-<slug>.lock`; `emu-<slug>.owner` records kind (command/hold), checkout, pid, what and since;
  `emu-<slug>.used` carries the last-use time for the idle timeout.
- A command re-execs itself under `flock`, and records and removes the owner entry around its run.
- A hold spawns a detached `flock … emulator __keep-hold` keeper; the keeper owns the lock and exits on `release`
  (SIGTERM), or when nothing has touched it for the idle minutes.
- A command from the holding checkout runs in that process instead of re-execing, and refreshes the idle clock. It
  leaves the hold's owner entry intact, so `status` from another checkout still reports the hold.
- Commands from other checkouts print who holds it, block, and run when it frees.

## How screenshot, UI and input work

- `ui` runs `uiautomator dump /sdcard/emu-window.xml`, pulls it with `exec-out cat`, and flattens the `<node>` tags.
  The text listing shows clickable elements, text fields and text that stands on its own. It drops wrappers with no
  text or description (their resource id alone, e.g. `Screen.*` or `Component.*`) and labels that repeat the clickable
  element they sit in. `--all` lists every visible node with a label; `--json` keeps every visible node.
- `fill` hides the keyboard (`dumpsys input_method` → `mInputShown`), scrolls looking for the field, taps it, waits
  for focus, deletes the old text (`keyevent 67` per character), types (`input text`, spaces as `%s`), re-reads the
  screen and verifies the same field now holds the text. It remembers `label → resource-id` in
  `fields/<slug>.json`, because Android drops the placeholder from a field's accessibility label once it has text.
- `shot` writes the raw PNG from `adb exec-out screencap -p`; read the image, don't infer it from the tree alone.

## Display and VNC

- Requires the `agent-browser` skill's sway session (`~/.local/state/agent-browser/env`) and `agent-window` on PATH;
  `setup` then installs scrcpy 5.0.1 into the harness home.
- The mirror is the transient user unit `emu-<slug>-display`, restarted on failure because loading a snapshot drops
  its connection. `show` runs `agent-window show <output>`; VNC then shows that sway output.
- Without the agent-browser the emulator still runs (`-no-window`), just with nothing to watch.

## Troubleshooting

- **`emulator did not finish booting`** — `journalctl --user -u emu-<slug>-emulator -n 100`; `emulator status`.
- **Port in use** — another emulator or process on `consolePort`; `ss -ltn | grep <port>`, change the config.
- **App won't launch after a snapshot** — `emulator adb -- shell am force-stop <package>` then `launch`; or
  `restore base`.
- **Time is wrong in the app** — `restore` syncs the clock; if that failed, the image has no `su`/root:
  `emulator adb -- root` then `emulator adb -- shell date -u @$(date +%s)`.
- **Screen rotated** — `emulator adb -- shell settings put system user_rotation <0-3>`; snapshots keep the rotation
  they were saved with.
- **`uiautomator dump` says it could not get the idle state** — the screen is animating; retry, or `adb -- shell
  settings put global window_animation_scale 0` (start already disables animations).
- **Text field has no label** — `ui --json` gives its `resourceId`; `fill "id:<resourceId>" "text"`.
- **Snapshot save fails with `Disk quota exceeded`** — the AVD's data image is full or the host filesystem is;
  `df -h`, delete old snapshots (`adb -- emu avd snapshot delete <name>`), or move `EMULATOR_HOME`.
- **Hold stuck after a crash** — `emulator status` names the pid; if it is gone the next command takes the lock.
  Otherwise `emulator release` from that checkout, or kill the keeper pid.
- **Debug the harness** — `EMULATOR_DEBUG=1 emulator <command>` prints the stack.

## Design notes

- One config per project, one AVD per config, one lock per config. The SDK is shared so a second project only pays
  for its AVD and app.
- `start` boots from a snapshot and never saves over it (`-no-snapshot-save`); saving is always explicit, so an
  accidental run cannot destroy the logged-in state.
- Snapshots carry a stale wall clock, so every boot path syncs it before anything else runs.
- The default flow is deliberately thin: adb plus Android's own UI automation. Anything app-specific (dev-preview
  deeplinks, fixtures, log streaming, a faster automation client) belongs in a hook, not in the harness.
