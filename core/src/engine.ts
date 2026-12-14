// The flow engine: runs, step traversal, script steps and thing access.
// Everything an agent receives is rendered here, as short plain text.
import { mkdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  frontMatter,
  listProjects,
  loadProject,
  mtime,
  writeText,
  type Flow,
  type LoadedProject,
  type Step,
  type TableThing,
  type Thing,
} from './project.ts'
import { TableError, Tables, type Row } from './tables.ts'

/** An error whose message is meant for the agent. */
export class BayouError extends Error {}

export interface BayouOptions {
  /** Folder that holds the project folders and `global/`. */
  workspace: string
  /** Folder for databases. */
  data: string
  /** Injected in tests. */
  clock?: () => Date
}

interface Run {
  id: number
  project: string
  flow: string
  step: string
  status: 'open' | 'done'
  data: unknown
  written: { thing: string; key: unknown }[]
  created: string
  updated: string
}

const RUN_TTL_MS = 24 * 60 * 60 * 1000
const MAX_SCRIPT_CHAIN = 50

export class Bayou {
  readonly opts: BayouOptions
  private sys: DatabaseSync
  private tables = new Map<string, Tables>()

  constructor(opts: BayouOptions) {
    this.opts = opts
    mkdirSync(opts.data, { recursive: true })
    this.sys = new DatabaseSync(join(opts.data, 'bayou.db'))
    this.sys.exec(`
      PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, flow TEXT NOT NULL, step TEXT NOT NULL,
        status TEXT NOT NULL, data TEXT, written TEXT NOT NULL DEFAULT '[]', created TEXT NOT NULL, updated TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS run_steps (run INTEGER NOT NULL, step TEXT NOT NULL, at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS run_steps_run ON run_steps (run);`)
  }

  close(): void {
    this.sys.close()
    for (const t of this.tables.values()) t.close()
    this.tables.clear()
  }

  // ---- time -------------------------------------------------------------

  private date(): Date {
    return this.opts.clock?.() ?? new Date()
  }

