import { handleVaultRequest } from './cloudflareVault'

interface PagesFunctionContext {
  env: Parameters<typeof handleVaultRequest>[1]
  request: Request
}

export function onRequest(context: PagesFunctionContext): Promise<Response> {
  return handleVaultRequest(context.request, context.env)
}
