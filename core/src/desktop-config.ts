// Adds bayou to Claude Desktop's config file, keeping everything else in it.
// Used by start-bayou.command:  desktop-config.ts check|write <config file> <node> <bayou folder>
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const [mode, file, node, root] = process.argv.slice(2)
const entry = {
  command: node,
  args: [join(root, 'core/src/cli.ts'), 'mcp', '-w', join(root, 'projects'), '-d', join(root, 'data')],
}

let config: any = {}
if (existsSync(file)) {
  try {
    config = JSON.parse(readFileSync(file, 'utf8') || '{}')
  } catch {
    console.error(`${file} is not valid JSON, so it was left alone. Add bayou to it by hand (see docs/getting-started.md).`)
    process.exit(1)
  }
}

if (mode === 'check') {
  console.log(JSON.stringify(config.mcpServers?.bayou) === JSON.stringify(entry) ? 'connected' : 'not connected')
} else if (mode === 'write') {
  if (existsSync(file)) copyFileSync(file, `${file}.before-bayou`)
  else mkdirSync(dirname(file), { recursive: true })
  config.mcpServers = { ...config.mcpServers, bayou: entry }
  writeFileSync(file, JSON.stringify(config, null, 2) + '\n')
} else {
  console.error('usage: desktop-config.ts check|write <config file> <node> <bayou folder>')
  process.exit(2)
}
