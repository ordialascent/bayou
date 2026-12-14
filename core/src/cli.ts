#!/usr/bin/env node
// bayou serve | mcp | check
process.removeAllListeners('warning') // node:sqlite prints an "experimental" warning on stdout-sensitive transports
import { parseArgs } from 'node:util'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    workspace: { type: 'string', short: 'w' },
    data: { type: 'string', short: 'd' },
    port: { type: 'string', short: 'p' },
    host: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
})

const command = positionals[0] ?? 'serve'
const here = dirname(fileURLToPath(import.meta.url))
const workspace = resolve(values.workspace ?? process.env.BAYOU_WORKSPACE ?? 'projects')
const data = resolve(values.data ?? process.env.BAYOU_DATA ?? 'data')

if (values.help || !['serve', 'mcp', 'check'].includes(command)) {
  console.log(`bayou <command> [options]

  serve   run the server: canvas, API and MCP endpoint at /mcp   (default)
  mcp     run as a local MCP server over stdio
  check   validate every project in the workspace

  -w, --workspace <dir>   folder with the projects   (BAYOU_WORKSPACE, default ./projects)
  -d, --data <dir>        folder for the databases   (BAYOU_DATA, default ./data)
  -p, --port <n>          port for serve             (PORT, default 4100)
      --host <addr>       address for serve          (HOST, default 127.0.0.1)

  BAYOU_TOKEN             access token; required to listen on anything but localhost`)
  process.exit(values.help ? 0 : 1)
}

const { listProjects, loadProject } = await import('./project.ts')

if (command === 'check') {
  let bad = 0
  const { Bayou } = await import('./engine.ts')
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const scratch = mkdtempSync(join(tmpdir(), 'bayou-check-'))
  const bayou = new Bayou({ workspace, data: scratch })
  for (const name of listProjects(workspace)) {
    const p = loadProject(workspace, name)
    const problems = [...p.problems]
    try {
      bayou.tablesOf(p) // builds the tables in a scratch database to prove the SQL is valid
    } catch (e: any) {
      problems.push(e.message)
    }
    bad += problems.length
    console.log(`${name}: ${problems.length ? '' : 'ok'}`)
    for (const m of problems) console.log(`  - ${m}`)
  }
  bayou.close()
  rmSync(scratch, { recursive: true, force: true })
  process.exit(bad ? 1 : 0)
}

const { Bayou } = await import('./engine.ts')
const bayou = new Bayou({ workspace, data })

if (command === 'mcp') {
  const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js')
  const { createMcpServer } = await import('./mcp.ts')
  await createMcpServer(bayou).connect(new StdioServerTransport())
} else {
  const { createHttpServer } = await import('./server.ts')
  const port = Number(values.port ?? process.env.PORT ?? 4100)
  const host = values.host ?? process.env.HOST ?? '127.0.0.1'
  const token = process.env.BAYOU_TOKEN || undefined
  if (!token && !['127.0.0.1', 'localhost', '::1'].includes(host)) {
    console.error('Refusing to listen beyond localhost without BAYOU_TOKEN. Set BAYOU_TOKEN to a long random value.')
    process.exit(1)
  }
  const server = createHttpServer({ bayou, token, webDir: join(here, '..', '..', 'canvas', 'dist') })
  server.listen(port, host, () => {
    console.log(`Bayou is running.\n  canvas  http://${host}:${port}/\n  MCP     http://${host}:${port}/mcp\n  projects ${workspace}\n  data     ${data}`)
  })
  const stop = () => server.close(() => (bayou.close(), process.exit(0)))
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}
