---
name: herdr-dispatch
description: Hand a task to an opencode worker in its own Herdr worktree, pinned to a model tier. Use when the user asks to dispatch a task to a Herdr worker, or when another skill (such as herdr-impl) drives Herdr workers.
argument-hint: "The task to dispatch"
---

# Herdr Dispatch

Hand a task to a **worker**: an opencode session in its own Herdr worktree and branch, pinned to a model **tier**, with its TUI in a workspace the user can watch and step into. You orchestrate: prompt it, wait for it to **settle**, act on its reply, and free it once the user is done with it. The branch stays for the user.

Keep your context **contained**: it holds the task, the worker's name, and its reply. The worker does the reading and editing, and command output reaches you as one line or a tail.

Load the `herdr` skill first; the user's request to dispatch, directly or through a skill that loaded this one, is their request for worktree topology. It owns the `HERDR_ENV` preflight and the safety rules.

## Scripts

Drive workers through the scripts in `~/.agents/skills/herdr-dispatch/scripts/`, run by full path. Each header documents its details. They replace `herdr agent prompt`, `wait`, and `read`: Herdr watches the TUI, which shows idle while a worker's background subagents still run.

A `<worker>` is the worker's name or its session ID. `spawn.sh` records each worker in `/tmp/opencode/dispatch/<name>.json`, so a name outlives a compaction.

| Script | Does |
| --- | --- |
| `spawn.sh --name <name> --tier <tier> --branch <branch> --base <ref>` | Worktree, session pinned to the tier, TUI started; prints and records `session` and `workspace_id` |
| `prompt.sh <worker> < <file>` | Sends the file as the worker's next turn |
| `wait.sh <worker> [--timeout <sec>]` | Blocks until the worker **settles**; prints its state. `--timeout` bounds it and prints `timeout`, where the shell's `timeout` kills it silently |
| `status.sh <worker>` | Prints the worker's state now, settled or not |
| `report.sh <worker>` | Prints the worker's latest reply |
| `reply.sh <session> <request-id> once\|always\|reject [message]` | Answers one permission request |
| `pin.sh <worker> <tier>` | Moves a worker to a tier and verifies it |
| `finish.sh <name>` | Removes the worker's worktree and workspace; the branch stays |
| `render.ts <template> key=value... > <file>` | Fills a prompt template, named from `../templates/` or given by path; `key=@file` reads a value from a file; `--keys <template>` lists its keys |

Every prompt you send is a template. Render it into a file and send the file; never read a template or a rendered prompt. `render.ts` fails on an unknown or missing key, so its exit status is your check. Every worker prompt includes `rules`: pass `delegate=1` for an `opus-*` or `fable-*` worker, so it hands side work to cheaper subagents, and leave it out for a `flash-*` worker, which already runs on them.

Run every `wait.sh` with the harness's background mode, so its settle comes back to you. Background it with `&` or `disown` and the settle is lost.

## Tiers

A tier names a model and its variant (`pin.sh` holds the mapping). Choose by the task's shape, and when it sits between two tiers, take the higher:

| Tier | Model | Task shape |
| --- | --- | --- |
| `flash-high` | DeepSeek v4.1 Flash, `high` | Mechanical, or a tracer bullet with clear acceptance criteria and an existing pattern to follow |
| `flash-max` | DeepSeek v4.1 Flash, `max` | Well scoped, but with fiddly logic or a wide test surface |
| `opus-medium` | Opus 5.5, `medium` | Crosses several modules, introduces a new pattern, carries real unknowns, or is a migration or performance work, however clear its spec |
| `opus-high` | Opus 5.5, `high` | Ambiguous spec, cross-cutting architecture, or data or concurrency risk |
| `fable-medium` | Fable 5.2, `medium` | A major refactor or migration, or architecture-level work: a new subsystem, or a spec that needs design decisions |
| `fable-high` | Fable 5.2, `high` | Escalation only, past `fable-medium` |