  /** Local date, time and weekday in a time zone. */
  private local(tz: string): { day: string; time: string; weekday: string } {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-GB', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
        weekday: 'short',
      })
        .formatToParts(this.date())
        .map((p) => [p.type, p.value]),
    )
    return { day: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}`, weekday: parts.weekday }
  }

  // ---- projects ---------------------------------------------------------

  project(name: string): LoadedProject {
    if (!listProjects(this.opts.workspace).includes(name)) throw new BayouError(`no project "${name}"`)
    return loadProject(this.opts.workspace, name)
  }

  /** The project's tables, set up to match its current definitions. */
  tablesOf(p: LoadedProject): Tables {
    let t = this.tables.get(p.name)
    if (!t) this.tables.set(p.name, (t = new Tables(join(this.opts.data, `${p.name}.db`))))
    t.env = {
      value: (thing, key) => {
        const found = p.things.find((x) => x.name === thing)
        return found?.kind === 'text' ? (frontMatter(found.text)[key] ?? null) : null
      },
      today: () => this.local(p.timezone).day,
    }
    t.sync(p.things.filter((x): x is TableThing => x.kind === 'table'))
    return t
  }

  // ---- runs -------------------------------------------------------------

  private loadRun(id: number): Run {
    const r = this.sys.prepare('SELECT * FROM runs WHERE id = ?').get(id) as any
    if (!r) throw new BayouError(`no run ${id}. Call enter to start one.`)
    return { ...r, data: r.data == null ? undefined : JSON.parse(r.data), written: JSON.parse(r.written) }
  }

  private saveRun(r: Run): void {
    r.updated = this.date().toISOString()
    this.sys
      .prepare('UPDATE runs SET step = ?, status = ?, data = ?, written = ?, updated = ? WHERE id = ?')
      .run(r.step, r.status, r.data === undefined ? null : JSON.stringify(r.data), JSON.stringify(r.written), r.updated, r.id)
  }

  private activeRun(id: number): { run: Run; p: LoadedProject; flow: Flow; step: Step } {
    const run = this.loadRun(id)
    if (this.date().getTime() - new Date(run.updated).getTime() > RUN_TTL_MS)
      throw new BayouError(`run ${id} expired after 24 idle hours. Call enter to start a new one.`)
    const p = this.project(run.project)
    const flow = p.flows.find((f) => f.name === run.flow)
    const step = flow?.steps.find((s) => s.id === run.step)
    if (!flow || !step) throw new BayouError(`run ${id} is at ${run.step}, which no longer exists. Call enter to start a new one.`)
    return { run, p, flow, step }
  }

  /** Recent runs of a project, newest first, for the canvas. */
  runs(project: string, limit = 50): (Omit<Run, 'data' | 'written'> & { stale: boolean; path: string[] })[] {
    const rows = this.sys.prepare('SELECT * FROM runs WHERE project = ? ORDER BY id DESC LIMIT ?').all(project, limit) as any[]
    const steps = this.sys.prepare('SELECT step FROM run_steps WHERE run = ? ORDER BY rowid')
    return rows.map(({ data, written, ...r }) => ({
      ...r,
      stale: r.status === 'open' && this.date().getTime() - new Date(r.updated).getTime() > RUN_TTL_MS,
      path: (steps.all(r.id) as { step: string }[]).map((s) => s.step),
    }))
  }

  // ---- the four agent operations ----------------------------------------

  /** Start a run of `project.flow` (or `project.flow.entry`) and return its first prompt. */
  async enter(ref: string, data?: unknown): Promise<string> {
    const [projectName, flowName, entryName = 'main'] = ref.trim().split('.')
    const projects = listProjects(this.opts.workspace)
    if (!projectName || !flowName || !projects.includes(projectName)) {
      const all = projects.flatMap((n) => loadProject(this.opts.workspace, n).flows.map((f) => `${n}.${f.name}`))
      throw new BayouError(`no flow "${ref}". Flows: ${all.join(', ') || 'none'}`)
    }
    const p = this.project(projectName)
    const flow = p.flows.find((f) => f.name === flowName)
    if (!flow) throw new BayouError(`no flow "${ref}". Flows: ${p.flows.map((f) => `${p.name}.${f.name}`).join(', ')}`)
    const entry = flow.entries[entryName]
    if (!entry) throw new BayouError(`flow ${p.name}.${flow.name} has no entry "${entryName}". Entries: ${Object.keys(flow.entries).join(', ')}`)
    if (p.problems.length) throw new BayouError(`project ${p.name} has problems that must be fixed first:\n- ${p.problems.join('\n- ')}`)

    const now = this.date().toISOString()
    const id = Number(
      this.sys
        .prepare("INSERT INTO runs (project, flow, step, status, created, updated) VALUES (?, ?, ?, 'open', ?, ?)")
        .run(p.name, flow.name, entry, now, now).lastInsertRowid,
    )
    const run: Run = { id, project: p.name, flow: flow.name, step: entry, status: 'open', data, written: [], created: now, updated: now }
    try {
      const body = await this.advance(run, p, flow, entry)
      const t = this.local(p.timezone)
      return `run ${id} · ${t.weekday} ${t.day} ${t.time} ${p.timezone}\n${body}`
    } catch (e) {
      this.sys.prepare('DELETE FROM runs WHERE id = ?').run(id)
      this.sys.prepare('DELETE FROM run_steps WHERE run = ?').run(id)
      throw e
    }
  }

  /** Leave the current step and return the next prompt. */
  async next(id: number, choice?: string, data?: unknown): Promise<string> {
    const { run, p, flow, step } = this.activeRun(id)
    if (run.status === 'done') throw new BayouError(`run ${id} is finished.`)
    if (p.problems.length) throw new BayouError(`project ${p.name} has problems that must be fixed first:\n- ${p.problems.join('\n- ')}`)
    if (data !== undefined) run.data = data

    let to: string | undefined
    if (step.next.length) {
      const labelled = step.next.filter((t) => t.when)
      const open = step.next.find((t) => !t.when)
      if (choice != null && choice !== '') {
        const hit = labelled.find((t) => t.when!.toLowerCase() === choice.trim().toLowerCase())
        if (!hit) throw new BayouError(labelled.length ? `no choice "${choice}". Choices: ${labelled.map((t) => t.when).join(' | ')}` : 'this step takes no choice')
        to = hit.to
      } else if (open) to = open.to
      else throw new BayouError(`choose one: ${labelled.map((t) => t.when).join(' | ')}`)
    }
    if (!to) {
      run.status = 'done'
      this.saveRun(run)
      return 'done'
    }
    return this.advance(run, p, flow, to)
  }

  /** Read a thing the current step gives access to. */
  read(id: number, thingName: string, where?: Row, limit?: number): string {
    const { p, thing } = this.accessible(id, thingName)
    if (thing.kind === 'text') return thing.text
    try {
      const tables = this.tablesOf(p)
      const max = Math.max(1, Math.min(limit ?? 20, 200))
      const rows = tables.find(thing.name, where ?? {}, { limit: max + 1 })
      if (!rows.length) return 'no rows'
      const more = rows.length > max
      const cols = tables.table(thing.name).readable
      const lines = [cols.join('\t'), ...rows.slice(0, max).map((r) => cols.map((c) => cell(r[c])).join('\t'))]
      if (more) lines.push(`(more rows; narrow "where" or raise "limit")`)
      return lines.join('\n')
    } catch (e) {
      throw asBayou(e)
    }
  }

  /** Write a thing the current step gives access to. Returns the row's key for tables. */
  write(id: number, thingName: string, data: unknown, key?: unknown): string {
    const { run, p, thing } = this.accessible(id, thingName)
    if (thing.kind === 'text') {
      if (typeof data !== 'string') throw new BayouError(`${thing.name} is plain text; pass the full new text as a string`)
      writeText(this.opts.workspace, p.name, thing, data)
      return 'saved'
    }
    try {
      const tables = this.tablesOf(p)
      const row = typeof data === 'string' ? parseRow(data) : (data as Row)
      if (key == null || key === '') key = tables.insert(thing.name, row)
      else tables.update(thing.name, key, row)
      if (!run.written.some((w) => w.thing === thing.name && w.key === key)) run.written.push({ thing: thing.name, key })
      this.saveRun(run)
      return `${tables.table(thing.name).key} ${key}`
    } catch (e) {
      throw asBayou(e)
    }
  }

  private accessible(id: number, thingName: string): { run: Run; p: LoadedProject; thing: Thing } {
    const { run, p, step } = this.activeRun(id)
    if (!step.access.includes(thingName))
      throw new BayouError(step.access.length ? `this step has no access to "${thingName}". It can use: ${step.access.join(', ')}` : 'this step has no access to any thing')
    const thing = p.things.find((t) => t.name === thingName)
    if (!thing) throw new BayouError(`thing "${thingName}" no longer exists`)
    return { run, p, thing }
  }

  // ---- traversal ----------------------------------------------------------

  /** Move the run to `to`, running script steps until a prompt step or the end is reached. */
  private async advance(run: Run, p: LoadedProject, flow: Flow, to: string): Promise<string> {
    // Scripts are loaded up front so they can all run in one database transaction.
    const scripts = new Map<string, (ctx: any) => unknown>()
    for (const s of flow.steps)
      if (s.kind === 'script' && s.script) {
        const file = join(p.dir, 'scripts', s.script)
        try {
          const mod = await import(`${pathToFileURL(file).href}?v=${mtime(file)}`)
          if (typeof mod.default !== 'function') throw new Error('it must `export default` a function')
          scripts.set(s.id, mod.default)
        } catch (e: any) {
          throw new BayouError(`script step ${s.id} (${s.script}) cannot be loaded: ${e.message}`)
        }
      }

    const tables = this.tablesOf(p)
    const visited: string[] = []
    let fromScript = false
    let current: Step | undefined
    tables.db.exec('BEGIN IMMEDIATE')
    try {
      for (let hops = 0; ; hops++) {
        current = flow.steps.find((s) => s.id === to)
        if (!current) throw new BayouError(`step ${to} does not exist in ${p.name}.${flow.name}`)
        visited.push(current.id)
        if (current.kind !== 'script') break
        if (hops >= MAX_SCRIPT_CHAIN) throw new BayouError(`more than ${MAX_SCRIPT_CHAIN} script steps in a row; the flow loops at ${current.id}`)

        let out: unknown
        try {
          out = scripts.get(current.id)!(this.scriptContext(run, p, current, tables))
        } catch (e: any) {
          throw new BayouError(`script step ${current.id} failed: ${e.message}`)
        }
        if (out && typeof (out as any).then === 'function') throw new BayouError(`script step ${current.id} must not be async`)
        run.data = out
        fromScript = true
        const scope = out && typeof out === 'object' && !Array.isArray(out) ? (out as Record<string, unknown>) : {}
        const hit = current.next.find((t) => !t.when || evaluate(current!.id, t.when, scope))
        if (!hit) {
          current = undefined
          break
        }
        to = hit.to
      }
      tables.db.exec('COMMIT')
    } catch (e) {
      tables.db.exec('ROLLBACK')
      throw e
    }

    const at = this.date().toISOString()
    const log = this.sys.prepare('INSERT INTO run_steps (run, step, at) VALUES (?, ?, ?)')
    for (const stepId of visited) log.run(run.id, stepId, at)

    if (!current) {
      run.status = 'done'
      run.step = visited[visited.length - 1]
      this.saveRun(run)
      return run.data === undefined ? 'done' : `done\ndata: ${JSON.stringify(run.data)}`
    }
    run.step = current.id
    run.status = current.next.length ? 'open' : 'done'
    this.saveRun(run)
    return this.render(run, p, current, tables, fromScript)
  }

  private scriptContext(run: Run, p: LoadedProject, step: Step, tables: Tables): object {
    const db: Record<string, object> = {}
    const text: Record<string, { text: string; values: Record<string, unknown> }> = {}
    for (const name of step.access) {
      const thing = p.things.find((t) => t.name === name)
      if (thing?.kind === 'table')
        db[name] = {
          find: (where?: Row, opts?: { limit?: number; order?: string }) => tables.find(name, where, opts),
          get: (key: unknown) => tables.get(name, key),
          insert: (row: Row) => tables.insert(name, row),
          update: (key: unknown, patch: Row) => tables.update(name, key, patch),
        }
      else if (thing?.kind === 'text') text[name] = { text: thing.text, values: frontMatter(thing.text) }
    }
    // Rows this run wrote, by table, so a script can pick up what the agent just saved.
    const written: Record<string, Row[]> = {}
    for (const w of run.written) {
      const row = tables.get(w.thing, w.key)
      if (row) (written[w.thing] ??= []).push(row)
    }
    const t = this.local(p.timezone)
    return { data: run.data, written, db, text, today: t.day, now: `${t.day}T${t.time}`, tz: p.timezone, run: run.id }
  }

  /** What the agent sees of a prompt step: the prompt, its injects, its accesses, carried data, and how to go on. */
  private render(run: Run, p: LoadedProject, step: Step, tables: Tables, withData: boolean): string {
    const out = [step.prompt?.trim() ?? '']
    for (const name of step.inject) {
      const thing = p.things.find((t) => t.name === name)
      if (thing?.kind === 'text') out.push(`\n## ${name}\n${thing.text.trim()}`)
    }
    const tail: string[] = []
    if (withData && run.data !== undefined) tail.push(`data: ${JSON.stringify(run.data)}`)
    if (step.access.length) {
      const described = step.access.map((name) => {
        const thing = p.things.find((t) => t.name === name)
        return thing?.kind === 'table' ? describeTable(tables, name) : `${name} (text)`
      })
      tail.push(`things: ${described.join(' · ')}`)
    }
    const labels = step.next.filter((t) => t.when).map((t) => `"${t.when}"`)
    if (!step.next.length) tail.push('last step')
    else if (labels.length) tail.push(`then: next(${run.id}, ${labels.join(' | ')})`)
    else tail.push(`then: next(${run.id})`)
    return `${out.join('\n')}\n\n${tail.join('\n')}`
  }
}

