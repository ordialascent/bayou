// The text form: loading, validation, and saving without disturbing untouched files.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createProject, loadProject, nextId, saveProject, validate } from '../src/project.ts'

function copy() {
  const dir = mkdtempSync(join(tmpdir(), 'bayou-test-'))
  cpSync(resolve(import.meta.dirname, '../../projects'), dir, { recursive: true })
  return dir
}

test('the calories project loads without problems', () => {
  const p = loadProject(copy(), 'calories')
  assert.deepEqual(p.problems, [])
  assert.deepEqual(p.flows.map((f) => f.name), ['ask', 'david', 'log'])
  assert.equal(p.things.find((t) => t.name === 'notification-rules')!.scope, 'global')
  assert.equal(nextId(p), 'CAL-8')
})

test('saving an unchanged project rewrites nothing, comments included', () => {
  const ws = copy()
  const days = join(ws, 'calories/tables/days.yaml')
  const before = readFileSync(days, 'utf8')
  assert.match(before, /^# One row per day/m)
  const { dir, problems, version, ...doc } = loadProject(ws, 'calories')
  saveProject(ws, doc)
  assert.equal(readFileSync(days, 'utf8'), before)
  assert.equal(loadProject(ws, 'calories').version, version)
})

test('saving changes only the files that changed, and removes what was deleted', () => {
  const ws = copy()
  const { dir, problems, version, ...doc } = loadProject(ws, 'calories')
  const ask = join(ws, 'calories/flows/ask.yaml')
  const askTime = statSync(ask).mtimeMs
  const log = doc.flows.find((f) => f.name === 'log')!
  log.steps.find((s) => s.id === 'CAL-3')!.title = 'Confirm the entry'
  doc.flows = doc.flows.filter((f) => f.name !== 'david')
  doc.things = doc.things.filter((t) => t.name !== 'david-persona')
  saveProject(ws, doc)

  assert.equal(statSync(ask).mtimeMs, askTime)
  assert.match(readFileSync(join(ws, 'calories/flows/log.yaml'), 'utf8'), /title: Confirm the entry/)
  assert.equal(existsSync(join(ws, 'calories/flows/david.yaml')), false)
  assert.equal(existsSync(join(ws, 'calories/scripts/close-day.mjs')), false)
  assert.equal(existsSync(join(ws, 'calories/things/david-persona.md')), false)
  assert.equal(existsSync(join(ws, 'global/things/notification-rules.md')), true)
  const again = loadProject(ws, 'calories')
  assert.deepEqual(again.problems, [])
  assert.deepEqual(again.flows.find((f) => f.name === 'log'), log)
})

test('validation names what is wrong', () => {
  const { dir, problems, version, ...doc } = loadProject(copy(), 'calories')
  const step = doc.flows.find((f) => f.name === 'log')!.steps[0]
  step.next = [{ to: 'CAL-99' }]
  step.inject = ['meals', 'nope']
  assert.deepEqual(validate(doc), [
    'CAL-1: transition to CAL-99, which is not a step of flow log',
    'CAL-1: only plaintext things can be injected ("meals" is a table)',
    'CAL-1: injects unknown thing "nope"',
  ])
})

test('a new project starts empty and valid', () => {
  const ws = copy()
  createProject(ws, 'chores', 'CHO', 'Europe/Berlin')
  assert.deepEqual(loadProject(ws, 'chores').problems, [])
  assert.throws(() => createProject(ws, 'Bad Name', 'X'), /lowercase/)
})
