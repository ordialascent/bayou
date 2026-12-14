// The text form of a project: YAML flows, Markdown things, YAML tables and
// script files on disk. This module loads, validates and saves that form.
// The canvas and the engine both work on the ProjectDoc it produces.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { parse, stringify } from 'yaml'

export interface Transition {
  to: string
  /** From a script step: an expression over the script's output. From a prompt step: a label the agent picks. */
  when?: string
}

export interface Step {
  id: string
  kind: 'prompt' | 'script'
  title?: string
  prompt?: string
  /** File name inside the project's scripts/ folder. */
  script?: string
  /** Source of that file; carried so the canvas can edit it. */
  code?: string
  inject: string[]
  access: string[]
  next: Transition[]
}

export interface Flow {
  name: string
  title?: string
  /** Entry name -> step id. "main" is what `project.flow` enters. */
  entries: Record<string, string>
  steps: Step[]
}

export type ColumnType = 'text' | 'number' | 'integer' | 'boolean' | 'json'

export interface Column {
  name: string
  type: ColumnType
  required?: boolean
  /** SQL expression over the same row; makes the column read-only and always current. */
  as?: string
  note?: string
}

export interface TextThing {
  kind: 'text'
  name: string
  scope: 'local' | 'global'
  text: string
}

export interface TableThing {
  kind: 'table'
  name: string
  scope: 'local'
  /** Key column. Without one, rows get an automatic integer `id`. */
  key?: string
  columns: Column[]
  /** A SELECT whose rows are merged in by key and are always current. */
  computed?: string
}

export type Thing = TextThing | TableThing

export interface ProjectDoc {
  name: string
  prefix: string
  timezone: string
  flows: Flow[]
  things: Thing[]
  /** Canvas positions by node id. Kept apart from the flows so text edits stay small. */
  layout: Record<string, { x: number; y: number }>
}

export interface LoadedProject extends ProjectDoc {
  dir: string
  problems: string[]
  version: string
}

const NAME = /^[a-z][a-z0-9-]*$/
const IDENT = /^[a-z][a-z0-9_]*$/
const COLUMN_TYPES: ColumnType[] = ['text', 'number', 'integer', 'boolean', 'json']

const read = (file: string) => readFileSync(file, 'utf8')
const list = (dir: string, ext: string) =>
  existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(ext)).sort() : []
const asArray = <T>(v: T | T[] | undefined | null): T[] => (v == null ? [] : Array.isArray(v) ? v : [v])

/** Values in the `--- ... ---` block at the top of a plaintext thing. */
export function frontMatter(text: string): Record<string, unknown> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (!m) return {}
  try {
    const v = parse(m[1])
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch {
    return {}
  }
}

export function listProjects(workspace: string): string[] {
  if (!existsSync(workspace)) return []
  return readdirSync(workspace)
    .filter((d) => existsSync(join(workspace, d, 'project.yaml')))
    .sort()
}

function parseFlow(name: string, raw: any): Flow {
  const entries: Record<string, string> = {}
  if (typeof raw?.entry === 'string') entries.main = raw.entry
  for (const [k, v] of Object.entries(raw?.entries ?? {})) entries[k] = String(v)
  const steps: Step[] = Object.entries(raw?.steps ?? {}).map(([id, s]: [string, any]) => ({
    id,
    kind: s?.script != null || s?.kind === 'script' ? 'script' : 'prompt',
    title: s?.title,
    prompt: typeof s?.prompt === 'string' ? s.prompt.trimEnd() : undefined,
    script: s?.script,
    inject: asArray<string>(s?.inject).map(String),
    access: asArray<string>(s?.access).map(String),
    next: asArray<any>(s?.next).map((t) =>
      typeof t === 'string' ? { to: t } : { to: String(t?.to), ...(t?.when != null ? { when: String(t.when) } : {}) },
    ),
  }))
  return { name, title: raw?.title, entries, steps }
}

