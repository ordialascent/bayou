// Types shared with the server, the API client, and helpers that edit a project document.
import type { Column, Flow, ProjectDoc, Step, TableThing, TextThing, Thing, Transition } from '../../core/src/types.ts'
export type { Column, Flow, ProjectDoc, Step, TableThing, TextThing, Thing, Transition }

export interface ProjectView extends ProjectDoc {
  problems: string[]
  version: string
  nextId: string
}

export interface RunView {
  id: number
  flow: string
  step: string
  status: 'open' | 'done'
  stale: boolean
  created: string
  updated: string
  path: string[]
}

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  for (;;) {
    const token = localStorage.getItem('bayou-token')
    const res = await fetch(`api/${path}`, {
      method: init?.method ?? 'GET',
      headers: { ...(init?.body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: init?.body ? JSON.stringify(init.body) : undefined,
    })
    if (res.status === 401) {
      const given = window.prompt('This bayou needs its access token:')
      if (!given) throw new ApiError(401, 'An access token is needed.')
      localStorage.setItem('bayou-token', given.trim())
      continue
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new ApiError(res.status, data.error ?? res.statusText)
    return data as T
  }
}

export const stepOf = (doc: ProjectDoc, id: string) => {
  for (const flow of doc.flows) {
    const step = flow.steps.find((s) => s.id === id)
    if (step) return { flow, step }
  }
}

export const nextStepId = (doc: ProjectDoc) => {
  let max = 0
  for (const f of doc.flows) for (const s of f.steps) max = Math.max(max, Number(s.id.split('-').pop()) || 0)
  return `${doc.prefix}-${max + 1}`
}

/** Node ids on the canvas. Steps use their own id. */
export const thingNode = (name: string) => `thing:${name}`
export const entryNode = (flow: string, entry: string) => `entry:${flow}:${entry}`

export function removeStep(doc: ProjectDoc, id: string): void {
  for (const flow of doc.flows) {
    if (!flow.steps.some((s) => s.id === id)) continue
    flow.steps = flow.steps.filter((s) => s.id !== id)
    for (const s of flow.steps) s.next = s.next.filter((t) => t.to !== id)
    for (const [name, to] of Object.entries(flow.entries))
      if (to === id) {
        delete flow.entries[name]
        delete doc.layout[entryNode(flow.name, name)]
      }
  }
  delete doc.layout[id]
}

export function removeThing(doc: ProjectDoc, name: string): void {
  doc.things = doc.things.filter((t) => t.name !== name)
  for (const f of doc.flows)
    for (const s of f.steps) {
      s.inject = s.inject.filter((n) => n !== name)
      s.access = s.access.filter((n) => n !== name)
    }
  delete doc.layout[thingNode(name)]
}

export function renameThing(doc: ProjectDoc, from: string, to: string): void {
  const thing = doc.things.find((t) => t.name === from)
  if (!thing || from === to) return
  thing.name = to
  for (const f of doc.flows)
    for (const s of f.steps) {
      s.inject = s.inject.map((n) => (n === from ? to : n))
      s.access = s.access.map((n) => (n === from ? to : n))
    }
  if (doc.layout[thingNode(from)]) {
    doc.layout[thingNode(to)] = doc.layout[thingNode(from)]
    delete doc.layout[thingNode(from)]
  }
}

export function renameFlow(doc: ProjectDoc, from: string, to: string): void {
  const flow = doc.flows.find((f) => f.name === from)
  if (!flow || from === to) return
  flow.name = to
  for (const entry of Object.keys(flow.entries)) {
    const old = entryNode(from, entry)
    if (doc.layout[old]) {
      doc.layout[entryNode(to, entry)] = doc.layout[old]
      delete doc.layout[old]
    }
  }
}
