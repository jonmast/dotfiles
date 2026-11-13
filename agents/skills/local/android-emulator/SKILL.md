---
name: android-emulator
description: A shared, headless Android emulator an agent drives and a human can watch or take over over VNC. Use when a task needs a real Android app (Shopify POS, a mobile app, an APK) running and interacted with, or when someone asks to test on an emulator, boot an AVD, take Android screenshots, tap/type through an app, or log in to an app once so later runs start logged in.
---

# Android emulator

One Android emulator per project on this Linux host (KVM), defined by a config file that lives **outside git**. The
agent drives it with adb, and a human can watch or take over on VNC. Snapshots mean setup and login happen once;
later runs boot straight into a usable app.

The harness is `scripts/emulator`. Use it by its full path unless you have added it to `PATH`:

```sh
E=~/.agents/skills/android-emulator/scripts/emulator
$E status
```

All state lives under `${EMULATOR_HOME:-~/.local/share/android-emulator}`: the Android SDK, the AVD, snapshots,
downloaded APKs and the per-project config in `projects/<slug>.json`. Nothing is written into the repository, so
worktrees and checkouts share one emulator and one app login. The project is named after the main worktree's
directory, so a linked worktree such as `~/.herdr/worktrees/kitty-hawk-pos-app/khk-46` uses the same config and
emulator rather than starting a second one.

## First run in a project

1. Create the project config, once. It is written outside the repo (note the printed path):

   ```sh
   $E init --package com.example.app --apk /path/to/app.apk   # --apk is optional
   $E status
   ```

   Edit the JSON for anything unusual: device size, API image, orientation, app package, hooks. See
   `reference.md`.

2. Install everything and boot. This downloads the SDK and a system image (roughly 1.5 GB) and creates the AVD, so
   give it 20–30 minutes:

   ```sh
   $E setup
   ```

   Add an APK later by setting `app.apk` (a path or an `https` URL) and running `$E setup` again, or
   `$E adb -- install -r -g /path/app.apk`.

3. If the app needs a login, hand off once — an agent cannot pass 2FA:

   ```sh
   $E hold --minutes 60 "login hand-off"
   $E show          # puts the emulator on VNC, prints the display
   ```

   Tell the user to open the agent-browser's VNC viewer (the same URL the `agent-browser` skill reports) and log in
   on the emulator. When they say it is done:

   ```sh
   $E configure     # runs hooks.configure (if any), saves the `ready` snapshot
   $E release
   ```

   From then on `$E start` and `$E restore` boot into that logged-in state. After the app updates, logs out, or its
   session expires, repeat the hand-off; `configure` replaces `ready`.

## Daily loop

```sh
$E hold --minutes 30 "walkthrough: checkout flow"   # wait for other agents, then own the emulator
$E start                                           # or restore [snapshot]
$E status                                          # lock, app version, snapshots, display
...
$E release
```

Take a hold for anything longer than one command; `hold` keeps the lock across commands, and the lock keeps two
agents from driving the same device. A single command takes the lock for its own lifetime. A hold ends on `release`
or after its idle minutes, whichever comes first.

## Driving the app

Read the screen before tapping; never guess coordinates from a screenshot when the accessibility tree has them:

```sh
$E ui                       # x,y [c e x] text | content-desc | resource-id  (c=clickable, e=text field, x=checked)
$E ui "checkout|total"      # filter by regex
$E ui --all                 # also layout wrappers such as Screen.* ids, and labels inside buttons
$E ui --json                # full bounds, class, resource id for scripting

$E tap 640 400
$E tap-text "Add to cart"   # taps the first visible element whose text/desc/id matches
$E wait "Order placed" --timeout 30

$E fill "Email" "a@example.com" "Password" "secret"
$E type "typed into the focused field"
$E key KEYCODE_BACK

$E shot /tmp/opencode/screen.png   # the ground truth: read the PNG
$E launch                          # config app.package
$E open "myapp://deeplink"         # app links, OAuth redirects, dev-preview URLs
$E adb -- shell dumpsys activity activities
```

`fill` finds fields by accessibility label, scrolls to them, taps, replaces existing text, and verifies the result.
If a label stops matching after the first fill (Android drops the placeholder once a field holds text), the harness
remembers that label's `resource-id`. As a last resort pass the id directly: `$E fill "id:com.example:id/email" "…"`.

For anything the harness does not cover, put it in a hook — a shell command in the project config, run in the project
directory with `EMULATOR_ROOT`, `EMULATOR_SERIAL`, `EMULATOR_ADB`, `EMULATOR_HOME` and `EMULATOR_AVD` set:

```sh
$E hook fixtures
$E adb -- shell am force-stop com.example.app
```

## Snapshots

- `base` — saved by `setup` after the app is installed. Never overwrite it with logged-in state.
- `ready` — saved by `configure`; `start` boots from this when it exists, else `base`.
- `$E save <name>` / `$E restore <name>` for anything else (checkout steps, seeded state).
- Restoring syncs the emulator clock: a resumed snapshot carries the clock it was saved with, which breaks token
  expiry and TLS. Don't skip it.
- Snapshots are big. Delete one with `$E adb -- emu avd snapshot delete <name>` when it is no longer useful.

## Watching and taking over

`$E show` mirrors the emulator into a window on the agent-browser's sway and points VNC at it. Leave it there when
you ask the user to look or act; the VNC viewer is the same one the `agent-browser` skill uses. `$E stop` takes the
emulator and its mirror down.

## Pitfalls

- **One driver at a time.** Take a hold before a multi-step walkthrough; commands from other checkouts block and say
  who holds the emulator. `status` shows the holder.
- **The keyboard covers fields.** `fill` hides it before tapping; a raw `tap` at a coordinate may land on a key
  instead.
- **`uiautomator dump` is not instant.** Each `ui`/`wait` read is about a second. Flows that animate need `wait`, not
  a fixed sleep, where possible.
- **Some screens expose no tree** (games, Flutter/Surface views, secure screens). Fall back to `shot` and `tap x y`.
- **`type` is ASCII-ish.** `%s` handles spaces; emoji and newlines may not arrive. Set text through a deeplink,
  clipboard, or the app's own import path if it matters.
- **`tap-text` echoes what it tapped.** The `[emu] Tapped "9"` line goes to stderr, so tapping a PIN or password
  digit prints it. Redirect stderr (`$E tap-text 9 2>/dev/null`) or tap inside a hook when the digits are secret.
- **The app may be running from a stale snapshot.** After installing a new build, `$E restore base` or
  `$E adb -- shell am force-stop <package>` before testing.
- **Two emulators, one port.** One AVD per project, each on its own `consolePort`. Don't start two on 5580.
- **Disk.** An AVD is several GB and snapshots grow it. Check `df -h` before saving many.
- Emulator logs: `journalctl --user -u emu-<slug>-emulator`, and `$E adb -- logcat -d`.

## Project config outside git

`$E init` writes `~/.local/share/android-emulator/projects/<project-name>.json`. Keep it there: it names the dev store
or account, APK paths and hooks, which differ per machine. If the user explicitly wants the config committed, set
`EMULATOR_CONFIG=/abs/path/emulator.json` (the lock and AVD follow that file's name), and commit that one file.

See `reference.md` for every command, every config field, hook contracts and troubleshooting.