function flowToText(flow: Flow): string {
  const steps: Record<string, any> = {}
  for (const s of flow.steps) {
    const out: any = {}
    if (s.title) out.title = s.title
    if (s.kind === 'script') out.script = s.script
    else out.prompt = (s.prompt ?? '').trimEnd() + '\n'
    if (s.inject.length) out.inject = s.inject
    if (s.access.length) out.access = s.access
    if (s.next.length === 1 && !s.next[0].when) out.next = s.next[0].to
    else if (s.next.length) out.next = s.next.map((t) => (t.when ? { when: t.when, to: t.to } : { to: t.to }))
    steps[s.id] = out
  }
  const names = Object.keys(flow.entries)
  const doc: any = {}
  if (flow.title) doc.title = flow.title
  if (names.length === 1 && names[0] === 'main') doc.entry = flow.entries.main
  else if (names.length) doc.entries = flow.entries
  doc.steps = steps
  return stringify(doc, { lineWidth: 0, blockQuote: 'literal' })
}

function parseTable(name: string, raw: any): TableThing {
  const columns: Column[] = Object.entries(raw?.columns ?? {}).map(([col, def]: [string, any]) =>
    typeof def === 'string' || def == null
      ? { name: col, type: (def ?? 'text') as ColumnType }
      : {
          name: col,
          type: (def.type ?? 'text') as ColumnType,
          ...(def.required ? { required: true } : {}),
          ...(def.as ? { as: String(def.as) } : {}),
          ...(def.note ? { note: String(def.note) } : {}),
        },
  )
  return {
    kind: 'table',
    name,
    scope: 'local',
    ...(raw?.key ? { key: String(raw.key) } : {}),
    columns,
    ...(raw?.computed ? { computed: String(raw.computed).trim() } : {}),
  }
}

function tableToText(t: TableThing): string {
  const columns: Record<string, any> = {}
  for (const c of t.columns) {
    const { name, ...rest } = c
    columns[name] = Object.keys(rest).length === 1 ? rest.type : rest
  }
  const doc: any = {}
  if (t.key) doc.key = t.key
  doc.columns = columns
  if (t.computed) doc.computed = t.computed.trim() + '\n'
  return stringify(doc, { lineWidth: 0, blockQuote: 'literal' })
}

export function loadProject(workspace: string, name: string): LoadedProject {
  const dir = join(workspace, name)
  const file = join(dir, 'project.yaml')
  if (!existsSync(file)) throw new Error(`no project "${name}"`)
  const hash = createHash('sha1')
  const problems: string[] = []
  const load = <T>(path: string, fn: (text: string) => T, fallback: T): T => {
    try {
      const text = read(path)
      hash.update(path).update(text)
      return fn(text)
    } catch (e: any) {
      problems.push(`${path.slice(dir.length + 1)}: ${e.message}`)
      return fallback
    }
  }

  const meta: any = load(file, parse, {}) ?? {}
  const flows = list(join(dir, 'flows'), '.yaml').map((f) =>
    load(join(dir, 'flows', f), (t) => parseFlow(f.slice(0, -5), parse(t)), parseFlow(f.slice(0, -5), {})),
  )
  for (const flow of flows)
    for (const step of flow.steps)
      if (step.script) {
        const path = join(dir, 'scripts', step.script)
        if (existsSync(path)) step.code = load(path, (t) => t, '')
      }

  const things: Thing[] = []
  for (const f of list(join(dir, 'things'), '.md'))
    things.push({ kind: 'text', name: f.slice(0, -3), scope: 'local', text: load(join(dir, 'things', f), (t) => t, '') })
  for (const f of list(join(dir, 'tables'), '.yaml'))
    things.push(load(join(dir, 'tables', f), (t) => parseTable(f.slice(0, -5), parse(t)), parseTable(f.slice(0, -5), {})))
  const globalDir = join(workspace, 'global', 'things')
  for (const f of list(globalDir, '.md'))
    if (!things.some((t) => t.name === f.slice(0, -3)))
      things.push({ kind: 'text', name: f.slice(0, -3), scope: 'global', text: load(join(globalDir, f), (t) => t, '') })

  const layoutFile = join(dir, 'layout.json')
  let layout = {}
  if (existsSync(layoutFile))
    try {
      layout = JSON.parse(read(layoutFile))
    } catch {
      /* a broken layout only costs positions */
    }

  const doc: ProjectDoc = {
    name,
    prefix: String(meta.prefix ?? name.slice(0, 3).toUpperCase()),
    timezone: String(meta.timezone ?? 'UTC'),
    flows,
    things,
    layout,
  }
  problems.push(...validate(doc))
  return { ...doc, dir, problems, version: hash.digest('hex').slice(0, 12) }
}

