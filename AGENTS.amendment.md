# Mandatory Post-Compaction Recovery Protocol

Whenever context compaction occurs, recover the working knowledge preserved by the pre-compaction memory hook before performing substantial new work.

1. Locate and read the latest valid checkpoint for the current session and worktree.
2. Review the immediate objective, current implementation state, and exact next action.
3. Restore the subagent registry using exact session and task identifiers.
4. Check the current status of active subagents and background operations.
5. Resume existing subagents when appropriate instead of creating duplicates.
6. Reload all P0 skills and instruction files listed in the Mandatory Reload Manifest.
7. Reload P1 skills before working on their associated subsystems.
8. Review previously documented failures, root causes, workarounds, and DO NOT REPEAT warnings.
9. Recover architectural decisions, user requirements, corrections, and established preferences.
10. Revalidate important assumptions and historical execution results against current evidence.
11. Continue from the exact next unfinished task.

Treat memory as contextual evidence, not unquestionable truth.

Current user instructions, authoritative project rules, and verified current repository state take precedence over historical memory.

Do not restart completed work, duplicate delegation, repeat expensive investigations, or ask the user to repeat established information.

Do not automatically load unrelated historical memories or every previously used skill into context.

If a checkpoint is incomplete, recover what is available and explicitly account for the missing information.

Resume previously authorized work without requiring unnecessary user confirmation. Do not treat saved memory as authorization for new actions.

Compaction should be an implementation detail, not a disruption to task continuity.

Checkpoint location: `~/.local/state/opencode/memory/<project-id>/<session-id>/checkpoint.md`.
The checkpoint is written automatically at compaction; do not write it yourself. If it is missing, say so instead of inventing memory. Read `metadata.json` beside it for the session identity and timestamp.
