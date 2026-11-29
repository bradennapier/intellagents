# Optional: an executable gate (a Claude Code Stop hook)

Each phase gate in `superspec` and `superspec-mini` is prose discipline: the skill tells the agent
to run the check and not to stop until it passes. That works in supervised runs. For unattended
runs (background sessions, long autonomous execution), you can make one gate executable in Claude
Code: a Stop hook runs the check of the current phase again and blocks the end of the turn until
it exits 0.

This is opt-in. Neither skill needs it, and neither skill works worse without it. Other agents can
use their own hook systems with the same idea.

## How it works

- Claude Code runs a Stop hook when the agent tries to end its turn.
- Exit code `2` blocks the stop. Claude Code gives the stderr output of the hook to the agent as the
  reason, so the agent keeps working and does not return a half-finished phase.
- Exit code `0` lets the turn end.
- The hook input JSON holds `stop_hook_active: true` when the agent is already in a loop on a
  blocked stop. Always obey it, or a check that always fails becomes an infinite loop.

## The script

Save it as `.claude/hooks/superspec-gate.sh`. The `.gitignore` of this repository ignores that
path, so the script stays on your computer.

```bash
#!/usr/bin/env bash
# Blocks the end of the turn while the command in .claude/superspec-gate.command fails.
# No gate file means no gate. Delete the file when the phase is done.
set -uo pipefail

input=$(cat)
# Already blocked once in this turn: let the agent stop, and do not loop forever.
if printf '%s' "$input" | python3 -c 'import json, sys; sys.exit(0 if json.load(sys.stdin).get("stop_hook_active") else 1)' 2>/dev/null; then
  exit 0
fi

gate_file="${CLAUDE_PROJECT_DIR:-$PWD}/.claude/superspec-gate.command"
[[ -f "$gate_file" ]] || exit 0

gate_cmd=$(<"$gate_file")
[[ -n "${gate_cmd// /}" ]] || exit 0

if output=$(bash -lc "$gate_cmd" 2>&1); then
  exit 0
fi

{
  echo "Phase gate failed: $gate_cmd"
  echo "$output" | tail -n 40
  echo "Fix the failure and run the gate again before you end the turn."
} >&2
exit 2
```

Make it executable: `chmod +x .claude/hooks/superspec-gate.sh`. The script needs `python3`.

## The settings snippet

Merge it into `.claude/settings.local.json`, which git ignores. Do not put it in
`.claude/settings.json`: git shares that file, but not the hook script.
Never replace the existing `hooks` object. Add the `Stop` key next to what is already there.

```json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "bash \"$CLAUDE_PROJECT_DIR\"/.claude/hooks/superspec-gate.sh",
            "timeout": 600,
            "statusMessage": "Running the phase gate again…"
          }
        ]
      }
    ]
  }
}
```

Check that the merged file parses before you rely on it. A settings file that does not parse turns
off each setting in it, and tells you nothing:

```bash
python3 -c "import json;json.load(open('.claude/settings.local.json'))"
```

## Drive it for each phase

Write the check of the current phase into the gate file, and remove the file when the phase is
done:

```bash
# Phase 5: the validation gate for the app
echo 'pnpm -C app typecheck && pnpm -C app test' > .claude/superspec-gate.command

# The phase is done: the gate has no purpose now, so delete it
rm -f .claude/superspec-gate.command
```

Watch for a gate file that you forgot: the hook keeps enforcing a check that no longer describes
the work. Treat the file as part of the phase, not as part of the setup. Never commit the gate
file.

## Caveats

- The hook runs at each stop in the session, not only inside a superspec run. That is why the gate
  comes from a file, and why there is no gate by default.
- A gate command that cannot pass (missing infrastructure, an old failure that has no relation to
  the work) blocks once and then releases, because of the loop guard. It is a reminder, not a cage.
- Claude Code reads settings changes when it loads the configuration again. If the hook never
  runs, open `/hooks` once or start the session again.