export function validate(p: ProjectDoc): string[] {
  const out: string[] = []
  if (!NAME.test(p.name)) out.push(`project name "${p.name}" must be lowercase letters, digits or -`)
  if (!/^[A-Z][A-Z0-9]*$/.test(p.prefix)) out.push(`prefix "${p.prefix}" must be capital letters or digits`)
  try {
    new Intl.DateTimeFormat('en', { timeZone: p.timezone })
  } catch {
    out.push(`unknown timezone "${p.timezone}"`)
  }

  const things = new Map<string, Thing>()
  for (const t of p.things) {
    if (things.has(t.name)) out.push(`thing "${t.name}" is defined twice`)
    things.set(t.name, t)
    if (t.kind === 'text') {
      if (!NAME.test(t.name)) out.push(`thing name "${t.name}" must be lowercase letters, digits or -`)
      continue
    }
    if (!IDENT.test(t.name)) out.push(`table name "${t.name}" must be lowercase letters, digits or _`)
    const cols = new Set<string>()
    for (const c of t.columns) {
      if (!IDENT.test(c.name)) out.push(`${t.name}: column name "${c.name}" must be lowercase letters, digits or _`)
      if (!COLUMN_TYPES.includes(c.type)) out.push(`${t.name}.${c.name}: unknown type "${c.type}"`)
      if (cols.has(c.name)) out.push(`${t.name}: column "${c.name}" is defined twice`)
      if (c.name === (t.key ?? 'id')) out.push(`${t.name}: "${c.name}" is the key and must not be listed as a column`)
      cols.add(c.name)
    }
    if (t.computed && !t.key) out.push(`${t.name}: a table with "computed" needs a "key"`)
    if (t.key && !IDENT.test(t.key)) out.push(`${t.name}: key "${t.key}" must be lowercase letters, digits or _`)
  }

  const steps = new Map<string, Step>()
  const idForm = new RegExp(`^${p.prefix}-[1-9][0-9]*$`)
  for (const f of p.flows) {
    if (!NAME.test(f.name)) out.push(`flow name "${f.name}" must be lowercase letters, digits or -`)
    for (const s of f.steps) {
      if (steps.has(s.id)) out.push(`step ${s.id} is defined twice`)
      steps.set(s.id, s)
      if (!idForm.test(s.id)) out.push(`step id "${s.id}" must look like ${p.prefix}-12`)
    }
  }
  for (const f of p.flows) {
    if (!Object.keys(f.entries).length) out.push(`flow ${f.name} has no entry point`)
    for (const [entry, id] of Object.entries(f.entries))
      if (!f.steps.some((s) => s.id === id)) out.push(`flow ${f.name}: entry "${entry}" points to ${id}, which is not a step of this flow`)
    for (const s of f.steps) {
      if (s.kind === 'prompt' && !s.prompt?.trim()) out.push(`${s.id}: prompt is empty`)
      if (s.kind === 'script') {
        if (!s.script) out.push(`${s.id}: script file is missing`)
        else if (!/^[\w.-]+\.mjs$/.test(s.script)) out.push(`${s.id}: script "${s.script}" must be a .mjs file name`)
        else if (s.code == null) out.push(`${s.id}: scripts/${s.script} does not exist`)
        if (s.inject.length) out.push(`${s.id}: a script step cannot inject; give it access instead`)
      }
      for (const t of s.next)
        if (!f.steps.some((x) => x.id === t.to)) out.push(`${s.id}: transition to ${t.to}, which is not a step of flow ${f.name}`)
      if (s.kind === 'prompt') {
        const open = s.next.filter((t) => !t.when).length
        if (open > 1) out.push(`${s.id}: more than one transition without a condition`)
      }
      for (const name of s.inject) {
        const t = things.get(name)
        if (!t) out.push(`${s.id}: injects unknown thing "${name}"`)
        else if (t.kind !== 'text') out.push(`${s.id}: only plaintext things can be injected ("${name}" is a table)`)
      }
      for (const name of s.access) if (!things.has(name)) out.push(`${s.id}: access to unknown thing "${name}"`)
    }
  }
  return out
}

