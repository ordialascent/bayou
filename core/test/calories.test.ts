// The three calorie flows, run end to end through the engine as an agent would.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Bayou, BayouError } from '../src/engine.ts'

function setup(at = '2026-12-14T11:30:00Z') {
  const dir = mkdtempSync(join(tmpdir(), 'bayou-test-'))
  cpSync(resolve(import.meta.dirname, '../../projects'), join(dir, 'projects'), { recursive: true })
  const state = { now: new Date(at) }
  const bayou = new Bayou({ workspace: join(dir, 'projects'), data: join(dir, 'data'), clock: () => state.now })
  return { bayou, dir, at: (iso: string) => (state.now = new Date(iso)) }
}
const runOf = (text: string) => Number(/^run (\d+)/.exec(text)![1])
const dataOf = (text: string) => JSON.parse(/^data: (.*)$/m.exec(text)![1])

async function log(bayou: Bayou, row: object) {
  const run = runOf(await bayou.enter('calories.log'))
  bayou.write(run, 'meals', row)
  return { run, reply: await bayou.next(run) }
}

test('log: first step carries only its prompt, inject and access', async () => {
  const { bayou } = setup()
  const reply = await bayou.enter('calories.log')
  assert.match(reply, /^run 1 · Mon 2026-12-14 12:30 Europe\/Berlin\n/)
  assert.match(reply, /Work out what Chris ate/)
  assert.match(reply, /## nutrition-rules/)
  assert.match(reply, /things: meals\(id, eaten_at\*, description\*, kcal:number\*, protein_g:number, sources; auto: day\)/)
  assert.match(reply, /then: next\(1\)$/)
  assert.doesNotMatch(reply, /david|budget-rules|Confirm the entry/i)
  bayou.close()
})

test('log: an open day goes to the confirmation with today\'s budget', async () => {
  const { bayou } = setup()
  const { run, reply } = await log(bayou, { eaten_at: '2026-12-14T12:15', description: '2 eggs, toast', kcal: 420.4, protein_g: 24 })
  assert.match(reply, /^Confirm the entry/)
  assert.match(reply, /last step$/)
  const data = dataOf(reply)
  assert.equal(data.closed, false)
  assert.deepEqual(data.today, { day: '2026-12-14', kcal: 420, budget: 2200, remaining: 1780, protein_g: 24, protein_target: 150 })
  await assert.rejects(bayou.next(run), /finished/)
  bayou.close()
})

test('log: next without a saved meal keeps the run on the first step', async () => {
  const { bayou } = setup()
  const run = runOf(await bayou.enter('calories.log'))
  await assert.rejects(bayou.next(run), /no meal was saved/)
  bayou.write(run, 'meals', { eaten_at: '2026-12-14T08:00', description: 'oats', kcal: 300 })
  assert.match(await bayou.next(run), /^Confirm/)
  bayou.close()
})

test('access: a step reaches only the things it lists, and rows are validated', async () => {
  const { bayou } = setup()
  const run = runOf(await bayou.enter('calories.log'))
  assert.throws(() => bayou.read(run, 'days'), /no access to "days"\. It can use: meals/)
  assert.throws(() => bayou.write(run, 'meals', { description: 'x', kcal: 1 }), /"eaten_at" is required/)
  assert.throws(() => bayou.write(run, 'meals', { eaten_at: 'x', description: 'x', kcal: 'lots' }), /must be a number/)
  assert.throws(() => bayou.write(run, 'meals', { eaten_at: 'x', description: 'x', kcal: 1, day: 'y' }), /calculated automatically/)
  assert.equal(bayou.write(run, 'meals', { eaten_at: '2026-12-14T08:00', description: 'oats', kcal: 300 }), 'id 1')
  assert.equal(bayou.write(run, 'meals', { kcal: 320 }, 1), 'id 1')
  assert.equal(bayou.read(run, 'meals'), 'id\teaten_at\tdescription\tkcal\tprotein_g\tsources\tday\n1\t2026-12-14T08:00\toats\t320\t\t\t2026-12-14')
  assert.equal(bayou.read(run, 'meals', { 'kcal >': 500 }), 'no rows')
  assert.throws(() => bayou.read(999, 'meals'), BayouError)
  bayou.close()
})

test('ask: days has a row for today before anything is logged', async () => {
  const { bayou } = setup()
  const reply = await bayou.enter('calories.ask')
  assert.match(reply, /last step$/)
  const rows = bayou.read(runOf(reply), 'days', { day: '2026-12-14' }).split('\n')
  assert.equal(rows[0], 'day\tkcal\tprotein_g\tmeals\tbudget\tremaining\tprotein_target\tdebt\tclosed\tclosed_at\tsnapshot')
  assert.equal(rows[1].split('\t').slice(0, 8).join(','), '2026-12-14,0,0,0,2200,2200,150,-2200')
  bayou.close()
})

test('david: closes the day, passes the numbers on, and does not run twice', async () => {
  const { bayou, at } = setup()
  for (const [day, kcal] of [['2026-12-05', 2000], ['2026-12-12', 2500], ['2026-12-13', 2300]] as const)
    await log(bayou, { eaten_at: `${day}T13:00`, description: 'food', kcal })
  await log(bayou, { eaten_at: '2026-12-14T13:00', description: 'pizza', kcal: 2600, protein_g: 90 })

  at('2026-12-14T20:00:00Z') // 21:00 in Berlin
  const reply = await bayou.enter('calories.david')
  assert.match(reply, /Be David/)
  for (const thing of ['david-persona', 'budget-rules', 'notification-rules']) assert.match(reply, new RegExp(`## ${thing}`))
  assert.match(reply, /things: david_messages\(/)
  assert.deepEqual(dataOf(reply), {
    day: '2026-12-14', kcal: 2600, budget: 2200, over_budget: 400, protein_g: 90, protein_target: 150, meals: 1,
    debt: 600, avg_7_days: 2467, trend: 'rising', avg_change_vs_previous_7_days: 467,
  })
  const run = runOf(reply)
  assert.equal(bayou.read(run, 'david_messages'), 'no rows')
  bayou.write(run, 'david_messages', { day: '2026-12-14', message: 'Stay hard.', sent_at: '2026-12-14T21:01' })

  const again = await bayou.enter('calories.david')
  assert.match(again, /\ndone\ndata: \{"already_closed":true/)
  bayou.close()
})

test('hotfix: a meal logged into a closed day reports the difference to the snapshot', async () => {
  const { bayou, at } = setup()
  await log(bayou, { eaten_at: '2026-12-14T13:00', description: 'pizza', kcal: 2600 })
  at('2026-12-14T20:00:00Z')
  await bayou.enter('calories.david')

  at('2026-12-14T21:30:00Z')
  const late = await log(bayou, { eaten_at: '2026-12-14T22:20', description: 'ice cream', kcal: 300 })
  assert.match(late.reply, /^HOTFIX/)
  const data = dataOf(late.reply)
  assert.deepEqual(data.reported, { kcal: 2600, debt: 400 })
  assert.deepEqual(data.now, { kcal: 2900, debt: 700 })

  at('2026-12-15T08:00:00Z') // next morning, backdated meal
  const backdated = await log(bayou, { eaten_at: '2026-12-14T23:00', description: 'beer', kcal: 200 })
  assert.match(backdated.reply, /^HOTFIX/)
  assert.deepEqual(dataOf(backdated.reply).now, { kcal: 3100, debt: 900 })
  assert.equal(dataOf(backdated.reply).today.day, '2026-12-15')
  bayou.close()
})

test('runs: separate sessions get separate runs, and idle runs expire', async () => {
  const { bayou, at } = setup()
  const a = runOf(await bayou.enter('calories.log'))
  const b = runOf(await bayou.enter('calories.log'))
  assert.notEqual(a, b)
  bayou.write(b, 'meals', { eaten_at: '2026-12-14T08:00', description: 'oats', kcal: 300 })
  await assert.rejects(bayou.next(a), /no meal was saved/) // b's meal does not count for a
  at('2026-12-15T12:00:00Z')
  await assert.rejects(bayou.next(a), /expired/)
  const listed = bayou.runs('calories')
  assert.equal(listed.find((r) => r.id === a)!.stale, true)
  bayou.close()
})

test('text form: edits on disk apply to the next call, and budget values feed the tables', async () => {
  const { bayou, dir } = setup()
  const rules = join(dir, 'projects/calories/things/budget-rules.md')
  writeFileSync(rules, readFileSync(rules, 'utf8').replace('kcal_budget: 2200', 'kcal_budget: 1800'))
  const { reply } = await log(bayou, { eaten_at: '2026-12-14T12:00', description: 'x', kcal: 500 })
  assert.equal(dataOf(reply).today.remaining, 1300)

  const flow = join(dir, 'projects/calories/flows/ask.yaml')
  writeFileSync(flow, readFileSync(flow, 'utf8').replace('Log nothing.', 'Log nothing at all.'))
  assert.match(await bayou.enter('calories.ask'), /Log nothing at all\./)
  await assert.rejects(bayou.enter('calories.nope'), /Flows: calories\.ask, calories\.david, calories\.log/)
  bayou.close()
})
