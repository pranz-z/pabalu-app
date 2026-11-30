import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

test('traces registered desktop and MCP handlers and ignores lookalike receivers', async () => {
  const root = fixture({ 'main.ts': `
import { McpServer as Server } from '@modelcontextprotocol/server'
import { ipcMain as ipc } from 'electron'
const server = new Server({})
server.registerTool('lookup', {}, async () => { if (Date.now()) return 'found' })
ipc.handle('pick', async () => 'folder')
const fake = { registerTool() {}, handle() {} }
fake.registerTool('fake-tool', {}, () => 'no')
fake.handle('fake-channel', () => 'no')
` })
  const { features } = await scanProject(root)
  expect(features.map(item => item.name).sort()).toEqual(['lookup', 'pick'])
  expect(features.every(item => item.file === 'main.ts' && item.nodes.length > 1)).toBe(true)
})