/** The next free step id, e.g. CAL-13. */
export function nextId(p: ProjectDoc): string {
  let max = 0
  for (const f of p.flows) for (const s of f.steps) max = Math.max(max, Number(s.id.split('-').pop()) || 0)
  return `${p.prefix}-${max + 1}`
}

function writeIfChanged(file: string, text: string, same?: (old: string) => boolean): void {
  if (existsSync(file)) {
    const old = read(file)
    if (old === text) return
    try {
      if (same?.(old)) return // keep hand-written formatting and comments when nothing changed
    } catch {
      /* unreadable old file: overwrite */
    }
  }
  writeFileSync(file, text)
}

const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const stripCode = (f: Flow): Flow => ({ ...f, steps: f.steps.map(({ code, ...s }) => s) })

/** Write a project back to its text form. Only files whose meaning changed are touched. */
export function saveProject(workspace: string, doc: ProjectDoc): void {
  const dir = join(workspace, doc.name)
  for (const sub of ['flows', 'things', 'tables', 'scripts']) mkdirSync(join(dir, sub), { recursive: true })
  const before = existsSync(join(dir, 'project.yaml')) ? loadProject(workspace, doc.name) : undefined

  writeIfChanged(
    join(dir, 'project.yaml'),
    stringify({ prefix: doc.prefix, timezone: doc.timezone }),
    (old) => eq({ prefix: parse(old)?.prefix, timezone: parse(old)?.timezone }, { prefix: doc.prefix, timezone: doc.timezone }),
  )

  const scripts = new Set<string>()
  for (const flow of doc.flows) {
    writeIfChanged(join(dir, 'flows', `${flow.name}.yaml`), flowToText(flow), (old) =>
      eq(parseFlow(flow.name, parse(old)), stripCode(flow)),
    )
    for (const s of flow.steps)
      if (s.kind === 'script' && s.script) {
        scripts.add(s.script)
        if (s.code != null) writeIfChanged(join(dir, 'scripts', s.script), s.code)
      }
  }
  for (const t of doc.things) {
    if (t.kind === 'table')
      writeIfChanged(join(dir, 'tables', `${t.name}.yaml`), tableToText(t), (old) => eq(parseTable(t.name, parse(old)), t))
    else if (t.scope === 'global') {
      mkdirSync(join(workspace, 'global', 'things'), { recursive: true })
      writeIfChanged(join(workspace, 'global', 'things', `${t.name}.md`), t.text)
    } else writeIfChanged(join(dir, 'things', `${t.name}.md`), t.text)
  }
  writeIfChanged(join(dir, 'layout.json'), JSON.stringify(doc.layout, null, 1) + '\n', (old) => eq(JSON.parse(old), doc.layout))

  // Remove what the new version no longer has. Global things and table data are never removed here.
  if (!before) return
  for (const f of before.flows)
    if (!doc.flows.some((x) => x.name === f.name)) rmSync(join(dir, 'flows', `${f.name}.yaml`), { force: true })
  for (const t of before.things) {
    if (t.scope === 'global' || doc.things.some((x) => x.name === t.name && x.kind === t.kind)) continue
    rmSync(join(dir, t.kind === 'table' ? 'tables' : 'things', `${t.name}.${t.kind === 'table' ? 'yaml' : 'md'}`), { force: true })
  }
  for (const f of before.flows)
    for (const s of f.steps) if (s.script && !scripts.has(s.script)) rmSync(join(dir, 'scripts', s.script), { force: true })
}

export function createProject(workspace: string, name: string, prefix: string, timezone = 'UTC'): void {
  if (existsSync(join(workspace, name))) throw new Error(`"${name}" already exists`)
  const doc: ProjectDoc = { name, prefix, timezone, flows: [], things: [], layout: {} }
  const problems = validate(doc)
  if (problems.length) throw new Error(problems.join('; '))
  saveProject(workspace, doc)
}

/** Replace the text of a plaintext thing (used when an agent writes one). */
export function writeText(workspace: string, project: string, thing: TextThing, text: string): void {
  const file =
    thing.scope === 'global'
      ? join(workspace, 'global', 'things', `${thing.name}.md`)
      : join(workspace, project, 'things', `${thing.name}.md`)
  writeFileSync(file, text)
}

export const mtime = (file: string) => statSync(file).mtimeMs
