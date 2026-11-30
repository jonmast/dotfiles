# Sandboxing AI Coding Agents on Linux (late 2026): Research for opencode + pi on NixOS

**Researcher:** subagent (read-only investigation against primary sources)
**Date:** 2026-11-09
**Target:** Diogenes (NixOS flake, home-manager as a NixOS module, chezmoi). Wants one isolation approach that works for **both** opencode (the `opencode2` v2 build installed by `opencode-update`) and **pi** (`pi-coding-agent` from nixpkgs, `nix/home/common.nix`). Rootless Podman is already enabled (`nix/nixos/diogenes.nix`, `virtualisation.podman`), `kvm-amd` is loaded, kernel is `linuxPackages_latest`, and `programs.nix-ld.enable = true`.
**Status:** Research only. No files were modified except this document.

> **Method note.** Repo identity, stars, and push dates come from the GitHub REST API
> (`api.github.com/repos/...`), queried on 2026-11-09. Behaviour claims were checked
> against READMEs and docs in the owning repos, and in some places against source:
> shallow clones of `earendil-works/pi`, `anthropics/sandbox-runtime` and
> `~alexdavid/jail.nix` in `/tmp/sbxresearch`. nixpkgs availability and versions come
> from `pkgs/by-name/**/package.nix` on `nixos-unstable`. Community posts (HN, Reddit,
> blogs) are cited **only as adoption signals** and are labelled *[community]*.
> Anything not checked against a primary source is labelled *[unverified]*.

---

## TL;DR

