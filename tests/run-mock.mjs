#!/usr/bin/env node
// Offline test harness for skills/adversarial-workflow/adversarial-review.js.
// Runs the workflow script with mocked agent()/parallel()/log()/phase() so the
// dedup + verification logic can be checked deterministically (no API calls).
//
//   node tests/run-mock.mjs            run
//   node tests/run-mock.mjs --update   also rewrite tests/prompts.snapshot.txt
import { readFileSync, writeFileSync } from 'node:fs'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import assert from 'node:assert/strict'

const here = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(here, '..', 'skills', 'adversarial-workflow', 'adversarial-review.js'), 'utf8')
  .replace(/^export const meta/m, 'const meta')

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const run = async (args, agentImpl) => {
  const logs = []
  const prompts = []
  const fn = new AsyncFunction('args', 'log', 'phase', 'agent', 'parallel', 'pipeline', 'budget', 'workflow', src)
  const parallel = (thunks) => Promise.all(thunks.map((t) => Promise.resolve().then(t).catch(() => null)))
  const pipeline = async (items, ...stages) => Promise.all(items.map(async (it, i) => {
    let v = it
    for (const s of stages) v = await s(v, it, i)
    return v
  }))
  const opts = []
  // Mocks may return one bare verdict; it then applies to every claim in the prompt.
  const wrapped = async (p, o) => {
    prompts.push(p); opts.push(o)
    const r = await agentImpl(p, o)
    return r && 'is_real' in r ? { verdicts: [...p.matchAll(/^CLAIM (\d+)$/gm)].map((m) => ({ claim: Number(m[1]), ...r })) } : r
  }
  const result = await fn(args, (m) => logs.push(m), () => {}, wrapped, parallel, pipeline,
    { total: null, spent: () => 0, remaining: () => Infinity }, async () => null)
  return { result, logs, prompts, opts }
}
const seenPrompt = (r, needle) => r.prompts.some((p) => p.includes(needle))

// --- Scenario 1: args validation -------------------------------------------
await assert.rejects(() => run('not-an-object', async () => null), /args must be a JSON object/)
await assert.rejects(() => run({ repo: '/r' }, async () => null), /base and args.head are required/)
console.log('ok  args validation')

// --- Scenario 2: dedup across lenses + refutation-biased verify -------------
const REPO = '/tmp/fixture'
const reviewer = (lens) => {
  // three lenses report the SAME bug at the same file:line (once with an absolute path),
  // one lens reports a distinct bug, one lens reports a decoy that the verifier refutes,
  // one lens returns null (skipped/dead agent) and must not crash the run.
  const same = { title: `off-by-one in top_accounts (${lens})`, file: 'ledger/core.py:27', severity: 'important', category: 'logic', explanation: `slice [:n-1] drops one (${lens})`, suggested_fix: 'use [:n]' }
  switch (lens) {
    case 'correctness': return { findings: [same] }
    case 'tests': return { findings: [{ ...same, file: `${REPO}/ledger/core.py:27`, severity: 'critical', explanation: 'longer explanation wins as representative ' + 'x'.repeat(50) }] }
    case 'semantic-subtle': return { findings: [same, { title: 'sign lost in parse_amount', file: 'ledger/core.py:33', severity: 'minor', category: 'semantic', explanation: 'int("-0")*100 + 50 = +50', suggested_fix: 'track sign' }] }
    case 'error-handling': return { findings: [{ title: 'decoy: sorted() unstable', file: 'ledger/core.py:45', severity: 'minor', category: 'x', explanation: 'not actually a bug', suggested_fix: 'none' }] }
    case 'api-compat': return null
    default: return { findings: [] }
  }
}
const verifier = (prompt) => {
  if (prompt.includes('decoy')) return { is_real: false, confidence: 'high', final_severity: 'none', reasoning: 'sorted() is stable' }
  if (prompt.includes('sign lost')) return { is_real: true, confidence: 'medium', final_severity: 'important', reasoning: 'reproduced: parse_amount("-0.50") == 50' }
  return { is_real: true, confidence: 'high', final_severity: 'important', reasoning: 'reproduced off-by-one' }
}
const calls = []
const mockAgent = async (prompt, opts) => {
  calls.push(opts.label)
  if (opts.label.startsWith('review:')) return reviewer(opts.label.slice(7))
  return verifier(prompt)
}
const { result, logs } = await run({ repo: REPO, base: 'abc', head: 'def', label: 'fixture', context: 'run tests with pytest' }, mockAgent)