**Escalation**: a worker that fails the same check twice is a candidate for one tier up; propose it to the user, and switch with `pin.sh` only on approval.

## Permissions

### Yours: stay out of the worktrees

Every worktree path is outside your session, so reading, searching, or running `git -C` against one raises an external-directory prompt. Never read, list, search, or rebase in a worktree. Reach each one through two channels instead:

- **Its worker**, through the Scripts, which talk to the worker's session by ID.
- **Branches**, from the main checkout: `git log <base>..<branch>`, `git diff --stat <base>...<branch>`. Worktrees share refs, so a worker's commits show there immediately.

### Workers': answer through the API

A worker waiting on a permission prompt settles as `blocked`, and `wait.sh` lists each pending request, its subagents' included, with a `sessionID`, `id`, `action`, `resources`, and `save`. Decide by scope:

- **In scope** (edits and commands inside the worker's own worktree, reading `~/.agents/skills` or the **run directory**, where your prompts live): approve it yourself. This overrides the herdr skill's ask-first default for these requests.
- **Out of scope** (paths outside the worktree, `git push`, network or deploy commands, secrets, anything destructive): relay it to the user with the action, resources, and `save` patterns, and answer as they decide.

Answer with `reply.sh`, passing the request's `sessionID`: `once` for your own approvals, `reject` with a message so the worker knows why, and `always` only when the user chooses it.

- `reject` also rejects every other request pending in that session, so send a session's approvals before its rejection.
- `always` saves the `save` patterns as a durable rule for the whole project, so it also answers sibling workers' matching requests and outlasts this run (`/api/permission/saved` lists and removes them).

## Settles

React to each worker as its background wait returns, by the state it prints. Every answer you send is followed by a fresh background `wait.sh`.

- **blocked**: answer per Permissions.
- **asking**: a question form is open in the worker's TUI, and it won't resolve itself. Ask the user to answer it in that worker's workspace now.
- **interrupted** or **failed**: the turn was cut off. Send the `resume` template.
- **stalled**: the turn stopped without closing; check the pane with `herdr agent read <name> --source visible` and tell the user.
- **idle**: read only its reply, with `report.sh <worker>`. A question goes to the user, and their answer back through `prompt.sh`. A reply that is neither a question nor a report means the turn was cut off; send the `resume` template.

If the opencode server restarts, every wait dies with it. Run `status.sh` for every worker and handle each state as a settle; re-arm a background wait for each one not yet settled.

## Process

The run directory is `/tmp/opencode/dispatch/`.

### 1. Spawn

Pick a short **name** for the task (lowercase letters, digits, and dashes), and its tier. Tell the user the name and the tier, with a few words on why, then spawn from the main checkout onto the current branch:

```bash
spawn.sh --name <name> --tier <tier> --branch dispatch/<name> --base <current branch>
```

A failed spawn names what it created; clean that up before retrying.

### 2. Prompt

Write the **brief** to `/tmp/opencode/dispatch/prompts/<name>.task.md`: the intent, the done-check, and pointers to what the worker should read rather than the content itself. Render and send it:

```bash
p=/tmp/opencode/dispatch/prompts
render.ts task branch=dispatch/<name> task=@$p/<name>.task.md [delegate=1] > $p/<name>.md
prompt.sh <name> < $p/<name>.md
```

Then start a background `wait.sh <name>`.

Done when the worker is prompted and its background wait is running.

### 3. Handle settles

Handle each settle per Settles. When the worker reports, check its commits with `git log --oneline <current branch>..dispatch/<name>`, and tell the user in a few lines: what it did, its commits, whether `git status` is clean, and anything unverified. Send each follow-up the user asks for with `prompt.sh`.

Done when the user has the report and has no follow-up for the worker.

### 4. Finish

```bash
finish.sh <name>
```

A dirty worktree makes it fail; ask the worker to commit or discard, or ask the user, then retry.

Done when the worktree is freed. Tell the user the branch, `dispatch/<name>`, which is theirs to merge, push, or delete.
