# Contributing

## Layout

| Path | Purpose |
|---|---|
| `skills/adversarial-workflow/SKILL.md` | Instructions Claude follows: resolve the target, launch, report |
| `skills/adversarial-workflow/adversarial-review.js` | The workflow script: lenses, prompts, merging, verdicts |
| `.claude-plugin/` | Plugin and marketplace manifests |
| `tests/run-mock.mjs` | Offline tests with fake agents |
| `tests/prompts.snapshot.txt` | The exact prompts and schemas for each mode |
| `tests/mutate.mjs` | Breaks key lines on purpose and checks that the tests notice |
| `tests/make-fixture.sh` | Creates a small repo with nine planted defects |

## Tests

You need Node 22, `git` and `bash`. There is nothing to install, and no API calls are made.

```
node tests/run-mock.mjs
node tests/mutate.mjs
```

- **Changed a prompt or schema?** Run `node tests/run-mock.mjs --update`, then review the diff of the snapshot.
- **Added a rule to the script?** Add an entry to `tests/mutate.mjs` that breaks it.

Offline tests can't tell whether real agents behave. For prompt changes, also do a live run on the fixture:

```
bash tests/make-fixture.sh /tmp/adv-fixture    # deletes that folder first
cd /tmp/adv-fixture && claude --plugin-dir <path to this repo>
> /adversarial-workflow --model haiku
```

The header of `make-fixture.sh` lists the defects it should find and the decoys it should not report.

## Releasing

Users get whatever is on `main`; the version number is what tells Claude Code there is an update.

1. Bump `version` in `.claude-plugin/plugin.json`. Without this, installed copies don't update.
2. Add an entry to `CHANGELOG.md`, and update `README.md` and `docs/reference.md`.
3. Merge to `main` once CI passes. The update is now live.
4. Optionally, publish a GitHub release tagged `vX.Y.Z`. It's for people reading; Claude Code doesn't use it.
