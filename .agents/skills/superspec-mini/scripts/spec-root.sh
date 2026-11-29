#!/usr/bin/env bash
# Prints the spec folder of the repository in the current folder.
#   1. When docs/specs in the repository root is a real folder, and git ignores no spec
#      file in a subfolder of it, the spec folder is that folder. The spec files are then
#      part of the checkout: commit them with the work, on the work branch. In a worktree,
#      the root is the worktree root. The ignore check probes each spec file name in
#      the 3 folder-name shapes of the skills (<branch name>, issue-<n>-<title>,
#      no-issue-<title>). It does not detect a pattern that ignores other names only.
#   2. Otherwise (docs/specs is missing, is a symlink, is under a symlink, or git ignores a
#      spec file in it), the spec folder is ~/.superspec/projects/<name>/specs, outside
#      the repository.
#      <name> is the repository name of the `origin` remote without the owner
#      (git@github.com:owner/example.git -> example), or the folder name of the main
#      checkout when there is no `origin`. The script makes that folder.
# The spec skills run this script when they load, so the agent sees the literal path.
# --no-create prints the path and makes no folder.
# superspec, superspec-mini, simplespec and gather-context hold identical copies of this
# file. tests/test_agent_skills.py checks that the copies match.
set -u

root="$(git rev-parse --show-toplevel 2>/dev/null)" || root=""
if [ -n "$root" ] && [ -d "$root/docs/specs" ]; then
  real_root="$(cd "$root" && pwd -P)"
  real_specs="$(cd "$root/docs/specs" && pwd -P)"
  probes=()
  for folder in spec-root-probe issue-0-spec-root-probe no-issue-spec-root-probe; do
    for file in 00-INITIAL_PROMPT.md 00-CONTEXT.md CONTEXT.md SPEC.md 01-TLDR.md \
      02-CHANGELOG.md 03-DISCOVERY.md 04-SPEC.md 05-EXEC.md; do
      probes+=("docs/specs/$folder/$file")
    done
  done
  if [ "$real_specs" = "$real_root/docs/specs" ] &&
    ! git -C "$root" check-ignore "${probes[@]}" >/dev/null 2>&1; then
    printf '%s\n' "$root/docs/specs"
    exit 0
  fi
fi

common_dir="$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" || common_dir="$PWD/.git"
name="$(git remote get-url origin 2>/dev/null)"
name="${name%/}"
name="${name%.git}"
name="${name##*/}"
name="${name##*:}"
[ -n "$name" ] || name="$(basename "$(dirname "$common_dir")")"

spec_folder="$HOME/.superspec/projects/$name/specs"
[ "${1:-}" = "--no-create" ] || mkdir -p "$spec_folder" 2>/dev/null
printf '%s\n' "$spec_folder"
