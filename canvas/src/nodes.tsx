// How steps, things and entry points look on the canvas, and the straight "link" edge
// used for inject, access and automatic updates.
import { BaseEdge, EdgeLabelRenderer, Handle, Position, getStraightPath, useInternalNode, type EdgeProps, type InternalNode, type NodeProps } from '@xyflow/react'
import type { EntryData, StepData, ThingData } from './graph.ts'

export function StepNode({ data, selected }: NodeProps) {
  const { step } = data as StepData
  return (
    <div className={`node step ${step.kind}${selected ? ' selected' : ''}`}>
      <Handle id="in" type="target" position={Position.Top} />
      <div className="node-meta">
        <span className="id">{step.id}</span>
        <span>{step.kind === 'script' ? 'script' : 'prompt'}</span>
      </div>
      <div className="node-title">{step.title || (step.kind === 'script' ? step.script : 'Untitled step')}</div>
      <div className="node-body">{step.kind === 'script' ? step.script : step.prompt}</div>
      <Handle id="out" type="source" position={Position.Bottom} />
      <Handle id="thing" type="source" position={Position.Right} className="thing-handle" title="Drag to a thing to give this step access" />
    </div>
  )
}

export function ThingNode({ data, selected }: NodeProps) {
  const { thing } = data as ThingData
  const table = thing.kind === 'table'
  return (
    <div className={`node thing ${thing.kind} ${thing.scope}${selected ? ' selected' : ''}`}>
      <Handle id="thing" type="source" position={Position.Top} className="thing-handle" title="Drag to a step to inject this thing" />
      <div className="node-meta">
        <span>{table ? 'table' : 'text'}</span>
        <span>{thing.scope === 'global' ? 'global' : ''}</span>
      </div>
      <div className="node-title">{thing.name}</div>
      {table && <div className="node-body">{[thing.key ?? 'id', ...thing.columns.map((c) => c.name)].join(', ')}</div>}
    </div>
  )
}

export function EntryNode({ data, selected }: NodeProps) {
  const d = data as EntryData
  return (
    <div className={`node entry${selected ? ' selected' : ''}`}>
      <div className="node-meta">
        <span>entry</span>
      </div>
      <div className="node-title mono">
        {d.project}.{d.flow}
        {d.entry === 'main' ? '' : `.${d.entry}`}
      </div>
      {d.title && <div className="node-body">{d.title}</div>}
      <Handle id="out" type="source" position={Position.Bottom} />
    </div>
  )
}

/** The point where the line between two node centres crosses this node's border. */
function borderPoint(node: InternalNode, other: InternalNode): [number, number] {
  const w = (node.measured.width ?? 0) / 2
  const h = (node.measured.height ?? 0) / 2
  const cx = node.internals.positionAbsolute.x + w
  const cy = node.internals.positionAbsolute.y + h
  const dx = other.internals.positionAbsolute.x + (other.measured.width ?? 0) / 2 - cx
  const dy = other.internals.positionAbsolute.y + (other.measured.height ?? 0) / 2 - cy
  if (!dx && !dy) return [cx, cy]
  const scale = 1 / Math.max(Math.abs(dx) / (w + 4), Math.abs(dy) / (h + 4))
  return [cx + dx * scale, cy + dy * scale]
}

export function LinkEdge({ id, source, target, markerEnd, data, label, selected }: EdgeProps) {
  const s = useInternalNode(source)
  const t = useInternalNode(target)
  if (!s || !t) return null
  const [sourceX, sourceY] = borderPoint(s, t)
  const [targetX, targetY] = borderPoint(t, s)
  const [path, labelX, labelY] = getStraightPath({ sourceX, sourceY, targetX, targetY })
  const { kind, dim } = data as { kind: string; dim?: boolean }
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        style={{
          stroke: selected ? '#d6336c' : '#1f6f5c',
          strokeWidth: kind === 'auto' ? 3.5 : 1.5,
          strokeDasharray: kind === 'auto' ? undefined : '2 5',
          strokeLinecap: 'round',
        }}
      />
      {label && (
        <EdgeLabelRenderer>
          <div className={`edge-note${dim ? ' dim' : ''}`} style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}>
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  )
}
