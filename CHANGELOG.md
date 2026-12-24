# Changelog

## 1.3.0 — 2026-12-24

Reviews with a smaller model could come back empty after almost no work, and looked the same as a careful clean review.

- New `--effort` flag (`effort` argument) for every agent. A model named without one now runs at `high`; before, it ran at that model's own default, which is `medium` for some. The result reports the effort used.
- Reviewers list what they checked and whether they ran it. The result has it as `coverage`, and lenses that found nothing after fewer than 3 checks are named in `thin_lenses`. Claude reads the list for problems a reviewer noted but did not report.
- Agents compare the change with the base, varying one thing at a time, and get the command to run the base, which is always the common ancestor: the tip of a diverged range could hold untrusted code. Something that worked before and no longer does is a finding even when it fails with a clear message.
- The prompt no longer says that reporting nothing is "strongly preferred". It asks reviewers to try to break the change first, and never to invent a finding.

## 1.2.0 — 2026-12-23

Ideas adapted from Lauren Tan's (@poteto) pstack skills; no new lenses.

- Verifiers must run behavioral claims, in a private, self-deleting copy of the reviewed revision, instead of confirming by reading alone. Confirmed findings carry `proof` (`executed` or `static`) and `proof_command`. Verification costs more as a result.
- New `--model` flag (`model` argument) to choose the model for every agent.
- A reviewer that fails is reported in `failed_lenses`, and the run errors if all fail. Previously both looked like a clean review. A finding whose verifier fails is `unverified`, no longer `refuted`.
- New `execute` argument. Code from the change is run only when it is `true`; missing means `false` and a non-boolean is an error. The skill passes `true` only for same-repository PRs and branches whose every commit beyond the default branch was created in the local clone.
- New `intent` argument for author-written text (PR body, commit messages), passed to agents as untrusted data.
- Agents read and search the reviewed revision instead of whatever is checked out.
- Dedup: findings on the same line now need a shared title word to merge, `dead-code` findings only merge with each other, and every merged claim gets its own verdict. `also_reported_as` now holds full claims, each with its own severity and proof, instead of titles. Claims refuted within a group appear in `refuted`.
- Every result entry now has `category`; `unverified` entries add `unverified_reason`.
- Reviews of uncommitted changes include new files that were never `git add`ed.
- Repository paths and refs containing a quote no longer break the generated commands, and a `lenses` argument with no valid entry is an error.
- `workarounds` asks whether the state a guard handles is legitimate, and also covers clamped values, discarded state, zero-delay timers, copied hacks and sibling occurrences. `dead-code` covers speculative guards.
- The report suggests a type, lint rule or CI check when a class of defect recurs.

## 1.1.0 — 2026-12-23

- Four new standard lenses in the `code` profile: `wrong-implementation`, `placeholders`, `workarounds` (including excuse comments) and `dead-code`. The profile goes from 6 to 10 lenses (13 with `--thorough`), so runs cost more; the published cost figures predate this.
- Reviewers and verifiers in the `code` profile now accept evidence suited to these defects. The "concrete, reproducible trigger" rule would otherwise have refuted most of them. A comment admitting a shortfall is no longer grounds for refutation.
- The context blurb now always carries the intent of the change (commit messages when there is no PR), and fixes must address the shortfall rather than delete the comment.
- The fixture plants one defect per new lens plus a legitimate-comment decoy.

## 1.0.5 — 2026-10-12

- Docs only. Cost figures now span both reference runs: 14–17 agents, 400k–550k tokens, ~2.5 min.

## 1.0.4 — 2026-10-12

- Docs only. README: project `.claude/settings.json` snippet for enabling the plugin per repository, the one-command install form, the namespaced command name after a plugin install, and cost figures replaced by the measured reference run (17 agents, ~400k tokens, ~2.5 min). SKILL.md cost line aligned with it.

## 1.0.3 — 2026-10-12

- Fix: the `Workflow` tool rejects a `scriptPath` outside the working directory (`scriptPath must be a script path this tool returned, or a file you can already read`), so launching straight from the skill/plugin directory always failed on the first try and Claude had to improvise. Step 2 now copies `adversarial-review.js` into the session scratchpad and launches from that copy (inline `script` fallback when there is no scratchpad); `Bash(cp ${CLAUDE_SKILL_DIR}/adversarial-review.js *)` added to `allowed-tools`.

## 1.0.2 — 2026-10-03

- Claude can invoke the skill again (`disable-model-invocation` removed). Step 0 is back to the 1.0.0 rule: launch only when the user typed `/adversarial-workflow` or asked in their own words for an adversarial, multi-agent or exhaustive review.

## 1.0.1 — 2026-08-19

- Skill is now slash-command only (`disable-model-invocation: true`); Claude never auto-launches the workflow. Step 0 simplified accordingly.

## 1.0.0 — 2026-08-19

First public release, migrated from a personal `~/.claude/commands/adversarial-workflow.md` (written for Opus 4.8) to a distributable skill/plugin.

- Skill format (`skills/adversarial-workflow/SKILL.md`) + plugin/marketplace manifests; installable via `/plugin marketplace add` or by copying the skill folder.
- Workflow script is a separate file launched with `Workflow({ scriptPath, args })` — no more editing constants into an inline script.
- **Dedup before verify**: findings are merged by file:line / nearby-line + title overlap / strong title overlap; merged titles kept as `also_reported_as`, lenses as `reported_by`. On the fixture: 21 raw → 7 distinct (was 11 with exact-line dedup; the original had no dedup at all).
- **Lens profiles** `code` / `docs` / `deps` (auto-detected from the diff) plus `lenses` override, `paths` scoping, `context` blurb, `maxVerify` cap with `unverified` overflow (never silent).
- **Thorough mode** now means 9 lenses + two differently-prompted verifiers with unanimity required (previously "2 verifiers, majority" let 1-of-2 pass — weaker than one verifier).
- Results include `refuted` (with verifier reasoning) so refutations can be overruled.
- Target resolution: default branch detected via `origin/HEAD`; PRs fetched as `pull/N/head` (fork PRs work); commit ranges supported; null-safe against skipped agents.
- Offline mock test harness (`tests/run-mock.mjs`) and a planted-bug fixture (`tests/make-fixture.sh`); CI runs the mocks.
