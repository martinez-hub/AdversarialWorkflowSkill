# Adversarial Workflow

A thorough, multi-agent code review for [Claude Code](https://code.claude.com). Reviewers look for problems, then other agents try to prove them wrong. You only see what survives.

```
diff ──► 10 reviewers, one per lens ──► merge duplicates ──► verifiers try to disprove each ──► report
```

It finds bugs, security holes and weak tests, and also work that is **unfinished or evasive**: placeholders, workarounds, excuse comments ("good enough for now"), dead code, and code that doesn't do what it claims.

## Quick start

From your shell:

```
claude plugin install adversarial-workflow --marketplace martinez-hub/AdversarialWorkflowSkill
```

Then, in a Claude Code session inside your repository:

```
/adversarial-workflow
```

That reviews your current branch against the default branch. Run `/workflows` to watch progress.

> **Cost:** this is a heavy review. Two full runs on a real PR used 20 and 23 agents, 1.8M and 1.9M tokens, and about 2 minutes each. Claude never starts it for a routine "review this"; you have to ask for it. A smaller model (`--model haiku`) lowers the price.

## What you get

Confirmed findings, most severe first, then the rejected ones with the reason, so you can disagree. Shortened from a real run on the [test fixture](tests/make-fixture.sh):

> **Important**
>
> **`ledger/core.py:39` — `remove` zeroes the entry instead of removing it, with an excuse comment**
> The comment says "Deleting from the list is tricky, zeroing is good enough for now", but the removed account still shows up in `summarize` and the CSV export.
> *Fix:* delete the matching entry. *Reported by:* wrong-implementation, workarounds. *Proof:* reproduced by running it.
>
> **`ledger/core.py:45` — `median_balance` returns the mean, not the median**
> *Fix:* return the middle value. *Reported by:* wrong-implementation, workarounds. *Proof:* by reading only, not reproduced.
>
> 12 raw → 7 distinct → 6 confirmed; 0 refuted; 1 unverified (over the limit set for that run)

Claude then offers to fix them. It never pushes, merges or comments on the PR.

## Usage

| Command | Reviews |
|---|---|
| `/adversarial-workflow` | current branch vs the default branch |
| `/adversarial-workflow 57` | GitHub PR #57, forks included |
| `/adversarial-workflow feat/export` | a branch vs the default branch |
| `/adversarial-workflow abc123..def456` | a commit range |
| `/adversarial-workflow src/api/` | uncommitted changes under a path, new files included |

| Option | Effect |
|---|---|
| `--model NAME` | Model for every agent: `opus`, `sonnet`, `haiku` or a full model ID. Default: your session's model. |
| `--effort LEVEL` | Reasoning effort for every agent: `low`, `medium`, `high`, `xhigh` or `max`. Default: `high` with `--model`, otherwise your session's. Low effort can make reviews shallow. |
| `--thorough` | More lenses, and two verifiers per finding that must agree. Costs more. |
| `--profile code\|docs\|deps` | Choose the set of lenses. Default: picked from the files that changed. |

You can also ask in plain words, for example:

```
/adversarial-workflow 57 only look at src/auth, run tests with `make test`, and use sonnet
```

The [reference](docs/reference.md) lists every lens, argument and result field.

## Does it run my code?

Only when the code can be traced to a trusted source. Running it is how verifiers prove a bug is real.

| Code under review | Run? |
|---|---|
| PR from the same repository, not opened by a bot | Yes |
| No PR, and everything beyond the default branch was committed in your local clone | Yes |
| PR from a fork or a bot, dependency updates | No |
| Amended, rebased or cherry-picked commits without a PR | No |
| Anything unclear | No |

When it's "no", the review still happens by reading, and you can tell Claude to run the code anyway. Code runs in a temporary copy that is deleted afterwards, so your checkout and git state stay as they are.

**This is an instruction to the agents, not a sandbox.** Use an isolated environment for code you don't trust.

## Install

Requirements:

- Claude Code 2.1.154 or later (2.1.292 for the one-line install above), with [workflows](https://code.claude.com/docs/en/workflows.md) available. On the Pro plan, turn on **Dynamic workflows** in `/config`.
- `git`, and [`gh`](https://cli.github.com) to review pull requests.

On older versions, install from inside a session:

```
/plugin marketplace add martinez-hub/AdversarialWorkflowSkill
/plugin install adversarial-workflow@adversarial-workflow
```

Or copy `skills/adversarial-workflow/` into `~/.claude/skills/` (just you) or `.claude/skills/` (one project).

### Update

This repository is the marketplace, so a new version is available as soon as it is on `main`. Installed copies don't update by themselves. From your shell, run both commands, then restart Claude Code:

```
claude plugin marketplace update adversarial-workflow
claude plugin update adversarial-workflow@adversarial-workflow
```

The first fetches the list of versions and the second installs the new one. To have this done for you, open `/plugin`, go to **Marketplaces**, select `adversarial-workflow` and choose **Enable auto-update**.

### Share it with your team

Commit this to the project's `.claude/settings.json`:

```json
{
  "extraKnownMarketplaces": {
    "adversarial-workflow": {
      "source": { "source": "github", "repo": "martinez-hub/AdversarialWorkflowSkill" }
    }
  },
  "enabledPlugins": {
    "adversarial-workflow@adversarial-workflow": true
  }
}
```

This turns the plugin on for the project but doesn't download it. Each person installs it once:

```
claude plugin install adversarial-workflow --marketplace martinez-hub/AdversarialWorkflowSkill --scope project
```

To opt out, set the `enabledPlugins` entry to `false` in `.claude/settings.local.json`.

## Troubleshooting

| Problem | What to do |
|---|---|
| `/adversarial-workflow` isn't listed | Run `claude plugin list`, then restart Claude Code. If another command has the same name, use `/adversarial-workflow:adversarial-workflow`. |
| `/plugin` says it "isn't installed here" | The project turns it on but you haven't installed it. See [Share it with your team](#share-it-with-your-team). |
| "every reviewer failed" | Usually a wrong `--model` name, or a model your account can't use. |
| Findings say "by reading only, not reproduced" | The code wasn't run. See [Does it run my code?](#does-it-run-my-code) |
| Findings are "unverified" | A verifier failed, or there were more than 40 findings. Ask Claude to run it again with a higher `maxVerify`. |
| It never finds anything | Look at the reported effort and at what each lens checked. Try a higher `--effort` or a stronger `--model`. |
| It costs too much | Use `--model haiku`, or ask for specific folders only. |

## Limits

- "Nothing confirmed" means these lenses found nothing. It doesn't mean the code is bug-free.
- Files ignored by git aren't reviewed.
- Results vary between runs, because reviewers are AI models.

## More

- [Reference](docs/reference.md): lenses, arguments, result format
- [Contributing](CONTRIBUTING.md): layout, tests, releases
- [Changelog](CHANGELOG.md)

MIT license.