/** `meals(id, eaten_at*, kcal:number*; auto: day)`. `*` marks required columns. */
function describeTable(tables: Tables, name: string): string {
  const t = tables.table(name)
  const writable = t.writable.map((c) => `${c.name}${c.type === 'text' ? '' : ':' + c.type}${c.required ? '*' : ''}`)
  const auto = t.readable.filter((c) => c !== t.key && !t.writable.some((w) => w.name === c))
  return `${name}(${[t.key, ...writable].join(', ')}${auto.length ? '; auto: ' + auto.join(', ') : ''})`
}

function cell(v: unknown): string {
  if (v == null) return ''
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v)
  return s.replace(/[\t\n\r]+/g, ' ')
}

function parseRow(text: string): Row {
  try {
    const v = JSON.parse(text)
    if (v && typeof v === 'object' && !Array.isArray(v)) return v
  } catch {
    /* fall through */
  }
  throw new BayouError('a table row must be an object of column: value')
}

/** Evaluate a transition condition against a script's output. Names the script did not output are undefined. */
function evaluate(stepId: string, expr: string, output: Record<string, unknown>): boolean {
  const scope = new Proxy(output, { has: (t, k) => typeof k === 'string' && (k in t || !(k in globalThis)) })
  try {
    return Boolean(new Function('scope', `with (scope) { return (${expr}) }`)(scope))
  } catch (e: any) {
    throw new BayouError(`${stepId}: condition "${expr}" failed: ${e.message}`)
  }
}

function asBayou(e: unknown): Error {
  return e instanceof TableError ? new BayouError(e.message) : (e as Error)
}
