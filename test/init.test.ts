import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { runCli } from '../src/cli/run.js'
import { fixture } from './fixture.js'

test('init displays and merges MCP and agent config, then is idempotent', async () => {
  const root = fixture({ '.mcp.json': '{"mcpServers":{"other":{"command":"existing"}}}', 'AGENTS.md': '# Existing instructions\n\nPreserve this.\n' })
  const lines: string[] = []
  const declined = await runCli(['init', root], line => lines.push(line), { confirm: async () => false })
  expect(declined).toBeUndefined()
  expect(lines.join('\n')).toContain('list_changes')
  expect(lines.join('\n')).toContain('mcpServers')
  expect(await readFile(join(root, '.mcp.json'), 'utf8')).toBe('{"mcpServers":{"other":{"command":"existing"}}}')
  await runCli(['init', root, '--yes'], () => {})
  const config = await readFile(join(root, '.mcp.json'), 'utf8')
  const rules = await readFile(join(root, 'AGENTS.md'), 'utf8')
  expect(JSON.parse(config).mcpServers).toMatchObject({ other: { command: 'existing' }, 'codebase-explainer': { command: process.execPath, args: [expect.any(String), 'mcp', await realpath(root)] } })
  expect(rules).toContain('Preserve this.')
  await runCli(['init', root, '--yes'], () => {})
  expect(await readFile(join(root, '.mcp.json'), 'utf8')).toBe(config)
  expect(await readFile(join(root, 'AGENTS.md'), 'utf8')).toBe(rules)
})
