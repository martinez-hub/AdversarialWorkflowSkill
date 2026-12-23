# Adversarial Workflow

`/adversarial-workflow` — adversarial multi-agent code review for [Claude Code](https://code.claude.com).

Independent reviewers each inspect the diff through a different lens (correctness, error handling, API compatibility, tests, security, subtle semantics, wrong implementations, placeholders, workarounds and excuse comments, dead code). Their findings are deduplicated, then a refutation-biased verifier tries to **disprove** each one against the real code, running it where possible. Only findings that survive are reported, with the lenses that corroborated them and the verifier's reasoning.

```
diff ──► review:<lens> ×10 ──► dedup ──► verify:<finding> ×N ──► confirmed / refuted
```

A run spawns one subagent per lens plus one per distinct finding. Reviewing a diff of about 225 lines used 23 agents, 1.9M tokens and under 2 minutes; `--thorough` costs more. Because of that cost it is an explicit opt-in: Claude runs it when you type `/adversarial-workflow` or ask for an adversarial review, and never for routine review requests.

## Install

Requires Claude Code ≥ 2.1.154 with the [`Workflow` tool](https://code.claude.com/docs/en/workflows.md), `git`, and `gh` for PR targets.

```
/plugin marketplace add martinez-hub/AdversarialWorkflowSkill
/plugin install adversarial-workflow@adversarial-workflow
```

On Claude Code ≥ 2.1.292 the two steps collapse into one, from your shell:

```
claude plugin install adversarial-workflow --marketplace martinez-hub/AdversarialWorkflowSkill
```

Then type `/` in a session. The plugin lists the skill as `/adversarial-workflow:adversarial-workflow`, and the bare `/adversarial-workflow` also works unless another command already uses that name.

Or copy/symlink `skills/adversarial-workflow/` into `~/.claude/skills/` (personal) or `.claude/skills/` (project).

### Turn it on for a repository

To make the skill part of a repo for everyone who clones it, commit this to the repo's `.claude/settings.json`:

```json
{
  "extraKnownMarketplaces": {
    "adversarial-workflow": {
      "github": { "owner": "martinez-hub", "repo": "AdversarialWorkflowSkill" }
    }
  },
  "enabledPlugins": {
    "adversarial-workflow@adversarial-workflow": true
  }
}
```

Claude Code registers the marketplace on its own when it sees this, but it does not download a project-enabled plugin until each machine installs it once:

```
claude plugin install adversarial-workflow@adversarial-workflow --scope project
```

Until then `/plugin` lists it under **Errors** as "enabled in project settings but isn't installed here". Anyone who does not want it can set the same key to `false` in their `.claude/settings.local.json`.

### Update

New versions do not reach you on their own: auto-update is off for third-party marketplaces unless you turn it on. Either update by hand:

```
/plugin marketplace update adversarial-workflow        # in a session: refresh the catalog and update its plugins
claude plugin update adversarial-workflow@adversarial-workflow   # from your shell
```

or turn auto-update on once: `/plugin`, **Marketplaces** tab, select `adversarial-workflow`, **Enable auto-update**. Claude Code then updates the plugin in the background shortly after a session starts and tells you to run `/reload-plugins`. Each release bumps the plugin version, which is what makes an update visible.

## Use

```
/adversarial-workflow                    # current branch vs default branch
/adversarial-workflow 57                 # GitHub PR #57 (fork PRs work)
/adversarial-workflow feat/export        # branch vs default branch
/adversarial-workflow abc123..def456     # commit range
/adversarial-workflow src/api/           # uncommitted changes under a path, new files included
/adversarial-workflow 57 --thorough      # more lenses, 2 verifiers per finding (unanimity)
/adversarial-workflow 57 --profile docs  # force a profile (auto-detected otherwise)
/adversarial-workflow 57 --model sonnet  # model for every agent (default: your session's model)
```

You get confirmed findings grouped by severity, each with `file:line`, what triggers it, a suggested fix, the lenses that reported it, and whether the verifier reproduced it by running the code or confirmed it by reading only. When a kind of defect recurs, the report also suggests a type, lint rule or CI check to prevent it. Refuted findings are listed with the verifier's reason, so you can overrule one. Claude then offers to fix. It never pushes, merges, or comments on the PR.

Four of the `code` lenses look for work that is unfinished or evasive rather than broken:

| Lens | Finds |
|---|---|
| `wrong-implementation` | code that runs but does not do what the PR, docstring or name says |
| `placeholders` | stubs, hardcoded or fake results, functions that report success without doing the work |
| `workarounds` | fixes that dodge the problem, guards that hide a bug, copied hacks, and excuse comments ("for now", "good enough") that cover a shortfall |
| `dead-code` | speculative, unused, unreachable, commented-out or orphaned code |

These are judged on their own evidence (a repo-wide usage search, the shortfall behind a comment), since they often have no failing input. A `TODO` or "for now" alone is not reported, and neither is a comment explaining a real external constraint.

| Profile | Auto-selected when | Lenses |
|---|---|---|
| `code` | source changes | correctness, error-handling, api-compat, tests, security, semantic-subtle, wrong-implementation, placeholders, workarounds, dead-code (+ performance, packaging-config, docs-accuracy with `--thorough`) |
| `docs` | only docs/notebooks changed | prose-vs-code, reader-runnability, link-integrity, consistency-regression (+ docs-build, file-format) |
| `deps` | only lockfiles/manifests changed | diff-scope, lock-integrity, supply-chain, manifest-consistency (+ test-impact, ci-coverage) |

You can also ask, in plain words, to restrict the review to sub-paths, give the reviewers extra context (test command, PR intent), supply custom lenses, or raise the verification cap (`maxVerify`, default 40). Findings over the cap are reported as unverified, never dropped.

`--model` takes an alias (`opus`, `sonnet`, `haiku`) or a full model ID that your Claude Code can use. It applies to reviewers and verifiers alike. If the name does not work, the run fails with an error instead of reporting a clean review.

### Running the code under review

To prove a bug, agents run the changed code in a private temporary copy that is deleted afterwards, so your checkout and git state are left alone. That only happens for code Claude can tell is trusted: PRs from the same repository, or branches where everything beyond the default branch was committed in your local clone (author names and emails are not trusted, since anyone can set them). It is off for fork PRs, bot PRs, dependency updates and anything of unclear origin, including amended, rebased or cherry-picked commits without a PR; those findings rest on reading only, unless you ask for the code to be run. This is an instruction to the agents, not a sandbox: use an isolated environment for code you do not trust.

### Limits

- Files ignored by git are not reviewed.
- A clean result means these lenses found nothing, not that the code is bug-free.

## Layout

- `.claude-plugin/` — plugin and marketplace manifests.
- `skills/adversarial-workflow/SKILL.md` — instructions Claude follows (resolve target → launch → report).
- `skills/adversarial-workflow/adversarial-review.js` — the workflow script.
- `tests/run-mock.mjs` — offline tests of the script logic (`node tests/run-mock.mjs`).
- `tests/prompts.snapshot.txt` — the exact prompts and schemas per mode; after an intended change run `node tests/run-mock.mjs --update` and review the diff.
- `tests/mutate.mjs` — breaks key lines of the script on purpose and fails if the tests do not notice.
- `tests/make-fixture.sh` — throwaway repo with planted bugs for an end-to-end check.

See [CHANGELOG.md](CHANGELOG.md) for design notes and changes from the original command.

## License

MIT
