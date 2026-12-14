// Database tables of one project, in one SQLite file.
// A table's "computed" SELECT becomes a view that is joined with the stored
// columns by key, so computed values are current on every read.
import { DatabaseSync } from 'node:sqlite'
import type { Column, TableThing } from './project.ts'

export class TableError extends Error {}

export type Row = Record<string, unknown>

export interface TableInfo {
  def: TableThing
  key: string
  /** Columns an agent or script may set. */
  writable: Column[]
  /** Every readable column, key first. */
  readable: string[]
}

const q = (name: string) => `"${name.replace(/"/g, '""')}"`
const SQL_TYPE = { text: 'TEXT', number: 'REAL', integer: 'INTEGER', boolean: 'INTEGER', json: 'TEXT' } as const
const OPS = ['=', '!=', '<', '<=', '>', '>=', 'like']

export class Tables {
  readonly db: DatabaseSync
  private info = new Map<string, TableInfo>()
  private synced = ''
  /** Supplies `val(thing, key)` and `today()` to SQL. Set by the engine before use. */
  env: { value: (thing: string, key: string) => unknown; today: () => string } = { value: () => null, today: () => '' }

  constructor(file: string) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000')
    this.db.exec('CREATE TABLE IF NOT EXISTS bayou_schema (name TEXT PRIMARY KEY, def TEXT NOT NULL)')
    this.db.function('val', (thing: unknown, key: unknown) => {
      const v = this.env.value(String(thing), String(key))
      return typeof v === 'number' || typeof v === 'string' ? v : v == null ? null : JSON.stringify(v)
    })
    this.db.function('today', () => this.env.today())
  }

  close(): void {
    this.db.close()
  }

  /** Bring the database in line with the table definitions. Never drops stored data. */
  sync(defs: TableThing[]): void {
    const signature = JSON.stringify(defs)
    if (signature === this.synced) return
    const known = new Map<string, TableThing>()
    for (const r of this.db.prepare('SELECT name, def FROM bayou_schema').all() as { name: string; def: string }[])
      known.set(r.name, JSON.parse(r.def))

    this.db.exec('BEGIN')
    try {
      for (const old of known.values()) if (old.computed) this.db.exec(`DROP VIEW IF EXISTS ${q(old.name)}`)
      for (const def of defs) {
        const store = storeName(def)
        const key = def.key ?? 'id'
        const old = known.get(def.name)
        if (old && storeName(old) !== store) {
          // "computed" was added or removed: the stored rows move with it.
          this.db.exec(`ALTER TABLE ${q(storeName(old))} RENAME TO ${q(store)}`)
        }
        this.db.exec(
          `CREATE TABLE IF NOT EXISTS ${q(store)} (${q(key)} ${def.key ? 'TEXT' : 'INTEGER'} PRIMARY KEY${def.key ? '' : ' AUTOINCREMENT'})`,
        )
        const have = new Set((this.db.prepare(`PRAGMA table_xinfo(${q(store)})`).all() as { name: string }[]).map((c) => c.name))
        for (const col of def.columns) {
          const before = old?.columns.find((c) => c.name === col.name)
          if (have.has(col.name) && (before?.as ?? '') !== (col.as ?? '') && (before?.as || col.as)) {
            if (!before?.as) throw new TableError(`${def.name}.${col.name}: a stored column cannot become a calculated one; use a new column name`)
            this.db.exec(`ALTER TABLE ${q(store)} DROP COLUMN ${q(col.name)}`)
            have.delete(col.name)
          }
          if (have.has(col.name)) continue
          const gen = col.as ? ` GENERATED ALWAYS AS (${col.as}) VIRTUAL` : ''
          this.db.exec(`ALTER TABLE ${q(store)} ADD COLUMN ${q(col.name)} ${SQL_TYPE[col.type]}${gen}`)
        }
      }
      for (const def of defs) if (def.computed) this.createView(def)
      this.db.exec('DELETE FROM bayou_schema')
      const put = this.db.prepare('INSERT INTO bayou_schema (name, def) VALUES (?, ?)')
      for (const def of defs) put.run(def.name, JSON.stringify(def))
      this.db.exec('COMMIT')
    } catch (e: any) {
      this.db.exec('ROLLBACK')
      throw e instanceof TableError ? e : new TableError(`table setup failed: ${e.message}`)
    }

    this.info.clear()
    for (const def of defs) {
      const key = def.key ?? 'id'
      const readable = (this.db.prepare(`PRAGMA table_xinfo(${q(def.name)})`).all() as { name: string }[]).map((c) => c.name)
      this.info.set(def.name, { def, key, writable: def.columns.filter((c) => !c.as), readable })
    }
    this.synced = signature
  }

  private createView(def: TableThing): void {
    const key = def.key!
    let computedCols: string[]
    try {
      computedCols = this.db
        .prepare(`SELECT * FROM (${def.computed}) LIMIT 0`)
        .columns()
        .map((c) => c.name)
    } catch (e: any) {
      throw new TableError(`${def.name}: computed SQL is not valid: ${e.message}`)
    }
    if (!computedCols.includes(key)) throw new TableError(`${def.name}: computed SQL must return the key column "${key}"`)
    const clash = def.columns.find((c) => computedCols.includes(c.name))
    if (clash) throw new TableError(`${def.name}: "${clash.name}" is both a stored column and a computed one`)
    const cols = [
      `coalesce(c.${q(key)}, s.${q(key)}) AS ${q(key)}`,
      ...computedCols.filter((c) => c !== key).map((c) => `c.${q(c)}`),
      ...def.columns.map((c) => `s.${q(c.name)}`),
    ]
    this.db.exec(
      `CREATE VIEW ${q(def.name)} AS WITH c AS (${def.computed}) SELECT ${cols.join(', ')} FROM c FULL OUTER JOIN ${q(storeName(def))} s ON s.${q(key)} = c.${q(key)}`,
    )
  }

  table(name: string): TableInfo {
    const t = this.info.get(name)
    if (!t) throw new TableError(`no table "${name}"`)
    return t
  }

  find(name: string, where: Row = {}, opts: { limit?: number; order?: string } = {}): Row[] {
    const t = this.table(name)
    const clauses: string[] = []
    const args: any[] = []
    for (const [k, v] of Object.entries(where)) {
      const m = /^(\w+)\s*(.*)$/.exec(k.trim())
      const col = m?.[1] ?? ''
      const op = (m?.[2] || '=').toLowerCase()
      if (!t.readable.includes(col)) throw new TableError(`${name} has no column "${col}". Columns: ${t.readable.join(', ')}`)
      if (!OPS.includes(op)) throw new TableError(`unknown operator "${op}". Use one of: ${OPS.join(' ')}`)
      if (v === null) clauses.push(`${q(col)} IS ${op === '!=' ? 'NOT ' : ''}NULL`)
      else {
        clauses.push(`${q(col)} ${op} ?`)
        args.push(typeof v === 'boolean' ? Number(v) : v)
      }
    }
    let order = `${q(t.key)} DESC`
    if (opts.order) {
      const m = /^(\w+)(?:\s+(asc|desc))?$/i.exec(opts.order.trim())
      if (!m || !t.readable.includes(m[1])) throw new TableError(`cannot order ${name} by "${opts.order}"`)
      order = `${q(m[1])} ${m[2]?.toUpperCase() ?? 'ASC'}`
    }
    const sql = `SELECT * FROM ${q(name)}${clauses.length ? ' WHERE ' + clauses.join(' AND ') : ''} ORDER BY ${order} LIMIT ${Math.max(1, Math.min(opts.limit ?? 1000, 1000))}`
    return (this.db.prepare(sql).all(...args) as Row[]).map((r) => this.decode(t, r))
  }

  get(name: string, key: unknown): Row | undefined {
    const t = this.table(name)
    const row = this.db.prepare(`SELECT * FROM ${q(name)} WHERE ${q(t.key)} = ?`).get(key as any) as Row | undefined
    return row && this.decode(t, row)
  }

  insert(name: string, row: Row): unknown {
    const t = this.table(name)
    const values = this.encode(t, row, true)
    if (t.def.key) {
      const key = row[t.key]
      if (key == null || key === '') throw new TableError(`${name}: "${t.key}" is required`)
      this.upsert(t, key, values)
      return key
    }
    const cols = Object.keys(values)
    const sql = cols.length
      ? `INSERT INTO ${q(name)} (${cols.map(q).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
      : `INSERT INTO ${q(name)} DEFAULT VALUES`
    return Number(this.db.prepare(sql).run(...(Object.values(values) as any[])).lastInsertRowid)
  }

  /** Change some columns of one row. For keyed tables the row is created if it is not stored yet. */
  update(name: string, key: unknown, patch: Row): void {
    const t = this.table(name)
    const values = this.encode(t, patch, false)
    if (t.def.key) return this.upsert(t, key, values)
    const cols = Object.keys(values)
    if (!cols.length) return
    const res = this.db
      .prepare(`UPDATE ${q(name)} SET ${cols.map((c) => `${q(c)} = ?`).join(', ')} WHERE ${q(t.key)} = ?`)
      .run(...(Object.values(values) as any[]), key as any)
    if (!res.changes) throw new TableError(`${name} has no row ${key}`)
  }

  private upsert(t: TableInfo, key: unknown, values: Row): void {
    const cols = Object.keys(values)
    const store = q(storeName(t.def))
    const set = cols.length ? `DO UPDATE SET ${cols.map((c) => `${q(c)} = excluded.${q(c)}`).join(', ')}` : 'DO NOTHING'
    this.db
      .prepare(
        `INSERT INTO ${store} (${[t.key, ...cols].map(q).join(', ')}) VALUES (${['?', ...cols.map(() => '?')].join(', ')}) ON CONFLICT(${q(t.key)}) ${set}`,
      )
      .run(String(key), ...(Object.values(values) as any[]))
  }

  private encode(t: TableInfo, row: Row, inserting: boolean): Row {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new TableError(`${t.def.name}: a row must be an object of column: value`)
    const out: Row = {}
    for (const [k, v] of Object.entries(row)) {
      if (k === t.key) {
        if (t.def.key) continue
        throw new TableError(`${t.def.name}: "id" is assigned automatically`)
      }
      const col = t.writable.find((c) => c.name === k)
      if (!col) {
        const why = t.readable.includes(k) ? 'is calculated automatically' : 'does not exist'
        throw new TableError(`${t.def.name}: column "${k}" ${why}. Writable: ${t.writable.map((c) => c.name).join(', ')}`)
      }
      out[k] = encodeValue(t.def.name, col, v)
    }
    for (const col of t.writable)
      if (col.required && (inserting ? out[col.name] == null : col.name in out && out[col.name] == null))
        throw new TableError(`${t.def.name}: "${col.name}" is required`)
    return out
  }

  private decode(t: TableInfo, row: Row): Row {
    const out: Row = { ...row }
    for (const c of t.def.columns) {
      if (out[c.name] == null) continue
      if (c.type === 'json')
        try {
          out[c.name] = JSON.parse(String(out[c.name]))
        } catch {
          /* leave as text */
        }
      else if (c.type === 'boolean') out[c.name] = Boolean(out[c.name])
    }
    return out
  }
}

function storeName(def: TableThing): string {
  return def.computed ? `${def.name}__stored` : def.name
}

function encodeValue(table: string, col: Column, v: unknown): unknown {
  if (v == null) return null
  switch (col.type) {
    case 'number':
    case 'integer': {
      const n = typeof v === 'number' ? v : Number(String(v).trim())
      if (!Number.isFinite(n) || String(v).trim() === '') throw new TableError(`${table}.${col.name} must be a number, got "${v}"`)
      return col.type === 'integer' ? Math.round(n) : n
    }
    case 'boolean':
      return v === true || v === 1 || v === 'true' || v === '1' ? 1 : 0
    case 'json':
      return typeof v === 'string' ? v : JSON.stringify(v)
    default:
      return typeof v === 'object' ? JSON.stringify(v) : String(v)
  }
}
