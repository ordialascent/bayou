// The MCP face of Bayou: four tools with short schemas and plain-text replies.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { Bayou, BayouError } from './engine.ts'
import { listProjects, loadProject } from './project.ts'

type Reply = { content: { type: 'text'; text: string }[]; isError?: boolean }

async function reply(fn: () => string | Promise<string>): Promise<Reply> {
  try {
    return { content: [{ type: 'text', text: await fn() }] }
  } catch (e: any) {
    if (!(e instanceof BayouError)) console.error(e)
    return { content: [{ type: 'text', text: e instanceof BayouError ? e.message : `internal error: ${e.message}` }], isError: true }
  }
}

export function createMcpServer(bayou: Bayou): McpServer {
  const server = new McpServer(
    { name: 'bayou', version: '0.1.0' },
    { instructions: 'Flows of steps. enter a flow, do what the step says, then call next. read/write only the things the current step lists.' },
  )
  const run = z.number().describe('run number from enter')

  server.registerTool(
    'enter',
    {
      description: `Start a flow. Returns the run number and the first step.${flowList(bayou)}`,
      inputSchema: { flow: z.string(), data: z.any().optional().describe('input for the flow, if its step asks for it') },
    },
    ({ flow, data }) => reply(() => bayou.enter(flow, data)),
  )
  server.registerTool(
    'next',
    {
      description: 'Finish the current step and get the next one.',
      inputSchema: {
        run,
        choice: z.string().optional().describe('only when the step offers choices'),
        data: z.any().optional().describe('only when the step asks for it'),
      },
    },
    ({ run, choice, data }) => reply(() => bayou.next(run, choice, data)),
  )
  server.registerTool(
    'read',
    {
      description: 'Read a thing of the current step. Tables return tab-separated rows, newest first.',
      inputSchema: {
        run,
        thing: z.string(),
        where: z.record(z.string(), z.any()).optional().describe('table filter, e.g. {"day":"2026-01-31"} or {"kcal >":500}'),
        limit: z.number().optional().describe('default 20'),
      },
    },
    ({ run, thing, where, limit }) => reply(() => bayou.read(run, thing, where, limit)),
  )
  server.registerTool(
    'write',
    {
      description: 'Write a thing of the current step. Table: a row object; with key it updates that row, without it adds one. Text: the full new text.',
      inputSchema: {
        run,
        thing: z.string(),
        data: z.any(),
        key: z.union([z.string(), z.number()]).optional(),
      },
    },
    ({ run, thing, data, key }) => reply(() => bayou.write(run, thing, data, key)),
  )
  return server
}

/** "Flows: calories.log (Chris ate something), ..." so an agent knows when to enter which. Read at connect time. */
function flowList(bayou: Bayou): string {
  const flows: string[] = []
  for (const name of listProjects(bayou.opts.workspace))
    try {
      for (const f of loadProject(bayou.opts.workspace, name).flows) flows.push(`${name}.${f.name}${f.title ? ` (${f.title})` : ''}`)
    } catch {
      /* a broken project is reported when it is entered */
    }
  return flows.length ? ` Flows: ${flows.join(', ')}.` : ''
}
