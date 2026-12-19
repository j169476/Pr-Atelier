import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { setImmediate as yieldIO } from 'node:timers/promises'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

export async function serve(session) {
  const server = new Server({ name: 'pr-atelier', version: '0.8.0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: session.tools }))
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
    const progressToken=params._meta?.progressToken
    let pending
    const progress=progressToken==null ? undefined : (progress,message)=>{
      pending=extra.sendNotification({method:'notifications/progress',params:{progressToken,progress,message}}).catch(()=>{})
    }
    const { data, image } = await session.invoke(params.name, params.arguments ?? {}, extra.signal, progress)
    // The SDK processes progress on a microtask, but tears its handler down
    // synchronously on a reply. Let stdio flush before sending the result.
    if (pending) { await pending; await yieldIO() }
    const content = [{ type: 'text', text: JSON.stringify(data) }]
    if (image) content.push({ type: 'image', mimeType: 'image/png', data: image.toString('base64') })
    return { content, structuredContent: data, isError: data.status === 'error' }
  })
  await server.connect(new StdioServerTransport())
}
