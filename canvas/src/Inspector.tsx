// The side panel: edits whatever is selected on the canvas, or shows the project when nothing is.
import { useEffect, useState, type ReactNode } from 'react'
import { api, renameFlow, renameThing, type Column, type Flow, type ProjectView, type RunView, type Step, type TableThing, type TextThing } from './model.ts'

export type Selection =
  | { kind: 'step'; id: string }
  | { kind: 'thing'; name: string }
  | { kind: 'entry'; flow: string; entry: string }
  | { kind: 'transition'; step: string; index: number }
  | undefined

type Update = (fn: (doc: ProjectView) => void) => void

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  )
}

/** A name that is only applied once it is valid and not taken. */
function NameInput({ value, taken, pattern, onCommit }: { value: string; taken: string[]; pattern: RegExp; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value)
  const [error, setError] = useState('')
  useEffect(() => (setDraft(value), setError('')), [value])
  const commit = () => {
    const v = draft.trim()
    if (v === value) return setError('')
    if (!pattern.test(v)) return setError('Use lowercase letters, digits and ' + (pattern.source.includes('_') ? '_' : '-') + ', starting with a letter.')
    if (taken.includes(v)) return setError(`"${v}" is already used.`)
    setError('')
    onCommit(v)
  }
  return (
    <>
      <input className="mono" value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
      {error && <span className="error">{error}</span>}
    </>
  )
}

function Chips({ items, empty, onRemove }: { items: string[]; empty: string; onRemove: (name: string) => void }) {
  if (!items.length) return <span className="hint">{empty}</span>
  return (
    <div className="chips">
      {items.map((name) => (
        <span className="chip" key={name}>
          {name}
          <button aria-label={`Remove ${name}`} onClick={() => onRemove(name)}>
            ×
          </button>
        </span>
      ))}
    </div>
  )
}

function StepPanel({ doc, flow, step, update, onDelete }: { doc: ProjectView; flow: Flow; step: Step; update: Update; onDelete: () => void }) {
  const edit = (fn: (s: Step) => void) =>
    update((d) => {
      for (const f of d.flows) for (const s of f.steps) if (s.id === step.id) fn(s)
    })
  const isEntry = Object.values(flow.entries).includes(step.id)
  return (
    <>
      <h2>
        <span className="mono">{step.id}</span> <small>{step.kind} step in {doc.name}.{flow.name}</small>
      </h2>
      <Field label="Title">
        <input value={step.title ?? ''} onChange={(e) => edit((s) => (s.title = e.target.value || undefined))} />
      </Field>
      {step.kind === 'prompt' ? (
        <Field label="Prompt" hint="This text, the injected things and the names of the accessible things are all the agent receives for this step.">
          <textarea rows={11} value={step.prompt ?? ''} onChange={(e) => edit((s) => (s.prompt = e.target.value))} />
        </Field>
      ) : (
        <Field
          label={`Script (scripts/${step.script})`}
          hint="Runs on the server with no model. Receives { data, written, db, text, today, now, tz } and returns the data passed to the next step."
        >
          <textarea className="mono code" rows={16} spellCheck={false} value={step.code ?? ''} onChange={(e) => edit((s) => (s.code = e.target.value))} />
        </Field>
      )}
      {step.kind === 'prompt' && (
        <div className="field">
          <span className="field-label">Injected into the prompt</span>
          <Chips items={step.inject} empty="Nothing. Drag from a text thing to this step." onRemove={(n) => edit((s) => (s.inject = s.inject.filter((x) => x !== n)))} />
        </div>
      )}
      <div className="field">
        <span className="field-label">Can read and write</span>
        <Chips items={step.access} empty="Nothing. Drag from this step's right handle to a thing." onRemove={(n) => edit((s) => (s.access = s.access.filter((x) => x !== n)))} />
      </div>
      <div className="field">
        <span className="field-label">Goes on to</span>
        {!step.next.length && <span className="hint">Nowhere: the flow ends here. Drag from the bottom handle to another step.</span>}
        {step.next.map((t, i) => (
          <div className="row" key={i}>
            <span className="mono to">{t.to}</span>
            <input
              placeholder={step.kind === 'script' ? 'always (or a condition, e.g. closed)' : 'always (or a choice label)'}
              value={t.when ?? ''}
              onChange={(e) => edit((s) => (s.next[i].when = e.target.value || undefined))}
            />
            <button className="quiet" aria-label="Remove transition" onClick={() => edit((s) => s.next.splice(i, 1))}>
              ×
            </button>
          </div>
        ))}
        {step.next.length > 1 && <span className="hint">Checked from top to bottom; the first that applies is taken.</span>}
      </div>
      <div className="actions">
        {!isEntry && (
          <button onClick={() => update((d) => void (d.flows.find((f) => f.name === flow.name)!.entries[Object.keys(flow.entries).length ? `entry-${Object.keys(flow.entries).length + 1}` : 'main'] = step.id))}>
            Add entry point here
          </button>
        )}
        <button className="danger" onClick={onDelete}>
          Delete step
        </button>
      </div>
    </>
  )
}

