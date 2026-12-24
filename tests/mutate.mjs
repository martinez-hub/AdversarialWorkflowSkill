#!/usr/bin/env node
// Breaks one line of adversarial-review.js at a time, in a temp copy, and checks that
// run-mock.mjs fails. A survivor is behavior no test protects. Prompt text is covered by
// prompts.snapshot.txt, so this list is about logic. Add an entry with each new rule.
//
//   node tests/mutate.mjs
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const script = join('skills', 'adversarial-workflow', 'adversarial-review.js')
const src = readFileSync(join(root, script), 'utf8')

const MUTATIONS = [
  ['no change (control, must pass)', '', ''],
  ['execute fails open', 'a.execute === true', 'a.execute !== false'],
  ['execute type not checked', "typeof a.execute !== 'boolean'", 'false'],
  ['model not trimmed', '{ model: a.model.trim() }', '{ model: a.model }'],
  ['model missing from result', "model: a.model ? a.model.trim() : 'inherited from session'", "model: 'x'"],
  ['verifiers ignore model and effort', 'schema: VERDICT_SCHEMA, ...agentOpt', 'schema: VERDICT_SCHEMA'],
  ['reviewers ignore model and effort', 'schema: FINDINGS_SCHEMA, ...agentOpt', 'schema: FINDINGS_SCHEMA'],
  ['named model keeps its own effort', "(a.model ? 'high' : '')", "''"],
  ['chosen effort ignored', "a.effort || (a.model ? 'high' : '')", "(a.model ? 'high' : '')"],
  ['bad effort accepted', '!EFFORTS.includes(a.effort)', 'false'],
  ['effort missing from result', "effort: effort || 'inherited from session'", "effort: 'x'"],
  ['thin lens looks clean', 'r.checked.length < MIN_CHECKS', 'false'],
  ['lens with findings called thin', '&& !r.findings.length && r.checked', '&& r.checked'],
  ['thin lens not logged', 'if (thinLenses.length) log', 'if (false) log'],
  ['coverage dropped', '  coverage,\n}', '}'],
  ['base run uses the head', 'the same call with \\`${exportBase}', 'the same call with \\`${exportHead}'],
  ['base run uses the tip of a diverged base', '`"$(git -C "$r" merge-base ${sq(base)} ${sq(head)})"`', 'sq(base)'],
  ['quotes not escaped', ".replace(/'/g, `'\\\\''`)", ''],
  ['setup failure falls through', '|| exit 1; <your', '&& <your'],
  ['empty lenses accepted', 'if (!dims.length)', 'if (false)'],
  ['total failure looks clean', 'failedLenses.length === dims.length', 'false'],
  ['failed lens not logged', 'if (failedLenses.length) log', 'if (false) log'],
  ['dead-code merges with other lenses', ' || x.dead !== y.dead', ''],
  ['same line always merges', 'x.line === y.line && (shared', 'x.line === y.line || (shared'],
  ['repeat loses its lens', 'twin.lenses.push(r.lens)', 'void 0'],
  ['repeat keeps lower severity', 'twin.severity = rep.severity', 'void 0'],
  ['cap drops merged claims', 'toEntry(g.claims.map(asClaimed))', 'toEntry([asClaimed(g.finding)])'],
  ['cap gives no reason', ", unverified_reason: 'over the maxVerify cap'", ''],
  ['missing verdict counts as upheld', 'verdicts.length < nVerify', 'verdicts.length === 0'],
  ['severity none counts as upheld', " || x.final_severity === 'none'", ''],
  ['claims not ordered by severity', 'upheld.sort(', '[].sort('],
  ['static reported as executed', "proven.proof || 'static'", "'executed'"],
  ['executed proof ignored', "find((x) => x.proof === 'executed')", 'find(() => false)'],
]

const check = ([name, from, to]) => new Promise((resolve) => {
  if (!src.includes(from)) return resolve(`STALE     ${name}: text not found, update tests/mutate.mjs`)
  const dir = mkdtempSync(join(tmpdir(), 'mutate-'))
  for (const d of ['skills', 'tests']) cpSync(join(root, d), join(dir, d), { recursive: true })
  writeFileSync(join(dir, script), src.replace(from, () => to))
  execFile(process.execPath, [join(dir, 'tests', 'run-mock.mjs')], (err) => {
    rmSync(dir, { recursive: true, force: true })
    const wantPass = from === to
    resolve(Boolean(err) === !wantPass ? null : wantPass ? 'BROKEN    the tests fail without any mutation' : `SURVIVED  ${name}`)
  })
})
const queue = [...MUTATIONS]
const problems = []
await Promise.all(Array.from({ length: 4 }, async () => {
  while (queue.length) { const p = await check(queue.shift()); if (p) problems.push(p) }
}))
if (problems.length) { console.error(problems.join('\n')); process.exit(1) }
console.log(`all ${MUTATIONS.length - 1} mutations caught`)