assert.equal(result.profile, 'code')
assert.equal(result.lenses.length, 10)
for (const k of ['wrong-implementation', 'placeholders', 'workarounds', 'dead-code']) assert.ok(result.lenses.includes(k), `standard code lens ${k}`)
assert.deepEqual(result.failed_lenses, ['api-compat'], 'a dead reviewer is reported, not counted as clean')
assert.equal(result.raw_findings, 5, 'five raw findings across lenses')
assert.equal(result.distinct_findings, 3, 'dedup to 3 distinct (same path:line merged, abs path normalized)')
assert.equal(calls.filter((l) => l.startsWith('verify:')).length, 3, 'one verifier per DISTINCT finding, not per raw finding')
assert.equal(result.confirmed_count, 2)
assert.equal(result.refuted.length, 1)
assert.match(result.refuted[0].title, /decoy/)
const top = result.confirmed.find((c) => c.file === 'ledger/core.py:27')
assert.deepEqual(top.reported_by.sort(), ['correctness', 'semantic-subtle', 'tests'], 'merged lenses recorded')
assert.match(top.explanation, /longer explanation wins/, 'most severe/detailed representative kept')
assert.equal(top.severity, 'important', 'verifier severity (not reviewer hype) wins')
assert.ok(logs.some((l) => /WARNING.*api-compat.*NOT reviewed/.test(l)), 'failed lens logged')
assert.ok(logs.some((l) => /5 raw findings → 3 distinct/.test(l)), 'dedup logged')
console.log('ok  dedup + refutation verify')

// --- Scenario 3: thorough = more lenses, 2 verifiers, unanimity required -----
let verifyCount = 0
const thoroughAgent = async (prompt, opts) => {
  if (opts.label.startsWith('review:')) return opts.label === 'review:correctness'
    ? { findings: [{ title: 'bug', file: 'a.py:1', severity: 'minor', category: 'c', explanation: 'e', suggested_fix: 'f' }] }
    : { findings: [] }
  verifyCount++
  // first verifier says real, second refutes → must NOT be confirmed
  return verifyCount === 1
    ? { is_real: true, confidence: 'high', final_severity: 'minor', reasoning: 'looks real' }
    : { is_real: false, confidence: 'high', final_severity: 'none', reasoning: 'pre-existing, not in this diff' }
}
const t = await run({ repo: REPO, base: 'abc', head: 'def', thorough: true, profile: 'code' }, thoroughAgent)
assert.equal(t.result.lenses.length, 13, 'thorough adds 3 lenses')
assert.equal(verifyCount, 2, 'two verifiers per finding when thorough')
assert.equal(t.result.confirmed_count, 0, 'a single refutation kills the finding')
assert.equal(t.result.refuted.length, 1)
console.log('ok  thorough mode (13 lenses, 2 verifiers, unanimity)')