function TextPanel({ doc, thing, update, onDelete }: { doc: ProjectView; thing: TextThing; update: Update; onDelete: () => void }) {
  const edit = (fn: (t: TextThing) => void) => update((d) => d.things.forEach((t) => t.name === thing.name && t.kind === 'text' && fn(t)))
  return (
    <>
      <h2>
        {thing.name} <small>plaintext thing</small>
      </h2>
      <Field label="Name">
        <NameInput value={thing.name} pattern={/^[a-z][a-z0-9-]*$/} taken={doc.things.map((t) => t.name)} onCommit={(v) => update((d) => renameThing(d, thing.name, v))} />
      </Field>
      <Field label="Scope" hint={thing.scope === 'global' ? 'Shared by every project in this Bayou.' : 'Belongs to this project only.'}>
        <select value={thing.scope} onChange={(e) => edit((t) => (t.scope = e.target.value as 'local' | 'global'))}>
          <option value="local">local</option>
          <option value="global">global</option>
        </select>
      </Field>
      <Field label="Text" hint="Values between --- lines at the top can be read by tables with val('thing', 'key').">
        <textarea rows={18} value={thing.text} onChange={(e) => edit((t) => (t.text = e.target.value))} />
      </Field>
      <div className="actions">
        <button className="danger" onClick={onDelete}>
          {thing.scope === 'global' ? 'Remove from canvas' : 'Delete thing'}
        </button>
      </div>
    </>
  )
}

const TYPES = ['text', 'number', 'integer', 'boolean', 'json']

