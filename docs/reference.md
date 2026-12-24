# Reference

## How a review works

1. **Resolve.** Claude works out the base and head, picks a profile, and decides whether the code may be run ([rules](../README.md#does-it-run-my-code)).
2. **Review.** One agent per lens reads the change at the reviewed revision, not whatever is checked out, compares its behavior with the base, and lists what it checked.
3. **Merge.** Reports of the same defect are grouped, so each group is verified once. `dead-code` reports only merge with each other.
4. **Verify.** A separate agent tries to disprove each claim, by running it where possible. A claim survives only if every verifier upholds it. Claims in one group are judged separately.
5. **Report.** Claude lists what survived, what was rejected and why, and suggests a check when a kind of defect recurs.

## Lenses

`--thorough` adds the lenses in the last column.

| Profile | Picked when | Lenses | With `--thorough` |
|---|---|---|---|
| `code` | anything else changed | the ten below | `performance`, `packaging-config`, `docs-accuracy` |
| `docs` | only documentation changed | `prose-vs-code`, `reader-runnability`, `link-integrity`, `consistency-regression` | `docs-build`, `file-format` |
| `deps` | only lockfiles or manifests changed | `diff-scope`, `lock-integrity`, `supply-chain`, `manifest-consistency` | `test-impact`, `ci-coverage` |

| `code` lens | Finds |
|---|---|
| `correctness` | logic errors: off-by-one, wrong conditions, broken invariants |
| `error-handling` | swallowed errors, missing validation, unhandled edge cases |
| `api-compat` | breaking changes to signatures, defaults, exports or formats |
| `tests` | tests that would pass even if the feature were broken |
| `security` | injection, leaked secrets, unsafe defaults and similar |
| `semantic-subtle` | captured variables, unit and precision errors, copy-paste mistakes, races |
| `wrong-implementation` | code that runs but doesn't do what the PR, docstring or name says |
| `placeholders` | stubs, hardcoded or fake results, functions that report success without doing the work |
| `workarounds` | fixes that dodge the problem, guards that hide a bug, copied hacks, excuse comments |
| `dead-code` | unused, unreachable, commented-out or speculative code |

The last four often have no failing input to show, so they are judged on other evidence: a repo-wide search for usages, or the shortfall behind a comment. A `TODO` or "for now" alone isn't reported, and neither is a comment explaining a real external constraint.

## Arguments

You normally don't set these. Claude fills them in from the command and from what you ask for in plain words. `adversarial-review.js` receives them as `args`.

| Argument | Meaning | Default |
|---|---|---|
| `repo`, `base`, `head` | Absolute path and revisions. `head: "WORKTREE"` means uncommitted changes. | required |
| `label` | Name shown in the report | built from the revisions |
| `profile` | `code`, `docs` or `deps` | `code` |
| `thorough` | More lenses, two verifiers per finding | `false` |
| `execute` | Whether agents may run code from the change. Must be a boolean. | `false` |
| `model` | Alias or full model ID for every agent | session's model |
| `effort` | `low`, `medium`, `high`, `xhigh` or `max`, for every agent | `high` if `model` is set, else the session's |
| `paths` | Review only these paths | everything |
| `context` | Your instructions to reviewers, such as the test command | none |
| `intent` | What the author says the change does. Treated as untrusted data. | none |
| `lenses` | `[{ key, prompt }]`, replaces the profile's lenses | profile's lenses |
| `maxVerify` | Most findings to verify. The rest are returned as unverified. | `40` |

## Result

| Field | Meaning |
|---|---|
| `target`, `profile`, `lenses`, `model`, `effort` | What was reviewed, and how |
| `failed_lenses` | Lenses whose reviewer failed. These were **not** reviewed. |
| `thin_lenses` | Lenses that found nothing and list fewer than 3 checks. Treat them as barely reviewed. |
| `coverage` | What each reviewer says it checked: `what`, `how` (`executed` or `read`) and `result` |
| `raw_findings`, `distinct_findings`, `confirmed_count` | Counts before merging, after merging, and after verification |
| `confirmed` | Findings every verifier upheld |
| `refuted` | Claims a verifier rejected, with its `verifier_reasoning` |
| `unverified` | Claims without a full verdict, with an `unverified_reason` |

Every finding has `title`, `file`, `reported_by`, `category`, `explanation`, `suggested_fix` and `also_reported_as`. In addition:

| In | Fields |
|---|---|
| `confirmed` | `severity`, `confidence`, `proof`, `proof_command`, `verifier_reasoning` |
| `refuted` | `claimed_severity`, `verifier_reasoning` |
| `unverified` | `severity` (as claimed), `unverified_reason` |

- `proof` is `executed` (the verifier ran it) or `static` (it read or searched the code).
- `also_reported_as` holds other upheld claims about the same defect, each with its own severity and proof.

If every reviewer fails, the run stops with an error instead of returning an empty result.