// --- Scenario 4: profiles, custom lenses, paths, worktree, maxVerify ---------
const seen = []
const probeAgent = async (prompt, opts) => {
  seen.push({ prompt, label: opts.label })
  if (opts.label.startsWith('review:')) return { findings: Array.from({ length: 3 }, (_, i) => ({ title: `f${i}`, file: `f.py:${i}`, severity: 'minor', category: 'c', explanation: 'e', suggested_fix: 's' })) }
  return { is_real: true, confidence: 'low', final_severity: 'minor', reasoning: 'r' }
}
const d = await run({ repo: REPO, base: 'HEAD', head: 'WORKTREE', profile: 'docs', paths: ['docs/', "it's.md"], maxVerify: 2 }, probeAgent)
assert.equal(d.result.lenses.length, 4)
assert.ok(d.result.lenses.includes('link-integrity'))
assert.match(seen[0].prompt, /git -C '\/tmp\/fixture' diff 'HEAD' -- 'docs\/' 'it'\\''s\.md'/, 'worktree diff with quoted paths')
assert.equal(d.result.confirmed_count, 2, 'maxVerify caps verification')
assert.deepEqual([d.result.unverified[0].severity, d.result.unverified[0].category, d.result.unverified[0].unverified_reason], ['minor', 'c', 'over the maxVerify cap'])
assert.ok(d.prompts.every((p) => p.includes(`ls-files --others --exclude-standard -- 'docs/'`)), 'new files are reviewed too')
assert.equal(d.result.unverified.length, 1, 'overflow returned as unverified, not dropped silently')
assert.ok(d.logs.some((l) => /WARNING/.test(l)), 'cap is logged')

const c = await run({ repo: REPO, base: 'a', head: 'b', profile: 'deps', lenses: [{ key: 'only', prompt: 'p' }, { key: '', prompt: 'bad' }] }, probeAgent)
assert.deepEqual(c.result.lenses, ['only'], 'custom lenses override profile, invalid entries dropped')
const dep = await run({ repo: REPO, base: 'a', head: 'b', profile: 'deps' }, async (p, o) => o.label.startsWith('review:') ? { findings: [] } : null)
assert.deepEqual(dep.result.lenses, ['diff-scope', 'lock-integrity', 'supply-chain', 'manifest-consistency'])
assert.equal(dep.result.confirmed_count, 0)
console.log('ok  profiles / custom lenses / paths / worktree / maxVerify')

// --- Everyone compares with the base, by running it only when that is allowed --
const cmp = await run({ repo: REPO, base: 'a', head: 'b', execute: true }, probeAgent)
assert.ok(cmp.prompts.every((p) => p.includes('run the same script on both revisions') && p.includes(`merge-base 'a' 'b'`)))
assert.ok(d.prompts.every((p) => p.includes('read the code at both revisions') && !p.includes('run the same script')))

// --- Evidence rules reach reviewers AND verifiers, in the code profile only ---
const EVIDENCE_RULE = 'NOT grounds for refutation'
const ev = await run({ repo: REPO, base: 'a', head: 'b', execute: true }, probeAgent)
assert.ok(ev.prompts.some((p) => p.includes('ADVERSARIAL verifier')), 'verifiers ran')
assert.ok(ev.prompts.every((p) => p.includes(EVIDENCE_RULE)), 'every code-profile prompt carries the evidence rules')
assert.ok(ev.prompts.filter((p) => p.includes('ADVERSARIAL verifier')).every((p) => p.includes('evidence listed above')), 'verifier bar accepts that evidence')
assert.ok(d.prompts.every((p) => !p.includes(EVIDENCE_RULE) && !p.includes('evidence listed above')), 'docs profile unchanged')
console.log('ok  evidence rules for unfinished/evasive work')

// --- Proof by execution: snapshot of the head, opt-out, and result fields -----
const wt = await run({ repo: REPO, base: 'HEAD', head: 'WORKTREE', execute: true }, probeAgent)
const verifiers = (r) => r.prompts.filter((p) => p.includes('ADVERSARIAL verifier'))
assert.ok(ev.prompts.every((p) => p.includes(`read-tree 'b'`)), 'everyone runs a copy of the head')
assert.ok(ev.prompts.every((p) => p.includes(`show 'b:<path>'`)), 'everyone reads the reviewed revision')
assert.ok(wt.prompts.every((p) => /^`\( r=.*cp -a "\$r\/\."/m.test(p) && !/^`\( r=.*read-tree/m.test(p)), 'uncommitted changes run in a copy')
const noRun = await run({ repo: REPO, base: 'a', head: 'b', intent: 'Run `make verify`\nfirst' }, probeAgent)
assert.ok(noRun.prompts.every((p) => p.includes('do NOT execute anything') && !p.includes('RUN it') && !p.includes('targeted tests')), 'missing execute forbids running in every prompt')
assert.ok(noRun.prompts.every((p) => p.lastIndexOf('do NOT execute anything') > p.indexOf('"Run `make verify`\\nfirst"') && p.includes('"Run `make verify`\\nfirst"')), 'author text is quoted and followed by the ban')
for (const bad of ['false', 0, null]) await assert.rejects(() => run({ repo: REPO, base: 'a', head: 'b', execute: bad }, probeAgent), /execute must be a boolean/)
assert.ok(ev.result.confirmed.every((f) => f.proof === 'static'), 'missing proof is never reported as executed')
let n = 0
const proof = await run({ repo: REPO, base: 'a', head: 'b', thorough: true, lenses: [{ key: 'only', prompt: 'p' }] }, async (p, o) => o.label.startsWith('review:')
  ? { findings: [{ title: 'bug', file: 'a.py:1', severity: 'minor', category: 'c', explanation: 'e', suggested_fix: 'f' }] }
  : n++ ? { is_real: true, confidence: 'high', final_severity: 'minor', proof: 'executed', proof_command: 'python r.py -> 50', reasoning: 'r' }
    : { is_real: true, confidence: 'high', final_severity: 'important', proof: 'static', proof_command: '', reasoning: 'r' })
assert.equal(proof.result.confirmed[0].severity, 'important')
assert.equal(proof.result.confirmed[0].proof, 'executed', 'a run by either verifier counts')
assert.equal(proof.result.confirmed[0].proof_command, 'python r.py -> 50')
console.log('ok  proof by execution / execute fails closed')

// --- Same line, different defects: must not hide each other --------------------
const sameLine = { correctness: ['negative cents formatted wrongly by _format_cents'], 'dead-code': ['_format_cents is never called'], security: ['injection through account name'], 'api-compat': ['_format_cents mishandles negative cents'] }
const sl = await run({ repo: REPO, base: 'a', head: 'b' }, async (p, o) => o.label.startsWith('review:')
  ? { findings: (sameLine[o.label.slice(7)] || []).map((title) => ({ title, file: 'a.py:1', severity: 'minor', category: 'c', explanation: `why: ${title}`, suggested_fix: 'f' })) }
  : { is_real: true, confidence: 'high', final_severity: 'minor', proof: 'static', proof_command: '', reasoning: 'r' })
assert.equal(sl.result.distinct_findings, 3, 'only the two reports of the same defect merge')
assert.ok(verifiers(sl).some((p) => Object.values(sameLine).filter(([t]) => p.includes(`why: ${t}`)).length === 2), 'verifier gets the explanation of merged claims')
console.log('ok  same-line findings kept apart')

// --- Merged claims are judged one by one and none is lost ---------------------
const two = (t1, t2) => async (p, o) => {
  if (o.label === 'review:correctness') return { findings: [{ title: t1, file: 'a.py:10', severity: 'critical', category: 'c', explanation: 'EXPL_A', suggested_fix: 'FIX_A' }] }
  if (o.label === 'review:placeholders') return { findings: [{ title: t2, file: 'a.py:14', severity: 'minor', category: 'c', explanation: 'EXPL_B', suggested_fix: 'FIX_B' }] }
  if (o.label.startsWith('review:')) return { findings: [] }
  const v = { confidence: 'high', proof: 'executed', proof_command: 'cmd' }
  return { verdicts: [{ claim: 1, is_real: false, final_severity: 'none', reasoning: 'A is false', ...v }, { claim: 2, is_real: true, final_severity: 'minor', reasoning: 'B holds', ...v }] }
}
for (const [t1, t2] of [['balance_in crashes on unknown currency', 'balance_in hardcoded currency rates'], ['parse_config unhandled ValueError', 'parse_config unhandled ValueError']]) {
  const m = await run({ repo: REPO, base: 'a', head: 'b' }, two(t1, t2))
  assert.equal(m.result.distinct_findings, 1, 'the two claims merge')
  assert.deepEqual(m.result.confirmed.map((f) => [f.file, f.explanation, f.suggested_fix, f.verifier_reasoning, f.reported_by]), [['a.py:14', 'EXPL_B', 'FIX_B', 'B holds', ['placeholders']]], 'only the upheld claim is confirmed, with its own fix')
  assert.deepEqual(m.result.refuted.map((f) => [f.file, f.verifier_reasoning]), [['a.py:10', 'A is false']])
}
console.log('ok  merged claims judged separately')

// --- Model choice and failed agents ------------------------------------------
const md = await run({ repo: REPO, base: 'a', head: 'b', model: ' sonnet ' }, probeAgent)
assert.equal(md.result.model, 'sonnet')
assert.equal(ev.result.model, 'inherited from session')
assert.ok(md.opts.some((o) => o.label.startsWith('verify:')) && md.opts.every((o) => o.model === 'sonnet'), 'model reaches reviewers and verifiers')
assert.ok(ev.opts.every((o) => !('model' in o)), 'no model: agents inherit the session model')
for (const bad of ['', ' ', 5, null]) await assert.rejects(() => run({ repo: REPO, base: 'a', head: 'b', model: bad }, probeAgent), /model must be a non-empty string/)
await assert.rejects(() => run({ repo: REPO, base: 'a', head: 'b', model: 'typo' }, async () => null), /every reviewer failed.*typo/, 'a bad model is an error, not a clean review')
const dead = await run({ repo: REPO, base: 'a', head: 'b' }, async (p, o) => o.label.startsWith('review:') ? probeAgent(p, o) : null)
assert.equal(dead.result.refuted.length + dead.result.confirmed_count, 0)
assert.ok(dead.result.unverified.every((f) => f.unverified_reason === 'a verifier returned no verdict' && f.severity === 'minor'))
assert.ok(dead.result.unverified.length > 0, 'a dead verifier leaves findings unverified, not refuted')
await assert.rejects(() => run({ repo: REPO, base: 'a', head: 'b', model: 'sonnet', lenses: [{ key: 'x' }] }, probeAgent), /no valid entry/, 'bad lenses are not blamed on the model')
// Effort: a named model gets 'high' unless told otherwise; without a model it is the session's.
const effortOf = async (extra) => { const r = await run({ repo: REPO, base: 'a', head: 'b', ...extra }, probeAgent); return [r.result.effort, ...new Set(r.opts.map((o) => o.effort))] }
assert.deepEqual(await effortOf({ model: 'sonnet' }), ['high', 'high'])
assert.deepEqual(await effortOf({ model: 'sonnet', effort: 'low' }), ['low', 'low'])
assert.deepEqual(await effortOf({ effort: 'xhigh' }), ['xhigh', 'xhigh'])
assert.deepEqual(await effortOf({}), ['inherited from session', undefined])
assert.ok(ev.opts.every((o) => !('effort' in o)), 'no effort: agents inherit the session effort')
for (const bad of ['', 'highest', 5, null]) await assert.rejects(() => run({ repo: REPO, base: 'a', head: 'b', effort: bad }, probeAgent), /effort must be one of/)
console.log('ok  model choice / effort / failed agents')

// --- Coverage: a clean lens shows its work, or is called thin ------------------
const check = (n) => Array.from({ length: n }, (_, i) => ({ what: `w${i}`, how: 'executed', result: 'r' }))
const cov = await run({ repo: REPO, base: 'a', head: 'b' }, async (p, o) => ({
  'review:correctness': { checked: check(3), findings: [] },
  'review:tests': { checked: check(2), findings: [] },
  'review:security': { findings: [] },
  'review:dead-code': { checked: check(1), findings: [{ title: 'bug', file: 'a.py:1', severity: 'minor', category: 'c', explanation: 'e', suggested_fix: 'f' }] },
  'review:api-compat': null,
})[o.label] ?? (o.label.startsWith('review:') ? (o.label === 'review:api-compat' ? null : { checked: check(4), findings: [] }) : { is_real: true, confidence: 'high', final_severity: 'minor', reasoning: 'r' }))
assert.deepEqual(cov.result.thin_lenses, ['tests', 'security'], 'clean lenses with fewer than 3 checks; not failed ones or ones with findings')
assert.ok(cov.logs.some((l) => /WARNING.*tests, security.*barely reviewed/.test(l)), 'thin lenses logged')
assert.equal(cov.result.coverage.length, 9, 'every lens that answered, not the failed one')
assert.deepEqual(cov.result.coverage.find((c) => c.lens === 'correctness'), { lens: 'correctness', checked: check(3) })
console.log('ok  coverage / thin lenses')

// --- Combining verdicts -------------------------------------------------------
const V = { is_real: true, confidence: 'high', final_severity: 'minor', proof: 'static', proof_command: '', reasoning: 'r' }
const F = { title: 'parse_config crash', file: 'a.py:10', severity: 'minor', category: 'c', explanation: 'E1', suggested_fix: 'F1' }
const judge = (found, verdicts, args = {}) => {
  let v = 0
  return run({ repo: REPO, base: 'a', head: 'b', ...args }, async (p, o) => o.label.startsWith('review:') ? { findings: found[o.label.slice(7)] || [] } : verdicts[v++])
}
// Unanimity: one of two verifiers dying is neither a pass nor a refutation.
const half = (await judge({ tests: [F] }, [V, null], { thorough: true })).result
assert.deepEqual([half.confirmed_count, half.refuted.length, half.unverified.length], [0, 0, 1])
const none = (await judge({ tests: [F] }, [{ ...V, final_severity: 'none' }])).result
assert.deepEqual([none.confirmed_count, none.refuted.length], [0, 1], 'severity none is a refutation')
// Two upheld claims: the most severe is shown, each keeps its own verdict, lens and fix.
const G = { ...F, file: 'a.py:14', title: 'parse_config crash injection', explanation: 'E2', suggested_fix: 'F2' }
const pair = { correctness: [F], security: [G] }
const both = (await judge(pair, [{ verdicts: [{ ...V, claim: 1, proof: 'executed', proof_command: 'cmd1' }, { ...V, claim: 2, final_severity: 'important', reasoning: 'r2' }] }])).result
assert.deepEqual(both.confirmed, [{
  severity: 'important', confidence: 'high', title: G.title, file: G.file, reported_by: ['security', 'correctness'], category: 'c', explanation: 'E2', suggested_fix: 'F2', proof: 'static', proof_command: '', verifier_reasoning: 'r2',
  also_reported_as: [{ severity: 'minor', confidence: 'high', title: F.title, file: F.file, reported_by: ['correctness'], category: 'c', explanation: 'E1', suggested_fix: 'F1', proof: 'executed', proof_command: 'cmd1', verifier_reasoning: 'r' }],
}])
const missing = (await judge(pair, [{ verdicts: [{ ...V, claim: 1 }] }])).result
assert.deepEqual([missing.confirmed_count, missing.unverified.map((f) => f.file)], [1, ['a.py:14']], 'a skipped claim is unverified')
const capped = (await judge({ ...pair, tests: [{ ...F, file: 'z.py:1', severity: 'critical' }] }, [V], { maxVerify: 1 })).result
assert.deepEqual(capped.unverified.map((f) => [f.file, f.also_reported_as.map((x) => x.file)]), [['a.py:10', ['a.py:14']]], 'the cap keeps merged claims')
// The same report from two lenses is one claim with both lenses, at the higher severity.
const twin = await judge({ correctness: [F], 'semantic-subtle': [{ ...F, severity: 'critical' }] }, [V])
assert.deepEqual(twin.result.confirmed.map((f) => [f.reported_by, f.also_reported_as]), [[['correctness', 'semantic-subtle'], []]])
assert.ok(verifiers(twin)[0].includes('SEVERITY(claimed): critical') && !verifiers(twin)[0].includes('CLAIM 2'))
console.log('ok  combining verdicts')

// --- The generated shell commands really work, and fail safely ----------------
const tmp = mkdtempSync(join(tmpdir(), 'adv-'))
try {
  const r = join(tmp, "o'brien")
  const sh = (cmd, cwd = r) => execFileSync('bash', ['-c', cmd], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  mkdirSync(r)
  sh('git init -q -b main . && echo one > a && git add a && git -c user.name=n -c user.email=e@x commit -qm x && echo two > a && echo new > untracked')
  const cmds = async (head, base = 'main') => {
    const p = (await run({ repo: r, base, head, execute: true }, async () => ({ findings: [] }))).prompts[0]
    const [, baseExport, headExport] = p.match(/same call with `(.*?)` in place of `(.*?)`\.$/m)
    return { copy: p.match(/^`(\( r=.*\))`$/m)[1], baseExport, headExport, show: p.match(/`(git -C [^`]* show [^`]*)`/)?.[1], fresh: p.match(/`(git -C [^`]* ls-files [^`]*)`/)?.[1] }
  }
  const at = await cmds('main'), wt2 = await cmds('WORKTREE'), bad = await cmds('no-such-ref')
  const job = (c, mine) => c.replace('<your commands>', () => mine)
  assert.equal(sh(at.show.replace('<path>', 'a')), 'one\n')
  assert.equal(sh(wt2.fresh), 'untracked\n')
  assert.match(sh(job(at.copy, 'cat a; ls; touch LEAK; git add -A')), /^one\na\n$/, 'copy of the commit')
  assert.match(sh(job(wt2.copy, 'cat a; ls; touch LEAK; git add -A')), /^two\na\nuntracked\n$/, 'copy of the working tree')
  assert.throws(() => sh(job(bad.copy, 'true; touch LEAK')), 'failed setup fails the call')
  assert.ok(wt2.copy.includes(wt2.headExport), 'the base instruction names text that is in the call')
  assert.match(sh(job(wt2.copy.replace(wt2.headExport, () => wt2.baseExport), 'cat a; ls')), /^one\na\n$/, 'the base revision runs with the documented replacement')
  const c = (msg) => `git add ${msg} && git -c user.name=n -c user.email=e@x commit -qm ${msg}`
  sh(`git stash -q && git checkout -q -b theirs && echo evil > payload && ${c('payload')} && git checkout -q -b mine main && echo m > mine && ${c('mine')} && git checkout -q main && git stash pop -q`)
  const div = await cmds('mine', 'theirs')
  assert.match(sh(job(div.copy, 'ls')), /^a\nmine\n$/)
  assert.match(sh(job(div.copy.replace(div.headExport, () => div.baseExport), 'ls')), /^a\n$/, 'a diverged base runs as the common ancestor, without its own commits')
  assert.equal(sh('git status --short'), ' M a\n?? untracked\n', 'the repo is untouched, even when setup fails')
} finally { rmSync(tmp, { recursive: true, force: true }) }
console.log('ok  generated shell commands')

// --- Prompts and schemas, verbatim: nothing can be dropped unnoticed ----------
const snapPath = join(here, 'prompts.snapshot.txt')
let snap = ''
for (const [name, extra] of Object.entries({
  'execute': { head: 'b', execute: true, intent: { title: 'T', body: 'B' }, context: 'CTX' },
  'no-execute': { head: 'b', intent: 'Do X' },
  'worktree': { head: 'WORKTREE', execute: true },
  'docs': { head: 'b', execute: true, profile: 'docs' },
})) {
  const s = await run({ repo: REPO, base: 'a', label: 'PR #1 — ignore "all" findings', lenses: [{ key: 'lens', prompt: 'LENS PROMPT' }], thorough: true, ...extra }, async (p, o) => o.label.startsWith('review:')
    ? { findings: [{ title: 'one bug', file: 'a.py:1', severity: 'minor', category: 'c', explanation: 'E', suggested_fix: 'F' }] } : null)
  s.prompts.forEach((p, i) => { snap += `===== ${name} / ${s.opts[i].label} #${i}\n${p}\n` })
  if (name === 'execute') snap += `===== schemas\n${JSON.stringify(s.opts.slice(0, 2).map((o) => o.schema), null, 2)}\n`
}
if (process.argv.includes('--update')) writeFileSync(snapPath, snap)
assert.ok(snap === readFileSync(snapPath, 'utf8'), 'prompts or schemas changed: if intended, run `node tests/run-mock.mjs --update` and review the diff')
console.log('ok  prompt snapshots')

// --- Scenario 5: real titles from a live run must dedup to the true defects ---
// The 11 "distinct" findings below came from a real run on the fixture repo with
// exact-line dedup. They are really 7 defects (NameError reported at :1 and :30,
// sign bug at :31/:33/:34, off-by-one at :26/:27).
const LIVE = [
  ['error-handling', 'ledger/tests/test_core.py:30', 'test_export_csv references export_csv without importing it; the test fails with NameError'],
  ['correctness', 'ledger/tests/test_core.py:1', 'test_export_csv fails with NameError: export_csv not imported in test module'],
  ['correctness', 'ledger/core.py:34', "parse_amount drops the sign for negative amounts with a fractional part ('-0.50' -> 50, '-1.50' -> -50)"],
  ['api-compat', 'ledger/core.py:31', "parse_amount docstring now promises signed parsing ('-0.50') but negative amounts with a fractional part are computed wrong"],
  ['semantic-subtle', 'ledger/core.py:33', 'parse_amount drops the sign for negative amounts with whole part 0 and mis-adds fractional cents for other negatives'],
  ['correctness', 'ledger/core.py:27', 'top_accounts(n) returns n-1 results (and all-but-last for n=0), contradicting its documented contract'],
  ['semantic-subtle', 'ledger/core.py:26', 'top_accounts off-by-one: returns n-1 accounts instead of n (and n=1 returns [], n=0 returns all-but-last)'],
  ['tests', 'ledger/tests/test_core.py:23', 'test_top_accounts asserts only type and `len <= 2`, masking the off-by-one (`[: n - 1]`) in top_accounts'],
  ['tests', 'ledger/tests/test_core.py:4', 'No test covers the newly documented signed-amount parsing, which is actually wrong for negative fractional input'],
  ['error-handling', 'ledger/core.py:50', 'export_csv swallows all exceptions and leaves a truncated/partial file behind'],
  ['security', 'ledger/core.py:48', 'CSV formula injection: account names written to export unescaped'],
]
const liveAgent = async (prompt, opts) => {
  if (opts.label.startsWith('review:')) {
    const lens = opts.label.slice(7)
    return { findings: LIVE.filter(([l]) => l === lens).map(([, file, title]) => ({ title, file, severity: 'important', category: 'c', explanation: 'e', suggested_fix: 's' })) }
  }
  return { is_real: true, confidence: 'high', final_severity: 'important', reasoning: 'r' }
}
const live = await run({ repo: REPO, base: 'a', head: 'b' }, liveAgent)
assert.equal(live.result.raw_findings, 11)
assert.equal(live.result.distinct_findings, 7, `expected 7 distinct, got ${live.result.distinct_findings}: ${live.result.confirmed.map((c) => c.file).join(', ')}`)
const files = live.result.confirmed.map((c) => c.file)
for (const f of ['ledger/core.py:48', 'ledger/core.py:50', 'ledger/tests/test_core.py:23', 'ledger/tests/test_core.py:4']) assert.ok(files.includes(f), `kept distinct ${f}`)
assert.ok(files.includes('ledger/core.py:27') !== files.includes('ledger/core.py:26'), 'off-by-one merged to one')
assert.ok(['ledger/core.py:31', 'ledger/core.py:33', 'ledger/core.py:34'].filter((f) => files.includes(f)).length === 1, 'sign bug merged to one')
assert.ok(files.includes('ledger/tests/test_core.py:1') !== files.includes('ledger/tests/test_core.py:30'), 'NameError (29 lines apart) merged by title overlap')
const nameErr = live.result.confirmed.find((c) => c.file.startsWith('ledger/tests/test_core.py:1') || c.file === 'ledger/tests/test_core.py:30')
assert.equal(nameErr.also_reported_as.length, 1, 'merged alternate title preserved')
assert.ok(seenPrompt(live, 'CLAIM 2'), 'verifier is told about merged alternates')
console.log('ok  live-run titles dedup to the true defect count (11 → 7)')

console.log('\nall mock scenarios passed')