function TablePanel({ doc, thing, update, onDelete, dirty }: { doc: ProjectView; thing: TableThing; update: Update; onDelete: () => void; dirty: boolean }) {
  const edit = (fn: (t: TableThing) => void) => update((d) => d.things.forEach((t) => t.name === thing.name && t.kind === 'table' && fn(t)))
  const col = (i: number, fn: (c: Column) => void) => edit((t) => fn(t.columns[i]))
  const [data, setData] = useState<{ columns: string[]; rows: Record<string, unknown>[] }>()
  const [dataError, setDataError] = useState('')
  useEffect(() => {
    setData(undefined)
    api<typeof data>(`projects/${doc.name}/tables/${thing.name}`).then((d) => (setData(d), setDataError('')), (e) => setDataError(e.message))
  }, [doc.name, thing.name, doc.version])
  return (
    <>
      <h2>
        {thing.name} <small>database table</small>
      </h2>
      <Field label="Name">
        <NameInput value={thing.name} pattern={/^[a-z][a-z0-9_]*$/} taken={doc.things.map((t) => t.name)} onCommit={(v) => update((d) => renameThing(d, thing.name, v))} />
      </Field>
      <Field label="Key column" hint="Leave empty for an automatic numeric id.">
        <input className="mono" value={thing.key ?? ''} onChange={(e) => edit((t) => (t.key = e.target.value.trim() || undefined))} />
      </Field>
      <div className="field">
        <span className="field-label">Columns</span>
        {thing.columns.map((c, i) => (
          <div className="column" key={i}>
            <div className="row">
              <input className="mono" aria-label="Column name" value={c.name} onChange={(e) => col(i, (x) => (x.name = e.target.value.trim()))} />
              <select aria-label="Type" value={c.type} onChange={(e) => col(i, (x) => (x.type = e.target.value as Column['type']))}>
                {TYPES.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
              <label className="check">
                <input type="checkbox" checked={!!c.required} onChange={(e) => col(i, (x) => (x.required = e.target.checked || undefined))} /> required
              </label>
              <button className="quiet" aria-label={`Remove column ${c.name}`} onClick={() => edit((t) => t.columns.splice(i, 1))}>
                ×
              </button>
            </div>
            <input className="mono" placeholder="optional: calculated from the row (SQL)" value={c.as ?? ''} onChange={(e) => col(i, (x) => (x.as = e.target.value || undefined))} />
          </div>
        ))}
        <button onClick={() => edit((t) => t.columns.push({ name: `column_${t.columns.length + 1}`, type: 'text' }))}>Add column</button>
      </div>
      <Field label="Computed rows (SQL)" hint="A SELECT that returns the key column. Its values are recalculated on every read, so they follow the tables they are built from.">
        <textarea className="mono code" rows={thing.computed ? 12 : 3} spellCheck={false} value={thing.computed ?? ''} onChange={(e) => edit((t) => (t.computed = e.target.value || undefined))} />
      </Field>
      <div className="field">
        <span className="field-label">Data {dirty && <small>(as last saved)</small>}</span>
        {dataError && <span className="hint">{dataError}</span>}
        {data && !data.rows.length && <span className="hint">No rows yet.</span>}
        {data && data.rows.length > 0 && (
          <div className="data">
            <table>
              <thead>
                <tr>
                  {data.columns.map((c) => (
                    <th key={c}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r, i) => (
                  <tr key={i}>
                    {data.columns.map((c) => (
                      <td key={c}>{r[c] == null ? '' : typeof r[c] === 'object' ? JSON.stringify(r[c]) : String(r[c])}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div className="actions">
        <button className="danger" onClick={onDelete}>
          Delete table
        </button>
      </div>
      <span className="hint">Deleting a table here removes its definition. Its stored rows stay in the database.</span>
    </>
  )
}

function EntryPanel({ doc, flow, entry, update, onDeleteFlow }: { doc: ProjectView; flow: Flow; entry: string; update: Update; onDeleteFlow: () => void }) {
  const ref = `${doc.name}.${flow.name}${entry === 'main' ? '' : '.' + entry}`
  return (
    <>
      <h2>
        <span className="mono">{ref}</span> <small>entry point</small>
      </h2>
      <p className="hint">
        An agent starts here with <span className="mono">enter("{ref}")</span>. Drag from this node to a step to change where it starts.
      </p>
      <Field label="Flow name">
        <NameInput value={flow.name} pattern={/^[a-z][a-z0-9-]*$/} taken={doc.flows.map((f) => f.name)} onCommit={(v) => update((d) => renameFlow(d, flow.name, v))} />
      </Field>
      <Field label="Flow title">
        <input value={flow.title ?? ''} onChange={(e) => update((d) => void (d.flows.find((f) => f.name === flow.name)!.title = e.target.value || undefined))} />
      </Field>
      <div className="actions">
        {Object.keys(flow.entries).length > 1 && (
          <button onClick={() => update((d) => void delete d.flows.find((f) => f.name === flow.name)!.entries[entry])}>Remove this entry point</button>
        )}
        <button className="danger" onClick={onDeleteFlow}>
          Delete flow
        </button>
      </div>
    </>
  )
}

function ProjectPanel({ doc, update, dirty }: { doc: ProjectView; update: Update; dirty: boolean }) {
  const [runs, setRuns] = useState<RunView[]>([])
  useEffect(() => {
    const load = () => api<RunView[]>(`projects/${doc.name}/runs`).then(setRuns, () => {})
    load()
    const timer = setInterval(load, 10000)
    return () => clearInterval(timer)
  }, [doc.name])
  const time = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  return (
    <>
      <h2>
        {doc.name} <small>project · step ids start with {doc.prefix}-</small>
      </h2>
      <Field label="Time zone" hint="Decides when a day starts and ends, e.g. Europe/Berlin.">
        <input value={doc.timezone} onChange={(e) => update((d) => (d.timezone = e.target.value.trim()))} />
      </Field>
      <div className="field">
        <span className="field-label">Checks {dirty && <small>(as last saved)</small>}</span>
        {doc.problems.length ? (
          <ul className="problems">
            {doc.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        ) : (
          <span className="hint">No problems. Agents can enter every flow.</span>
        )}
      </div>
      <div className="field">
        <span className="field-label">How to edit</span>
        <ul className="hint help">
          <li>Drag from a step's bottom handle to another step to add a transition.</li>
          <li>Drag from a thing to a step to inject it into the prompt.</li>
          <li>Drag from a step's right handle to a thing to give the step access.</li>
          <li>Select something and press Backspace to delete it.</li>
        </ul>
      </div>
      <div className="field">
        <span className="field-label">Recent runs</span>
        {!runs.length && <span className="hint">No agent has entered a flow yet.</span>}
        {runs.map((r) => (
          <div className="run" key={r.id}>
            <span className="mono">#{r.id}</span>
            <span>{r.flow}</span>
            <span className="mono">{r.path.join(' → ') || r.step}</span>
            <span className={`status ${r.stale ? 'stale' : r.status}`}>{r.stale ? 'abandoned' : r.status === 'done' ? 'finished' : 'open'}</span>
            <span className="when">{time(r.updated)}</span>
          </div>
        ))}
      </div>
    </>
  )
}

export function Inspector(props: {
  doc: ProjectView
  selection: Selection
  update: Update
  dirty: boolean
  onDeleteStep: (id: string) => void
  onDeleteThing: (name: string) => void
  onDeleteFlow: (name: string) => void
}) {
  const { doc, selection, update, dirty } = props
  if (selection?.kind === 'step' || selection?.kind === 'transition') {
    const id = selection.kind === 'step' ? selection.id : selection.step
    for (const flow of doc.flows) {
      const step = flow.steps.find((s) => s.id === id)
      if (step) return <StepPanel doc={doc} flow={flow} step={step} update={update} onDelete={() => props.onDeleteStep(id)} />
    }
  }
  if (selection?.kind === 'thing') {
    const thing = doc.things.find((t) => t.name === selection.name)
    if (thing?.kind === 'text') return <TextPanel doc={doc} thing={thing} update={update} onDelete={() => props.onDeleteThing(thing.name)} />
    if (thing?.kind === 'table') return <TablePanel doc={doc} thing={thing} update={update} dirty={dirty} onDelete={() => props.onDeleteThing(thing.name)} />
  }
  if (selection?.kind === 'entry') {
    const flow = doc.flows.find((f) => f.name === selection.flow)
    if (flow) return <EntryPanel doc={doc} flow={flow} entry={selection.entry} update={update} onDeleteFlow={() => props.onDeleteFlow(flow.name)} />
  }
  return <ProjectPanel doc={doc} update={update} dirty={dirty} />
}
