// The canvas: one project's flows and things as a graph, with an inspector beside it.
// The project document is the single source of truth; nodes and edges are derived from it.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Background, BackgroundVariant, ConnectionMode, Controls, ReactFlow, useEdgesState, useNodesState, type Connection, type Edge, type Node } from '@xyflow/react'
import { build, positions, type EntryData, type StepData, type ThingData } from './graph.ts'
import { Inspector, type Selection } from './Inspector.tsx'
import { ApiError, api, entryNode, nextStepId, removeStep, removeThing, stepOf, thingNode, type ProjectView } from './model.ts'
import { EntryNode, LinkEdge, StepNode, ThingNode } from './nodes.tsx'

const nodeTypes = { step: StepNode, thing: ThingNode, entry: EntryNode }
const edgeTypes = { link: LinkEdge }
const SCRIPT_TEMPLATE = `// Runs on the server when the flow reaches this step. No model is involved.
// db holds the tables this step has access to: db.name.find(where), .get(key), .insert(row), .update(key, patch)
export default ({ data, written, db, text, today, now, tz }) => {
  return {}
}
`

/** What stays lit when something is selected: the item and its direct neighbours, or for an entry point its whole flow. */
function highlight(doc: ProjectView, edges: Edge[], selection: NonNullable<Selection>, selectedId: string) {
  const nodes = new Set<string>()
  const lit = new Set<string>()
  if (selection.kind === 'entry') {
    const flow = doc.flows.find((f) => f.name === selection.flow)
    for (const e of Object.keys(flow?.entries ?? {})) nodes.add(entryNode(selection.flow, e))
    for (const s of flow?.steps ?? []) nodes.add(s.id)
    // the flow's transitions and entry arrows, plus the things its steps inject or access
    for (const e of edges)
      if (nodes.has(e.source) && nodes.has(e.target)) lit.add(e.id)
      else if (e.data?.kind === 'inject' || e.data?.kind === 'access') {
        if (nodes.has(e.source) || nodes.has(e.target)) lit.add(e.id)
      }
    for (const e of edges) if (lit.has(e.id)) nodes.add(e.source).add(e.target)
  } else if (selection.kind === 'transition') {
    const edge = edges.find((e) => e.id === selectedId)
    if (edge) nodes.add(edge.source).add(edge.target), lit.add(edge.id)
  } else {
    nodes.add(selectedId)
    for (const e of edges)
      if (e.source === selectedId || e.target === selectedId) {
        lit.add(e.id)
        nodes.add(e.source).add(e.target)
      }
  }
  return { nodes, edges: lit }
}

function selectionOf(node?: Node, edge?: Edge): Selection {
  if (node?.type === 'step') return { kind: 'step', id: node.id }
  if (node?.type === 'thing') return { kind: 'thing', name: (node.data as ThingData).thing.name }
  if (node?.type === 'entry') return { kind: 'entry', flow: (node.data as EntryData).flow, entry: (node.data as EntryData).entry }
  if (edge?.id.startsWith('t:')) {
    const [, step, index] = edge.id.split(':')
    return { kind: 'transition', step, index: Number(index) }
  }
}

