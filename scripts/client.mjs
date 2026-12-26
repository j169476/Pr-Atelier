import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import path from 'node:path'
import { home } from '../core/installation.mjs'

export async function connect(args) {
  const client = new Client({ name: 'pr-atelier-test', version: '0.8.2' })
  const transport = new StdioClientTransport({
    command: process.execPath, args: [path.join(home, 'apps/mcp/main.mjs'), ...args],
    env: Object.fromEntries(Object.entries(process.env).filter(([k]) =>
      /^(appdata|localappdata|commonprogramfiles(?:\(x86\))?|commonprogramw6432|programfiles(?:\(x86\))?|programw6432|programdata|systemdrive|path|systemroot|windir|temp|tmp|userprofile|pr_home|pr_h264_preset)$/i.test(k)))
  })
  await client.connect(transport)
  const call = (name, args = {}) => client.callTool({ name, arguments: args }, undefined, { timeout: 630000 })
  const ok = async (name, args) => {
    const response = await call(name, args)
    if (response.isError || response.structuredContent?.status !== 'ok') throw Error(name + ' ' + response.content[0].text)
    return response.structuredContent
  }
  return { client, call, ok }
}
