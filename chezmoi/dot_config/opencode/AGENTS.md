Don't narrate change history in comments
Use 50/72 in commits
End any non worker/subagent turn that reports on long-running work with a short status: Goal, Next, Needs you (or "nothing").
Shared services like dbs are managed as devenvs in ~/envs

3 browsers to interact with:
1. `open $URL` when human needs to see something, with no monitoring or hand
   back to agent
2. `agent-browser` skill for fully agent driven flows with occasional human
   intervention via vnc
3. `browse` tool for tasks with a lot of human interaction or credentials

If in doubt, ask