export function App() {
  const [projects, setProjects] = useState<string[]>()
  const [doc, setDoc] = useState<ProjectView>()
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<{ text: string; bad?: boolean }>()
  const [selection, setSelection] = useState<Selection>()
  const [activeFlow, setActiveFlow] = useState('')
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([])
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([])
  const state = useRef({ doc, dirty })
  state.current = { doc, dirty }

  const say = useCallback((text: string, bad = false) => {
    setNotice({ text, bad })
    if (!bad) setTimeout(() => setNotice((n) => (n?.text === text ? undefined : n)), 3000)
  }, [])

  const open = useCallback(
    async (name: string) => {
      try {
        setDoc(await api<ProjectView>(`projects/${encodeURIComponent(name)}`))
        setDirty(false)
        setSelection(undefined)
        localStorage.setItem('bayou-project', name)
      } catch (e: any) {
        say(e.message, true)
      }
    },
    [say],
  )

  useEffect(() => {
    api<string[]>('projects').then(
      (list) => {
        setProjects(list)
        const last = localStorage.getItem('bayou-project')
        if (list.length) void open(last && list.includes(last) ? last : list[0])
      },
      (e) => say(e.message, true),
    )
  }, [open, say])

  // Pick up edits made to the text files (by an agent, say) while the canvas has no unsaved changes.
  useEffect(() => {
    const refresh = async () => {
      const { doc, dirty } = state.current
      if (!doc || dirty || document.hidden) return
      const fresh = await api<ProjectView>(`projects/${encodeURIComponent(doc.name)}`).catch(() => undefined)
      if (fresh && fresh.version !== doc.version && !state.current.dirty) setDoc(fresh)
    }
    window.addEventListener('focus', refresh)
    const timer = setInterval(refresh, 5000)
    return () => (window.removeEventListener('focus', refresh), clearInterval(timer))
  }, [])

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => state.current.dirty && e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [])

  const update = useCallback((fn: (d: ProjectView) => void) => {
    setDoc((d) => {
      if (!d) return d
      const copy = structuredClone(d)
      fn(copy)
      return copy
    })
    setDirty(true)
  }, [])

  const save = useCallback(async () => {
    const { doc } = state.current
    if (!doc || saving) return
    setSaving(true)
    try {
      const { problems, version, nextId, ...plain } = doc
      // Persist the positions currently shown, including ones that were placed automatically.
      plain.layout = positions(doc)
      const saved = await api<ProjectView>(`projects/${encodeURIComponent(doc.name)}`, { method: 'PUT', body: { doc: plain, version } })
      setDoc(saved)
      setDirty(false)
      say(saved.problems.length ? `Saved, with ${saved.problems.length} problem${saved.problems.length > 1 ? 's' : ''} to fix.` : 'Saved.')
    } catch (e: any) {
      say(e instanceof ApiError && e.status === 409 ? `${e.message} Your unsaved changes would be lost.` : `Not saved: ${e.message}`, true)
    } finally {
      setSaving(false)
    }
  }, [saving, say])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 's') {
        e.preventDefault()
        void save()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [save])

  // Rebuild nodes and edges whenever the document changes, keeping measured sizes and selection.
  const selectedId = useMemo(() => {
    if (selection?.kind === 'step') return selection.id
    if (selection?.kind === 'thing') return thingNode(selection.name)
    if (selection?.kind === 'entry') return entryNode(selection.flow, selection.entry)
    if (selection?.kind === 'transition') return `t:${selection.step}:${selection.index}`
  }, [selection])
  useEffect(() => {
    if (!doc) return
    const next = build(doc)
    const lit = selection && highlight(doc, next.edges, selection, selectedId!)
    setNodes((prev) => {
      const old = new Map(prev.map((n) => [n.id, n]))
      return next.nodes.map((n) => ({
        ...n,
        measured: old.get(n.id)?.measured,
        selected: n.id === selectedId,
        className: lit && !lit.nodes.has(n.id) ? 'dim' : undefined,
      }))
    })
    setEdges(next.edges.map((e) => ({ ...e, data: { ...e.data, dim: !!lit && !lit.edges.has(e.id) }, selected: e.id === selectedId, className: [e.className, lit && !lit.edges.has(e.id) ? 'dim' : ''].filter(Boolean).join(' ') || undefined })))
  }, [doc, selection, selectedId, setNodes, setEdges])

  useEffect(() => {
    if (!doc) return
    const flow = selection?.kind === 'step' ? stepOf(doc, selection.id)?.flow.name : selection?.kind === 'entry' ? selection.flow : undefined
    if (flow) setActiveFlow(flow)
    else if (!doc.flows.some((f) => f.name === activeFlow)) setActiveFlow(doc.flows[0]?.name ?? '')
  }, [doc, selection, activeFlow])

  const onSelectionChange = useCallback(({ nodes, edges }: { nodes: Node[]; edges: Edge[] }) => {
    const next = nodes.length + edges.length === 1 ? selectionOf(nodes[0], edges[0]) : undefined
    setSelection((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
  }, [])

  const onConnect = useCallback(
    (c: Connection) => {
      const doc = state.current.doc
      if (!doc || c.source === c.target) return
      const from = nodes.find((n) => n.id === c.source)
      const to = nodes.find((n) => n.id === c.target)
      if (!from || !to) return
      if (from.type === 'step' && to.type === 'step') {
        const a = from.data as StepData
        if (a.flow !== (to.data as StepData).flow) return say('A transition stays inside one flow.', true)
        if (a.step.next.some((t) => t.to === to.id)) return
        update((d) => void stepOf(d, from.id)!.step.next.push({ to: to.id }))
      } else if (from.type === 'entry' && to.type === 'step') {
        const e = from.data as EntryData
        if (e.flow !== (to.data as StepData).flow) return say('An entry point stays inside its own flow.', true)
        update((d) => void (d.flows.find((f) => f.name === e.flow)!.entries[e.entry] = to.id))
      } else if (from.type === 'thing' && to.type === 'step') {
        const thing = (from.data as ThingData).thing
        const step = (to.data as StepData).step
        if (thing.kind !== 'text') return say('Only plaintext can be injected. To let the step use a table, drag from the step to the table.', true)
        if (step.kind === 'script') return say('A script step cannot inject. Drag from the step to the thing to give it access.', true)
        if (!step.inject.includes(thing.name)) update((d) => void stepOf(d, to.id)!.step.inject.push(thing.name))
      } else if (from.type === 'step' && to.type === 'thing') {
        const name = (to.data as ThingData).thing.name
        if (!(from.data as StepData).step.access.includes(name)) update((d) => void stepOf(d, from.id)!.step.access.push(name))
      }
    },
    [nodes, update, say],
  )

  const deleteNodes = useCallback(
    (gone: Node[]) =>
      update((d) => {
        for (const n of gone) {
          if (n.type === 'step') removeStep(d, n.id)
          else if (n.type === 'thing') removeThing(d, (n.data as ThingData).thing.name)
          else if (n.type === 'entry') {
            const e = n.data as EntryData
            delete d.flows.find((f) => f.name === e.flow)?.entries[e.entry]
          }
        }
      }),
    [update],
  )

  const deleteEdges = useCallback(
    (gone: Edge[]) =>
      update((d) => {
        // Transition indexes shift as they are removed, so take the highest first.
        for (const e of [...gone].sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }))) {
          const [kind, a, b] = e.id.split(':')
          if (kind === 't') stepOf(d, a)?.step.next.splice(Number(b), 1)
          if (kind === 'i') {
            const s = stepOf(d, b)?.step
            if (s) s.inject = s.inject.filter((n) => n !== a)
          }
          if (kind === 'a') {
            const s = stepOf(d, a)?.step
            if (s) s.access = s.access.filter((n) => n !== b)
          }
        }
      }),
    [update],
  )

  const place = (d: ProjectView, id: string, near?: string) => {
    const at = positions(d)
    const anchor = near ? at[near] : undefined
    d.layout[id] = anchor ? { x: anchor.x + 40, y: anchor.y + 150 } : at[id] ?? { x: 0, y: 0 }
  }

  const addStep = (kind: 'prompt' | 'script') => {
    if (!doc) return
    const id = nextStepId(doc)
    update((d) => {
      const flow = d.flows.find((f) => f.name === activeFlow)
      if (!flow) return
      const near = selection?.kind === 'step' && flow.steps.some((s) => s.id === selection.id) ? selection.id : flow.steps.at(-1)?.id
      flow.steps.push(
        kind === 'prompt'
          ? { id, kind, prompt: '', inject: [], access: [], next: [] }
          : { id, kind, script: `${id.toLowerCase()}.mjs`, code: SCRIPT_TEMPLATE, inject: [], access: [], next: [] },
      )
      if (!Object.keys(flow.entries).length) flow.entries.main = id
      place(d, id, near)
    })
    setSelection({ kind: 'step', id })
  }

  const unique = (base: string, taken: string[]) => {
    for (let i = 1; ; i++) if (!taken.includes(`${base}${i}`)) return `${base}${i}`
  }

  const addFlow = () => {
    if (!doc) return
    const name = unique('flow-', doc.flows.map((f) => f.name))
    const id = nextStepId(doc)
    update((d) => void d.flows.push({ name, entries: { main: id }, steps: [{ id, kind: 'prompt', prompt: '', inject: [], access: [], next: [] }] }))
    setActiveFlow(name)
    setSelection({ kind: 'entry', flow: name, entry: 'main' })
  }

  const addThing = (kind: 'text' | 'table') => {
    if (!doc) return
    const name = unique(kind === 'text' ? 'text-' : 'table_', doc.things.map((t) => t.name))
    update((d) => void d.things.push(kind === 'text' ? { kind, name, scope: 'local', text: '' } : { kind, name, scope: 'local', columns: [{ name: 'name', type: 'text' }] }))
    setSelection({ kind: 'thing', name })
  }

  const createProject = async () => {
    const name = window.prompt('Name of the new project (lowercase letters, digits, -):')?.trim()
    if (!name) return
    const prefix = window.prompt('Prefix for its step ids (capital letters), e.g. CAL:', name.slice(0, 3).toUpperCase())?.trim()
    if (!prefix) return
    try {
      await api('projects', { method: 'POST', body: { name, prefix, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } })
      setProjects(await api<string[]>('projects'))
      await open(name)
    } catch (e: any) {
      say(e.message, true)
    }
  }

  const switchProject = (name: string) => {
    if (name === '+') return void createProject()
    if (dirty && !window.confirm('Leave this project without saving your changes?')) return
    void open(name)
  }

  return (
    <div className="app">
      <header>
        <strong className="brand">bayou</strong>
        <select aria-label="Project" value={doc?.name ?? ''} onChange={(e) => switchProject(e.target.value)}>
          {projects?.map((p) => (
            <option key={p}>{p}</option>
          ))}
          <option value="+">New project…</option>
        </select>
        {doc && (
          <>
            <span className="sep" />
            <label className="inline">
              Add to flow
              <select aria-label="Flow to add steps to" value={activeFlow} onChange={(e) => setActiveFlow(e.target.value)} disabled={!doc.flows.length}>
                {doc.flows.map((f) => (
                  <option key={f.name}>{f.name}</option>
                ))}
              </select>
            </label>
            <button onClick={() => addStep('prompt')} disabled={!activeFlow}>
              Prompt step
            </button>
            <button onClick={() => addStep('script')} disabled={!activeFlow}>
              Script step
            </button>
            <span className="sep" />
            <button onClick={addFlow}>New flow</button>
            <button onClick={() => addThing('text')}>New text</button>
            <button onClick={() => addThing('table')}>New table</button>
            <span className="grow" />
            {notice && (
              <span className={`notice${notice.bad ? ' bad' : ''}`} role="status">
                {notice.text}
                {notice.bad && (
                  <>
                    {notice.text.includes('Reload') && <button onClick={() => (setNotice(undefined), void open(doc.name))}>Reload</button>}
                    <button className="quiet" aria-label="Dismiss" onClick={() => setNotice(undefined)}>
                      ×
                    </button>
                  </>
                )}
              </span>
            )}
            {doc.problems.length > 0 && !notice && (
              <button className="quiet warn" onClick={() => setSelection(undefined)}>
                {doc.problems.length} problem{doc.problems.length > 1 ? 's' : ''}
              </button>
            )}
            <button className="primary" onClick={() => void save()} disabled={!dirty || saving}>
              {saving ? 'Saving…' : dirty ? 'Save' : 'Saved'}
            </button>
          </>
        )}
      </header>
      {doc ? (
        <main>
          <div className="canvas">
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              onNodesDelete={deleteNodes}
              onEdgesDelete={deleteEdges}
              onNodeDragStop={(_, __, dragged) => update((d) => dragged.forEach((n) => (d.layout[n.id] = { x: Math.round(n.position.x), y: Math.round(n.position.y) })))}
              onSelectionChange={onSelectionChange}
              connectionMode={ConnectionMode.Loose}
              fitView
              fitViewOptions={{ padding: 0.12 }}
              minZoom={0.2}
              proOptions={{ hideAttribution: false }}
            >
              <Background variant={BackgroundVariant.Dots} gap={20} size={1.6} color="#b9c6cf" />
              <Controls showInteractive={false} />
            </ReactFlow>
            {!doc.flows.length && !doc.things.length && <div className="empty">This project is empty. Start with “New flow”.</div>}
          </div>
          <aside>
            <Inspector
              doc={doc}
              selection={selection}
              update={update}
              dirty={dirty}
              onDeleteStep={(id) => (update((d) => removeStep(d, id)), setSelection(undefined))}
              onDeleteThing={(name) => (update((d) => removeThing(d, name)), setSelection(undefined))}
              onDeleteFlow={(name) => {
                if (!window.confirm(`Delete flow "${name}" and all its steps?`)) return
                update((d) => {
                  const flow = d.flows.find((f) => f.name === name)!
                  for (const s of flow.steps) delete d.layout[s.id]
                  for (const e of Object.keys(flow.entries)) delete d.layout[entryNode(name, e)]
                  d.flows = d.flows.filter((f) => f.name !== name)
                })
                setSelection(undefined)
              }}
            />
          </aside>
        </main>
      ) : (
        <div className="empty">{projects && !projects.length ? <button onClick={() => void createProject()}>Create your first project</button> : notice?.text ?? 'Loading…'}</div>
      )}
    </div>
  )
}
