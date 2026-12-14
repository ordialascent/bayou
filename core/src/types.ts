// The shape of a project. Pure types, shared by the server and the canvas.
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
