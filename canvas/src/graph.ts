// Turns a project document into canvas nodes and edges, and places nodes that have no saved position.
import { MarkerType, type Edge, type Node } from '@xyflow/react'
import { entryNode, thingNode, type Flow, type ProjectDoc, type Step, type Thing } from './model.ts'

export type StepData = { step: Step; flow: string }
export type ThingData = { thing: Thing }
export type EntryData = { project: string; flow: string; entry: string; title?: string }

const INK = '#12324a'
const arrow = (color = INK) => ({ type: MarkerType.ArrowClosed, color, width: 16, height: 16 })

/** Positions for every node: saved ones where they exist, a tidy default elsewhere. */
export function positions(doc: ProjectDoc): Record<string, { x: number; y: number }> {
  const out: Record<string, { x: number; y: number }> = {}
  const COL = 270
  const ROW = 150
  let x = 0
  let bottom = 0
  for (const flow of doc.flows) {
    const depth = depths(flow)
    const perRow = new Map<number, number>()
    let widest = 1
    for (const step of flow.steps) {
      const d = depth.get(step.id) ?? 0
      const i = perRow.get(d) ?? 0
      perRow.set(d, i + 1)
      widest = Math.max(widest, i + 1)
      out[step.id] = { x: x + i * COL, y: (d + 1) * ROW }
      bottom = Math.max(bottom, (d + 1) * ROW)
    }
    Object.keys(flow.entries).forEach((entry, i) => (out[entryNode(flow.name, entry)] = { x: x + 30 + i * COL, y: 0 }))
    x += widest * COL + 60
  }
  doc.things.forEach((thing, i) => (out[thingNode(thing.name)] = { x: i * 215, y: bottom + ROW + 70 }))
  for (const id of Object.keys(out)) if (doc.layout[id]) out[id] = doc.layout[id]
  return out
}

function depths(flow: Flow): Map<string, number> {
  const depth = new Map<string, number>()
  const queue = Object.values(flow.entries).map((id) => ({ id, d: 0 }))
  while (queue.length) {
    const { id, d } = queue.shift()!
    if (depth.has(id)) continue
    depth.set(id, d)
    for (const t of flow.steps.find((s) => s.id === id)?.next ?? []) queue.push({ id: t.to, d: d + 1 })
  }
  let loose = Math.max(-1, ...depth.values()) + 1
  for (const s of flow.steps) if (!depth.has(s.id)) depth.set(s.id, loose++)
  return depth
}

export function build(doc: ProjectDoc): { nodes: Node[]; edges: Edge[] } {
  const at = positions(doc)
  const nodes: Node[] = []
  const edges: Edge[] = []
  for (const flow of doc.flows) {
    for (const [entry, to] of Object.entries(flow.entries)) {
      const id = entryNode(flow.name, entry)
      nodes.push({ id, type: 'entry', position: at[id], data: { project: doc.name, flow: flow.name, entry, title: flow.title } satisfies EntryData })
      edges.push({ id: `e:${flow.name}:${entry}`, source: id, target: to, sourceHandle: 'out', targetHandle: 'in', markerEnd: arrow(), deletable: false, selectable: false })
    }
    for (const step of flow.steps) {
      nodes.push({ id: step.id, type: 'step', position: at[step.id], data: { step, flow: flow.name } satisfies StepData })
      step.next.forEach((t, i) =>
        edges.push({
          id: `t:${step.id}:${i}`,
          source: step.id,
          target: t.to,
          sourceHandle: 'out',
          targetHandle: 'in',
          label: t.when,
          markerEnd: arrow(),
          className: 'transition',
        }),
      )
      for (const name of step.inject)
        edges.push({ id: `i:${name}:${step.id}`, source: thingNode(name), target: step.id, type: 'link', markerEnd: arrow('#1f6f5c'), data: { kind: 'inject' } })
      for (const name of step.access)
        edges.push({ id: `a:${step.id}:${name}`, source: step.id, target: thingNode(name), type: 'link', markerEnd: arrow('#1f6f5c'), data: { kind: 'access' } })
    }
  }
  for (const thing of doc.things) {
    nodes.push({ id: thingNode(thing.name), type: 'thing', position: at[thingNode(thing.name)], data: { thing } satisfies ThingData })
    // A table whose computed SQL names another table is fed by it automatically.
    if (thing.kind === 'table' && thing.computed)
      for (const other of doc.things)
        if (other.kind === 'table' && other.name !== thing.name && new RegExp(`\\b${other.name}\\b`).test(thing.computed))
          edges.push({
            id: `g:${other.name}:${thing.name}`,
            source: thingNode(other.name),
            target: thingNode(thing.name),
            type: 'link',
            label: 'updates automatically',
            markerEnd: arrow('#1f6f5c'),
            deletable: false,
            selectable: false,
            data: { kind: 'auto' },
          })
  }
  return { nodes, edges }
}
