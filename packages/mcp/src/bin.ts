import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { AstraClient } from './client'
import { createServer } from './server'

/** `astra-mcp`: the MCP server over stdio, configured by ASTRA_URL and ASTRA_TOKEN. */
async function main(): Promise<void> {
  const url = process.env.ASTRA_URL
  const token = process.env.ASTRA_TOKEN
  if (!url || !token) {
    // stdout belongs to the protocol, so everything said to a person goes to stderr.
    console.error('astra-mcp needs two environment variables: ASTRA_URL (where ASTRA is) and ASTRA_TOKEN (a personal API token made in ASTRA under "API tokens").')
    process.exit(2)
  }
  try { new URL(url) } catch {
    console.error('ASTRA_URL is not a web address. It should look like https://astra.example.org')
    process.exit(2)
  }
  await createServer(new AstraClient({ url, token })).connect(new StdioServerTransport())
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : 'astra-mcp stopped.')
  process.exit(1)
})