- **Agent identities (verified):**
  - **opencode** is `anomalyco/opencode`. `sst/opencode` redirects there. It has about 226k stars and was pushed today. Its default branch is `dev`, and v2 lives on `v2` ([repo](https://github.com/anomalyco/opencode)).
  - **pi** is now **`earendil-works/pi`**. `badlogic/pi-mono` redirects there. It has about 121k stars, and its npm package is **`@earendil-works/pi-coding-agent`** (1.5.0). The old **`@mariozechner/pi-coding-agent` is deprecated** at 0.73.1 with the notice "please use @earendil-works/pi-coding-agent instead" ([npm](https://registry.npmjs.org/@mariozechner/pi-coding-agent), [README](https://github.com/earendil-works/pi)).
- **Neither agent has an OS-level sandbox built in.**
  - opencode has only an approval system (`permission`: allow/ask/deny, plus `external_directory`) ([permissions.mdx](https://github.com/anomalyco/opencode/blob/dev/packages/web/src/content/docs/permissions.mdx)).
  - pi says so directly: *"Pi does not include a built-in permission system … If you need stronger boundaries, containerize or sandbox Pi"* ([README](https://github.com/earendil-works/pi#permissions--containerization)). It ships a [containerization guide](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/containerization.md) covering Docker, Docker Sandboxes, NVIDIA OpenShell, and a Gondolin micro-VM extension.
- **What people use on Linux in late 2026**, roughly in order of how often they come up:
  1. **bubblewrap wrappers.** These include Anthropic's `srt`, the agent plugins built on it, and on Nix, **jail.nix / jailed-agents**.
  2. **Containers.** Plain Docker/Podman, devcontainers, and wrappers such as yolobox and claudebox.
  3. **microVMs.** Docker Sandboxes (`sbx`), microvm.nix, Gondolin, OpenShell.
  4. Cloud sandboxes (E2B and others).

  Codex's own Linux sandbox has **moved from Landlock to bubblewrap**. Landlock is now "legacy" there ([codex linux-sandbox README](https://github.com/openai/codex/blob/main/codex-rs/linux-sandbox/README.md)).
- **Recommendation for Diogenes:**
  - **Top pick: a jail.nix (bubblewrap) wrapper around each whole agent.** Use the `jailed-agents` flake, which already ships `makeJailedOpencode2` and `makeJailedPi`, or plain jail.nix declared in the dotfiles flake. It is NixOS-native (it binds only the agent's store closure), works with TUIs, needs no daemon, and is maintained daily.
    - Its weakness is that **network is all-or-nothing**. Credentials stay protected by keeping them out of the jail rather than by filtering egress.
  - **Runner-up: microvm.nix VMs.** Use these for unattended or "yolo" runs where you want a separate kernel and host-enforced egress rules. The cost is more setup, and you interact over SSH or a serial console.
  - **Not recommended as the outer wrapper: Anthropic `srt`.** It has the best egress allowlist and credential masking, but on Linux it always passes `--new-session`. An **open** bug means a sandboxed TUI never gets `SIGWINCH`, so it keeps its launch size ([#642](https://github.com/anthropics/sandbox-runtime/issues/642)). Ctrl-C is also delivered twice ([#603](https://github.com/anthropics/sandbox-runtime/issues/603)). It works better as a per-bash-command layer through agent plugins.
  - **Docker Sandboxes** is the best turnkey option and supports both opencode and pi. It only officially supports **Ubuntu 24.04+** on Linux, requires a Docker login, and is not in nixpkgs.

---

## 1. Agent-native controls

### 1a. opencode (`anomalyco/opencode`)

- **Permissions only, no OS sandbox.**
  - `permission` rules resolve to `allow`, `ask` or `deny` for `read`, `edit`, `glob`, `grep`, `bash` (matched against parsed commands), `task`, `skill`, `webfetch`, and so on. `external_directory` covers paths outside the cwd.
  - `--auto` approves everything that isn't explicitly denied.
  - Source: [permissions.mdx](https://github.com/anomalyco/opencode/blob/dev/packages/web/src/content/docs/permissions.mdx).
  - The source trees on `dev` and `v2` contain no `sandbox`, `bwrap` or `landlock` modules, only `permission` code (GitHub tree listing, 2026-11-09).
- **Paths you need to bind into any sandbox:**
  - `~/.config/opencode` holds config, agents, commands, plugins, skills and themes ([config.mdx](https://github.com/anomalyco/opencode/blob/dev/packages/web/src/content/docs/config.mdx)).
  - `~/.local/share/opencode` holds `auth.json`, `mcp-auth.json`, logs and sessions ([cli.mdx](https://github.com/anomalyco/opencode/blob/dev/packages/web/src/content/docs/cli.mdx), [mcp-servers.mdx](https://github.com/anomalyco/opencode/blob/dev/packages/web/src/content/docs/mcp-servers.mdx), [troubleshooting.mdx](https://github.com/anomalyco/opencode/blob/dev/packages/web/src/content/docs/troubleshooting.mdx)).
  - `opencode debug paths` prints the actual directories ([troubleshooting.mdx](https://github.com/anomalyco/opencode/blob/dev/packages/web/src/content/docs/troubleshooting.mdx)).
  - jailed-agents' v2 builder also binds `~/.opencode`, `~/.local/state/opencode` ([opencode2.nix](https://github.com/andersonjoseph/jailed-agents/blob/main/lib/agents/opencode2.nix)). Also bind `~/.cache/opencode` *[unverified for v2; an srt user binds it, [community](https://blog.guillaumea.fr/post/sandboxing-opencode-ai-agents-bubblewrap-srt/)]*.
- **Network:** opencode honours `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY`. **The TUI talks to a local HTTP server, so you "must bypass the proxy" for localhost** ([network.mdx](https://github.com/anomalyco/opencode/blob/dev/packages/web/src/content/docs/network.mdx)). Bun's `fetch` reads these variables on every request ([Bun fetch docs](https://github.com/oven-sh/bun/blob/main/docs/runtime/networking/fetch.mdx)).
- **Official image:** `ghcr.io/anomalyco/opencode` is Alpine with `ripgrep` and the musl binary. The image also provides `opencode2` ([index.mdx](https://github.com/anomalyco/opencode/blob/dev/packages/web/src/content/docs/index.mdx), [packages/cli/Dockerfile](https://github.com/anomalyco/opencode/blob/dev/packages/cli/Dockerfile)).
- **Community sandbox plugins** wrap only the `bash` tool and are built on `srt`:
  - `opencode-sandbox` ([isanchez31/opencode-sandbox-plugin](https://github.com/isanchez31/opencode-sandbox-plugin): 70★, last pushed 2026-09-19).
  - `@hamzaabili/opencode-sandbox` (3★, new; [repo](https://github.com/Hamza-Abili/opencode-sandbox)).
  - The ecosystem page also lists `opencode-daytona` ([ecosystem.mdx](https://github.com/anomalyco/opencode/blob/dev/packages/web/src/content/docs/ecosystem.mdx)). Note that **`daytonaio/daytona` was archived in July 2026** (GitHub API: `archived: true`, pushed 2026-07-24), though `daytona/integrations` is still active.
- **Local note:** `opencode2` lives in a dedicated profile at `~/.local/state/nix/profiles/opencode2`, outside the system build (`nix/home/scripts/opencode-update.sh`). Any jail must reach that profile's store path, not a build-time closure. See §7.

### 1b. pi (`earendil-works/pi`)

- **No permission system by design** ([README](https://github.com/earendil-works/pi#permissions--containerization)). Extensions can gate tool calls, for example the shipped [`permission-gate.ts`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/examples/extensions/permission-gate.ts), which uses regex prompts for `rm -rf`, `sudo` and `chmod 777`. That is not a security boundary.
- **The official containerization guide** ([containerization.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/containerization.md)) offers:
  - Plain Docker, with a named volume for `/root/.pi/agent`. It warns: *"Do not mount the host's `~/.pi/agent` unless the container should have access to your host Pi configuration and credentials."*
  - Docker Sandboxes, via `sbx run --kit docker.io/sbx/pi-kit:latest pi`, where the credential is kept on the host and swapped in by a proxy.
  - NVIDIA OpenShell.
  - A **Gondolin** extension that keeps pi on the host and routes `read`, `write`, `edit`, `bash`, `grep`, `find` and `ls` into a local micro-VM. The guide warns that commands **inherit host env vars**, so it is not a credential boundary.
- **Paths:** `~/.pi/agent` holds `auth.json`, `settings.json`, `models.json`, themes, tools, `bin/` and sessions. Override it with `PI_CODING_AGENT_DIR` and `PI_CODING_AGENT_SESSION_DIR` (source: `packages/coding-agent/src/config.ts`, `getAgentDir()`). jailed-agents binds `~/.pi` ([pi.nix](https://github.com/andersonjoseph/jailed-agents/blob/main/lib/agents/pi.nix)).
- **Network:** pi installs an undici **`EnvHttpProxyAgent`** as the global dispatcher, so it honours `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY`. A `httpProxy` setting exports those variables (source: `packages/coding-agent/src/core/http-dispatcher.ts`, `settings-schema.ts`). This matters for proxy-based egress filtering, since Node's built-in fetch does *not* read these variables by default.
- **pi now has MCP** (`pi mcp add|remove|list|login|logout`; [docs/cli.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/cli.md)). MCP-based tools such as container-use are therefore usable with pi as well.
- **Community sandbox extensions** are numerous and almost all wrap `srt`/bubblewrap around `bash`:
  - `pi-sandbox` ([carderne/pi-sandbox](https://github.com/carderne/pi-sandbox): 303★, v0.8.0, pushed 2026-11-05) uses a **fork** of srt (`@carderne/sandbox-runtime`) and adds interactive permission prompts.
  - Others include `@erichll/pi-sandbox`, `@yandy0725/pi-sandbox` (bwrap/landlock/seatbelt), `pi-better-sandbox` and `pi-permission-modes` (npm search, 2026-11-09).

### 1c. Anthropic Sandbox Runtime (`srt`)

- **Identity:** the repo moved from `anthropic-experimental` to **`anthropics/sandbox-runtime`**. It has 7.0k★, the latest release is v0.0.81 (2026-10-20), and the npm package is `@anthropic-ai/sandbox-runtime` ([repo](https://github.com/anthropics/sandbox-runtime)). It is labelled a *"Beta Research Preview."*
- **Wraps arbitrary processes: yes.** For example, `srt --settings f.json <cmd>` ([README](https://github.com/anthropics/sandbox-runtime#as-a-cli-tool)).
- **Linux mechanism:**
  - It uses bubblewrap with `--unshare-net`, so the child has **no network namespace route**. All traffic goes through HTTP and SOCKS5 proxies on the host, which are reached over Unix sockets bind-mounted into the sandbox and bridged with `socat`.
  - Domain allow and deny lists are enforced at the proxy.
  - A seccomp filter blocks creating new `AF_UNIX` sockets and `io_uring`.
  - Reads are deny-then-allow, writes are allow-only, and there are **mandatory write-denies** on `.bashrc`, `.zshrc`, `.gitconfig`, `.git/hooks`, `.git/config` and similar.
  - Source: [README "How it works", "Unix Socket Restrictions", "Mandatory Deny Paths"](https://github.com/anthropics/sandbox-runtime).
- **Credential masking:** the `credentials.envVars` and `credentials.files` options withhold a secret, or replace it with a sentinel that the proxy swaps back **only for `injectHosts`** ([README "Other Configuration"](https://github.com/anthropics/sandbox-runtime#other-configuration)). Of all the local wrappers reviewed here, srt and Docker Sandboxes are the only ones that keep LLM API keys out of the agent's address space.
- **Known Linux limits:**
  - **Network filtering depends on the program honouring the proxy env vars** ([Known Limitations](https://github.com/anthropics/sandbox-runtime#known-limitations-and-future-work)). Both opencode and pi do (§1a, §1b).
  - srt **always** adds `--new-session --die-with-parent` (source: `src/sandbox/linux-sandbox-utils.ts:3611`). This causes the two open issues:
    - [#642](https://github.com/anthropics/sandbox-runtime/issues/642): *"Linux: sandboxed TUI never receives SIGWINCH (bwrap `--new-session`), so it keeps its launch size."*
    - [#603](https://github.com/anthropics/sandbox-runtime/issues/603): Ctrl-C reaches the command twice.
  - TTY passthrough feature request [#76](https://github.com/anthropics/sandbox-runtime/issues/76) and PR [#77](https://github.com/anthropics/sandbox-runtime/pull/77) are still open.
  - **So srt can wrap opencode or pi, but resizing the terminal will not reflow the TUI.**
  - People do run whole opencode under srt *[community: [guillaumea.fr, Jul 2026](https://blog.guillaumea.fr/post/sandboxing-opencode-ai-agents-bubblewrap-srt/)]*. That post also reports that `allowUnixSockets` path-scoping is effectively ignored on Linux, so reaching `nix-daemon` requires `allowAllUnixSockets: true` *[community claim; consistent with the README's seccomp design]*.
- **NixOS:** **`pkgs.sandbox-runtime` 0.0.81** is in nixpkgs, wrapped with `bubblewrap`, `socat`, `ripgrep` and `which` on PATH ([package.nix](https://github.com/NixOS/nixpkgs/blob/nixos-unstable/pkgs/by-name/sa/sandbox-runtime/package.nix)). NixOS has no Ubuntu-style AppArmor userns restriction to work around.

### 1d. OpenAI Codex sandbox (for comparison)

- Codex's `codex-linux-sandbox` now uses **bubblewrap as the default filesystem sandbox, plus in-process seccomp**. Landlock is kept only as the "legacy" option and is **rejected** for filesystem-restricted policies *"because it cannot isolate app-server Unix sockets."*
- It prefers a system `bwrap` found on PATH and falls back to a bundled one. Network restriction is done with `--unshare-net`, or with a managed-proxy TCP→UDS→TCP bridge.
- Source: [codex-rs/linux-sandbox/README.md](https://github.com/openai/codex/blob/main/codex-rs/linux-sandbox/README.md).
- **Takeaway:** in 2026 the two major vendors have converged on **bubblewrap + seccomp + a proxy for egress**. Codex's helper is built around Codex's own policy model; it is not marketed as a general-purpose wrapper.

---

## 2. Lightweight process sandboxes

| Tool | Status (GitHub API, 2026-11-09) | nixpkgs | Notes for agents |
|---|---|---|---|
| **bubblewrap** | 9.4k★, pushed 2026-10-14 ([repo](https://github.com/containers/bubblewrap)) | `bubblewrap` 0.13.1 | The substrate under Flatpak, srt, Codex and jail.nix. Unprivileged via user namespaces, which are allowed on NixOS by default. No egress filtering of its own: `--unshare-net` or nothing. |
| **jail.nix** | Last commit 2026-09-08, mirrored to Codeberg (`git clone`) | flake (`sourcehut:~alexdavid/jail.nix`) | Nix library of bwrap combinators. Details in §5. |
| **firejail** | 7.7k★, pushed today ([repo](https://github.com/netblue30/firejail)) | `firejail` 0.9.80, plus the `programs.firejail` NixOS module | setuid-root and profile-driven. Has no agent-specific profiles; bwrap-based tools have taken over this niche *[assessment]*. |
| **landrun** (Landlock) | 2.3k★, pushed 2026-10-16 ([repo](https://github.com/Zouuup/landrun)) | `landrun` 0.1.17 | Kernel ≥6.7 for TCP rules. Network rules are **port-based, not domain-based** (`--connect-tcp 443`), so you cannot allow only the LLM API host. No mount namespace, so paths must be enumerated; on NixOS that means `--rox /nix/store`. Easy to apply to a TUI because there is no new session. |
| **nsjail** | 4.2k★, pushed 2026-10-28 ([repo](https://github.com/google/nsjail)) | `nsjail` 3.6 | Namespaces, cgroups, seccomp (Kafel). Aimed at CTF-style or server jails. No agent ecosystem found. |
| **systemd-run / nspawn** | — | built in | `systemd-run --user -p ProtectHome=… -p IPAddressAllow=…` can filter by **IP**, not by domain *[standard systemd; untested here]*. NixOS containers (`containers.<name>`) are nspawn-based. See §5. |

Agent-specific bwrap wrappers *[community / adoption signals]*:

- the bash-only plugins in §1a and §1b
- `grigio/sandbox-bwrap-nix` (14★, [repo](https://github.com/grigio/sandbox-bwrap-nix))
- `ai-jail` (crates.io)
- `sandbox-run` (Codeberg)
- a May 2026 gist listing dozens of these ([wincent gist](https://gist.github.com/wincent/2752d8d97727577050c043e4ff9e386e))
- a Reddit user who runs pi under hand-rolled bwrap ([r/LocalLLaMA](https://www.reddit.com/r/LocalLLaMA/comments/1sunkcq/pidev_coding_agent_as_no_sandbox_by_default/))

---

## 3. Containers

- **Plain Docker or Podman.** Both agents document it: pi in [containerization.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/containerization.md), opencode through `ghcr.io/anomalyco/opencode`.
  - It isolates the filesystem (only bind mounts are visible), processes, and optionally the network (`--network none`).
  - It does **not** filter egress by domain unless you add a proxy container.
  - The TUI works with `-it`.
  - Diogenes already has rootless Podman with `dockerCompat`, so `docker run` works today.
  - The friction is toolchain duplication: the image needs every compiler the agent will run *[community: the guillaumea.fr post]*.
- **Docker Sandboxes (`sbx`).**
  - Each sandbox is a **microVM** with its own Docker daemon. All outbound TCP goes through a host proxy that enforces network policy and **injects credentials so the agent only ever sees a sentinel**. The workspace is shared over virtiofs at the same absolute path ([architecture](https://docs.docker.com/ai/sandboxes/architecture/)).
  - **opencode is a first-class agent** (`sbx run opencode`, template `docker/sandbox-templates:opencode`; [agents/opencode](https://docs.docker.com/ai/sandboxes/agents/opencode)). **pi is available as a community kit** (`docker/sbx-kits-contrib/pi`; [repo](https://github.com/docker/sbx-kits-contrib)).
  - Sandboxes **do not pick up user-level config**, only project-level config ([agents/opencode](https://docs.docker.com/ai/sandboxes/agents/opencode)).
  - **Linux support is officially Ubuntu 24.04 or later** with KVM and the `kvm` group, and **`sbx login` (Docker OAuth) is required** ([install](https://docs.docker.com/ai/sandboxes/install/)).
  - Release v0.53.0-rc2 (2026-11-06) ships `.deb`/`.rpm` packages and a generic `DockerSandboxes-linux-amd64.tar.gz` ([sbx-releases](https://github.com/docker/sbx-releases/releases)). It is not in nixpkgs. Running the generic tarball on NixOS through nix-ld is *[unverified]*.
- **devcontainer CLI.** `devcontainers/cli` has 3.0k★ and is in nixpkgs as `devcontainer` 0.89.0. It is good for reproducible images, but it is not a security design in itself, since isolation depends on the mounts and network you configure.
- **container-use (Dagger).** 4.1k★, last pushed 2026-09-21, marked **"stability: experimental"** ([repo](https://github.com/dagger/container-use)).
  - It is an MCP server that gives the agent containerized environments, each on its own git branch.
  - Only the agent's *tool calls* run in containers. The agent process itself stays on the host.
  - It is not in nixpkgs.
- **Agent container wrappers** *[adoption signals]*:
  - `finbarr/yolobox` (657★, pushed 2026-11-01). Supports OpenCode and Pi by name, and does not mount home by default ([README](https://github.com/finbarr/yolobox)).
  - `RchGrav/claudebox` (1.2k★, Claude-focused).
  - `textcortex/claude-code-sandbox` is **archived**.
  - `mattolson/agent-sandbox` (213★).
- **toolbox / distrobox are not sandboxes.** Distrobox says: *"Isolation and sandboxing are **not** the main aims of the project"* and it shares `$HOME` ([distrobox docs/README.md](https://github.com/89luca89/distrobox/blob/main/docs/README.md)). Do not use them for this.
- **Stronger container runtimes on NixOS:**
  - The **gVisor** (`runsc`) runtime is in nixpkgs (`gvisor` 20260406.0). The NixOS Podman module's `virtualisation.podman.extraRuntimes` option uses `pkgs.gvisor` as its example ([podman module](https://github.com/NixOS/nixpkgs/blob/nixos-unstable/nixos/modules/virtualisation/podman/default.nix)).
  - **crun is built with libkrun by default** in nixpkgs (`withLibkrun ? lib.meta.availableOn …`; [crun package.nix](https://github.com/NixOS/nixpkgs/blob/nixos-unstable/pkgs/by-name/cr/crun/package.nix)). That makes `podman run --runtime krun` (a microVM per container) plausible on Diogenes *[unverified on this host]*.

---

## 4. microVMs

- **microvm.nix** (`microvm-nix/microvm.nix`, renamed from `astro/microvm.nix`; 3.1k★, pushed 2026-11-02; [README](https://github.com/microvm-nix/microvm.nix)).
  - It declares NixOS guests as flake `nixosConfigurations` and runs them as host systemd services.
  - It supports 8 hypervisors (qemu, cloud-hypervisor, firecracker and others).
  - The guest can **mount the host's `/nix/store` read-only** and share directories over virtiofs or 9p. Firecracker supports neither virtiofs nor 9p; cloud-hypervisor lacks 9p.
  - Networking uses TAP interfaces, or qemu user networking.
  - Egress control lives on the host as nftables rules on the bridge, enforced outside the guest kernel.
  - This is the **canonical NixOS agent VM setup** *[community: [Stapelberg, "Coding Agent VMs on NixOS with microvm.nix", 2026-02-01](https://michael.stapelberg.ch/posts/2026-02-01-coding-agent-microvm-nix/), [HN](https://news.ycombinator.com/item?id=46844410), [devctrl.blog follow-up](https://devctrl.blog/posts/maximum-security-confinement-for-your-ai-agents-with-microvm-nix/)]*.
  - The Stapelberg pattern uses a bridge with NAT, shares the workspace dir plus the host store plus a separate agent-state dir, puts an overlay disk in `/var/lib/microvms/<name>`, and SSHes in to drive the agent.
- **Gondolin** (`earendil-works/gondolin`, the pi authors' org; 2.4k★, pushed today; [README](https://github.com/earendil-works/gondolin)).
  - It runs local micro-VMs on **libkrun** when `/dev/kvm` is available, and QEMU otherwise.
  - It provides a programmable HTTP/TLS egress allowlist and **secret injection by placeholder**.
  - It currently works best with pi through the tool-routing extension. Running opencode inside its Alpine guest would need a custom image *[unverified]*. It is not in nixpkgs.
- **NVIDIA OpenShell** (21.3k★, pushed today; [README](https://github.com/NVIDIA/OpenShell)).
  - A gateway plus sandbox runtime with filesystem, process, network and credential policies and inference routing. Its quickstart runs **OpenCode**, and pi documents `openshell sandbox create --from pi`.
  - It needs Docker, Podman or host virtualization.
  - nixpkgs has `openshell` **0.0.116** (CLI only), while upstream is announcing **0.1.x**, so expect some lag.
  - It is heavyweight and aimed at fleets.
- **Others:**
  - `libkrun` / `krunvm`: nixpkgs has `libkrun` 1.19.7, `krunvm` 0.2.6, and `muvm` 0.6.0.
  - `firecracker` 1.16.1, `cloud-hypervisor` 54.0, and `kata-runtime` 3.32.0 are all in nixpkgs. No NixOS kata module was found at the expected path *[unverified]*.
  - `boxlite-ai/boxlite` has 2.6k★.
  - `superradcompany/microsandbox` has 9.0k★.
  - `kubernetes-sigs/agent-sandbox` is for clusters, not workstations.
- **Cloud (brief):** E2B is active (14.8k★). Daytona's main repo is **archived** (see §1a). Vercel, Cloudflare and Fly Sprites are also used. None of these are local.

---

## 5. Nix-specific approaches

- **jail.nix.** Source: `sourcehut:~alexdavid/jail.nix`, mirrored on Codeberg. It was presented at NixCon 2025, and the last commit is 2026-09-08 (from a clone).
  - It turns a derivation into a bwrap-wrapped script using combinators such as `network`, `mount-cwd`, `readwrite`, `readonly`, `fwd-env`, `gui`, `gpu`, `persist-home`, `no-new-session`, `add-pkg-deps` and `add-seccomp`.
  - **By default it binds only the runtime closure of `/nix/store`** (`bind-nix-store-runtime-closure`, `includedInBasePermissions = true`). This is the property that makes it more NixOS-native than srt or containers.
  - `network` shares the host net namespace and binds the resolver and TLS files. **It does no domain filtering.**
  - It uses `--new-session` by default; `no-new-session` turns it off for TUIs (source: `lib/combinators/*.nix`).
- **jailed-agents** (`andersonjoseph/jailed-agents`; 134★, auto-updated, merged today; [README](https://github.com/andersonjoseph/jailed-agents)).
  - It ships ready-made builders: **`makeJailedOpencode`, `makeJailedOpencode2`, `makeJailedPi`**, plus claude-code, codex, crush, goose, hermes-agent and omp. Packages come from `numtide/llm-agents.nix`.
  - Defaults are a 15-tool base, `network`, `time-zone`, `no-new-session`, the agent's config dirs as read-write, and the cwd.
  - Options include `extraPkgs`, `extraReadwriteDirs`, `extraReadonlyDirs`, `env`, `fwdEnv`, `enableNix` (read-write nix-daemon socket), `enableOpenUrls` (a FIFO relay to the host browser for OAuth logins), `enableGitWorktrees`, `extraJailOptions`, and `pkg` overrides.
  - There is a write-up from codecentric *[community]*. Reddit and dev.to posts by the author are adoption signals.
- **numtide/llm-agents.nix** (formerly `nix-ai-tools`; 2.3k★, updated daily) is the package source jailed-agents uses. nixpkgs itself has `opencode` 2.2.5 and `pi-coding-agent` 1.5.0.
- **nixpak** (684★) is Flatpak-style runtime sandboxing for Nix. It is a GUI-app focus and not agent-specific.
- **NixOS containers** (`containers.<name>`, systemd-nspawn) share the host kernel. Combined with `privateNetwork` and host nftables they give IP-level egress control, but most people now choose microvm.nix when they want that much separation *[assessment]*.
- **microvm.nix** is covered in §4.

---

## 6. Comparison

Egress filtering:

- **Domain** means filtering by hostname, for example allowing only the LLM API.
- **Port** means filtering by TCP port only.
- **All/none** means the network is either shared or off.

| Option | Isolates | Egress filtering | Keeps API keys out of the agent | TUI (opencode/pi) | Both agents? | nixpkgs | Maintenance | NixOS fit |
|---|---|---|---|---|---|---|---|---|
| opencode `permission` | nothing at OS level | none | no | native | opencode only | – | core feature | n/a |
| **srt (whole agent)** | FS (ro root, deny-read home), net (no netns), unix sockets, pid | **domain** (proxy) | **yes** (mask + inject) | **resize broken (#642), double Ctrl-C (#603)** | yes | `sandbox-runtime` 0.0.81 | active, beta | good; needs `allowAllUnixSockets` for nix-daemon *[community]* |
| srt via plugins (bash only) | only the `bash` tool | domain | no (the agent process holds keys) | native | separate plugins per agent | via npm | community | ok |
| **jail.nix / jailed-agents** | FS (store closure + cwd + config dirs), pid, ipc, uts | all/none | partially: no `~/.ssh` or `~/.config/gh`, but the agent's own `auth.json` is inside | **works** (`no-new-session`) | **yes** (`makeJailedOpencode2`, `makeJailedPi`) | flake inputs | jail.nix 2026-09, jailed-agents daily | **best** |
| landrun | FS (Landlock), TCP/UDP ports | port | no | works | yes | `landrun` 0.1.17 | active | ok; must allow `/nix/store` |
| firejail | FS, net, seccomp | all/none, or iface | no | works | yes (no profiles) | yes + module | active | setuid-root |
| Podman container | FS, pid, net | all/none (proxy is DIY) | no (env or mounted auth) | works (`-it`) | yes (both document it) | already enabled | mature | toolchain duplication; Nix inside the image is awkward |
| Podman + gVisor / krun | + syscall / VM boundary | as above | no | works *[unverified]* | yes | `gvisor`, `crun`+libkrun | mature | `extraRuntimes` |
| **Docker Sandboxes (`sbx`)** | microVM, own dockerd | **domain** (host proxy) | **yes** (sentinel + inject) | works (official opencode, pi kit) | yes | **no** | very active | **unsupported distro**; login required |
| container-use | tool calls only, in containers | container network | no | native (MCP) | via MCP | no | experimental, last push 2026-09 | needs Dagger/engine |
| **microvm.nix** | separate kernel; FS only via explicit shares | IP/nft on host (domain via a host proxy) | yes if keys stay on the host proxy *[DIY]* | via SSH or console | yes | flake | active | **native** |
| Gondolin | micro-VM (libkrun/QEMU) | **domain** + hooks | yes (placeholders) | pi: tools routed, TUI on host | pi (extension); opencode *[unverified]* | no | active | npm only |
| OpenShell | container or VM sandbox + policy | domain + inference routing | yes | yes | yes (both documented) | 0.0.116 (behind) | very active | heavy |

---

## 7. Recommendation for Diogenes

### Top pick: jail.nix (bubblewrap) wrappers for whole agents, declared in this flake

**Why this one:**

1. It works with **both** agents today; `jailed-agents` ships `makeJailedOpencode2` and `makeJailedPi`.
2. **TUIs behave**, because `no-new-session` is set. Turning off `--new-session` is acceptable on Diogenes because nixpkgs kernels from 6.2 on set `LEGACY_TIOCSTI = no` ([common-config.nix](https://github.com/NixOS/nixpkgs/blob/nixos-unstable/pkgs/os-specific/linux/kernel/common-config.nix)), which removes the TIOCSTI keystroke-injection risk that `--new-session` guards against.
3. It is Nix-native: only the agent's store closure is visible, with no daemon and no image to maintain.
4. It hides `~/.ssh`, `~/.config/gh`, `~/.aws`, kwallet sockets, other projects, and the restic and sops material, which removes the "private data" leg of the lethal trifecta.

**What it does not do:**

- Domain egress filtering. Network is shared.
- Protecting the agent's own LLM credentials. These sit in `~/.local/share/opencode/auth.json` and `~/.pi/agent/auth.json` inside the jail. Exfiltrating them is the remaining risk, so use scoped or low-limit API keys.
- Separating the agent from the devenv DBs in `~/envs`. They are still reachable on localhost because the net namespace is shared. That is convenient, but it is also an exposure.

**Setup sketch** (untested; module names are illustrative):

```nix
# flake.nix — new input
inputs.jailed-agents.url = "github:andersonjoseph/jailed-agents";
# (it pulls jail.nix + llm-agents.nix; optionally add numtide's cache from its nixConfig)

# nix/home/agent-jails.nix (new, imported from nix/home/default.nix)
{ pkgs, inputs, ... }:
let
  ja = inputs.jailed-agents.lib.${pkgs.system};
  inherit (ja.internals.jail) combinators;

  # opencode2 is installed out-of-band in its own profile (opencode-update), so
  # jail a tiny launcher instead of a build-time package and expose the store.
  opencode2Launcher = pkgs.writeShellScriptBin "opencode2" ''
    exec "$HOME/.local/state/nix/profiles/opencode2/bin/opencode2" "$@"
  '';
in {
  home.packages = [
    (ja.makeJailedOpencode2 {
      name = "jopencode";
      pkg = opencode2Launcher;
      extraReadonlyDirs = [ "~/.local/state/nix/profiles" ];
      extraReadwriteDirs = [ "~/.cache/opencode" ];       # plugin installs [verify with `opencode debug paths`]
      extraJailOptions = [ (combinators.readonly "/nix/store") ];  # profile closure isn't known at build time
      extraPkgs = with pkgs; [ nodejs python3 gnumake gcc ];
      enableOpenUrls = true;                               # OAuth logins via host browser
    })
    (ja.makeJailedPi {
      name = "jpi";
      pkg = pkgs.pi-coding-agent;                          # already what common.nix installs
      extraPkgs = with pkgs; [ nodejs python3 ];
    })
  ];
}
```

**Usage and checks:**

- Run `cd ~/src/project && jopencode` (or `jpi`). Only `$PWD`, the agent's state dirs, the declared tools and the store are visible.
- Test from inside: `ls ~` should show almost nothing, `cat ~/.ssh/id_ed25519` should fail, and `git commit` should work while `git push` over SSH fails.
- Leave `enableNix` off at first. A read-write nix-daemon socket lets the agent build or realise arbitrary derivations as the daemon.
- If agents need `nix develop` or devenv, prefer adding the toolchains with `extraPkgs`, or open a devshell before entering the jail.
- `git commit` inside the jail needs `~/.gitconfig` read-only. Add it with `extraReadonlyDirs` if the default doesn't include it *[verify]*.

**Optional egress hardening (stage 2).** Pick one:

- **(a)** Add the bash-level srt plugins: `opencode-sandbox` in `opencode.json`, and `pi-sandbox` or `@erichll/pi-sandbox` for pi. These put a domain allowlist on what generated commands can reach. **Running bwrap nested inside the jail.nix bwrap is *[unverified]*.** Test it with `bwrap --ro-bind / / true` inside the jail.
- **(b)** A DIY srt-style setup: drop `network` from the base options, bind a Unix socket from a host-side allowlisting proxy, bridge it with `socat` to `127.0.0.1:3128` inside the jail, and set `HTTPS_PROXY` plus `NO_PROXY=localhost,127.0.0.1`. Both agents honour these variables (§1a, §1b), and opencode's TUI↔server link needs the `NO_PROXY` entry. *[design sketch, unverified]*

### Runner-up: microvm.nix per-project agent VM

Use this for unattended or `--auto` runs, or for repos you don't trust.

**Why this one:**

- A separate kernel.
- The host's read-only `/nix/store` is shared, so there is no toolchain duplication.
- Only the project workspace and an agent-state dir are shared over virtiofs.
- Egress is enforced on the host. Either nftables on the TAP bridge allows only the proxy, or a host-side allowlisting HTTP proxy (domain-level) holds the API keys and injects them.

KVM is already available (`kvm-amd`). This follows Stapelberg's pattern *[community]*.

**Sketch:**

1. Add a `microvm` flake input and the `microvm.nixosModules.host` module.
2. Declare `microvm.vms.agentbox` with `hypervisor = "cloud-hypervisor"` or `"qemu"`. Add `shares` for `/nix/.ro-store` (read-only), `~/vm/agentbox/work` and `~/vm/agentbox/state`, and give the guest a home-manager user with `pi-coding-agent` and opencode.
3. Connect a TAP interface to a `microbr` bridge, and add host nftables rules that allow only the proxy or the API IPs.
4. Drive it with `ssh agentbox -t opencode2` or `ssh agentbox -t pi`. The TTY comes from SSH, so resizing works.

**Cost:** more config, about 512 MB+ RAM per VM, and devenv DBs are unreachable unless you forward them.

### Why not the others (for this host)

- **srt as the outer wrapper:** the best policy engine, but the TUI resize and Ctrl-C bugs (#642, #603, both open) hit exactly the interactive use case. Revisit when TTY passthrough lands (PR #77).
- **Docker Sandboxes:** the most complete turnkey design, with microVM isolation, domain egress, credential injection, official opencode support and a pi kit. It is **not supported on NixOS** (Ubuntu 24.04+ only), requires a Docker account login, ignores user-level agent config, and is not packaged.
- **Podman containers:** viable and already enabled, but every project needs an image containing its toolchain, and egress filtering is still DIY. Use this if the goal is "reproducible yolo box" more than "hardened".
- **landrun / firejail / nsjail:** landrun cannot filter by domain and needs path enumeration. firejail is setuid. nsjail has no agent ecosystem.
- **toolbox / distrobox:** not sandboxes by their own documentation.

---

## Appendix: Facts worth re-checking before implementation

- jailed-agents' default `opencode2` read-write paths (`~/.opencode`, `~/.config/opencode`, `~/.local/share/opencode`, `~/.local/state/opencode`) against `opencode2 debug paths` on Diogenes.
- Whether `makeJailedAgent`/`makeJailedOpencode2` accept `extraJailOptions` together with a launcher `pkg`. The README documents `extraJailOptions` on `makeJailedAgent`; the flake source shows the parameter.
- Whether nested bwrap (srt plugins inside a jail.nix jail) works without `--disable-userns` being set by jail.nix.
- `sbx` on NixOS through the generic tarball and nix-ld: untested, and unsupported upstream.
