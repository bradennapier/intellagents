# 01-TLDR.md template

Use this template for a summary of the spec that a reader who does not read code can follow.

---

```markdown
# [Feature name] - RFC

**Spec:** [spec-name]
**Date:** [YYYY-MM-DD]
**Status:** [Draft | Review | Approved]

---

## TL;DR

[2 or 3 sentences that say what this feature does, in plain language. No technical terms.]

## Why now?

[Which problem does this solve? What value does it give to users? Why is it a priority?]

---

## Open questions (we need your input)

> **These need an answer before the implementation starts.**

### 1. [Question title]

**Context:** [Which decision is necessary?]

| Option      | For        | Against |
| ----------- | ---------- | ------- |
| A: [option] | [benefits] | [costs] |
| B: [option] | [benefits] | [costs] |

**Our recommendation:** [Option X] - [reason]

---

## Trade-offs that we make

> **We decided these trade-offs. Tell us if you disagree.**

| Decision   | What we get | What we give | Reversible? |
| ---------- | ----------- | ------------ | ----------- |
| [decision] | [benefit]   | [cost]       | Yes/No      |

---

## Other approaches that we considered

### Approach 1: [Name] _(not chosen)_

- **What it is:** [description]
- **Why we considered it:** [reason]
- **Why we did not choose it:** [reason]
- **We can choose it later if:** [condition]

---

## Risks

| Risk   | Likelihood   | Impact       | Mitigation | Discuss? |
| ------ | ------------ | ------------ | ---------- | -------- |
| [risk] | Low/Med/High | Low/Med/High | [plan]     | Yes/No   |

---

## What changes

### For users

- [Change that users see 1]
- [Change that users see 2]

### For the system

- [Technical change 1]
- [Technical change 2]

### Not in scope (explicitly)

- [Excluded item 1]
- [Excluded item 2]

---

## Phases

| Phase                         | Description                         | Status          |
| ----------------------------- | ----------------------------------- | --------------- |
| Route                         | Tier chosen                         | [Done\|Pending] |
| Discovery                     | Context gathered, codebase verified | [Done\|Pending] |
| Specification & decomposition | Technical plan and task graph       | [Done\|Pending] |
| Advisor gate                  | Fresh-context review                | [Done\|Pending] |
| Execution                     | Feature built                       | [Done\|Pending] |
| Validation & convergence      | Gates green, spec agrees with code  | [Done\|Pending] |

---

## People

- **Author:** [name or GitHub handle]
- **Reviewers needed:** [GitHub handles]
- **Stakeholders:** [affected users or maintainers]

---

_Technical details: [04-SPEC.md](./04-SPEC.md) | Research: [03-DISCOVERY.md](./03-DISCOVERY.md) |
Decisions: [02-CHANGELOG.md](./02-CHANGELOG.md)_
```

---

## Usage notes

1. **Each cell in brackets is a placeholder**, the `[Done|Pending]` status column too. Fill each
   one from the real state of the run. Never copy a status from this template.
2. **Optional for runs that an agent writes:** the "People" section and each owner or reviewer
   field. Keep them only when a human owner or a named reviewer exists. Otherwise delete the
   section. Do not leave `[name]` behind. The required header is Spec, Date and Status.
3. **Spec files can be public.** When the spec folder is in the repository, name only people who
   agreed, by their public GitHub handle. Follow `docs/specs/README.md`.
4. **Keep it non-technical.** A reader must understand it without reading code.
5. **State the trade-offs explicitly.** Help readers make informed decisions.
6. **Show open questions early.** Do not wait for the implementation to find blockers.
7. **Give recommendations.** Do not only list options. Say which one you recommend.
8. **Make risks visible.** It is better to say too much about a risk than to hide it.
