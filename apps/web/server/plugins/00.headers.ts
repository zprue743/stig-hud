import { randomBytes } from 'node:crypto'
import { getRequestHeader, setResponseHeaders, type H3Event } from 'h3'
import { baseUrl } from '../utils/config'

/**
 * What a browser may do with an ASTRA page: run only the scripts this server put there, talk only to this
 * server, and never show it inside another site. Inline styles are allowed because the components place
 * menus and draw bars with them. Forms may post to any https address: creating a GitHub App does.
 */
export function contentPolicy(nonce: string): string {
  return [
    `default-src 'self'`, `script-src 'self' 'nonce-${nonce}'`, `style-src 'self' 'unsafe-inline'`, `img-src 'self' data: blob:`, `font-src 'self' data:`,
    `connect-src 'self'`, `object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'`, `form-action 'self' https:`,
  ].join('; ')
}

const nonces = new WeakMap<H3Event, string>()
const withNonce = (nonce: string) => (html: string) => html.replace(/<script(?=[\s>])/g, `<script nonce="${nonce}"`)

export default defineNitroPlugin((nitro) => {
  nitro.hooks.hook('request', (event) => {
    setResponseHeaders(event, {
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'same-origin',
      'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
      'cross-origin-opener-policy': 'same-origin',
      // Only where the public address is https, or a trial over plain http would lock the browser out.
      ...(baseUrl().startsWith('https://') ? { 'strict-transport-security': 'max-age=31536000' } : {}),
    })
    // The development server's own scripts carry no nonce.
    if (import.meta.dev || !/text\/html|\*\/\*|^$/.test(getRequestHeader(event, 'accept') ?? '')) return
    const nonce = randomBytes(16).toString('base64')
    nonces.set(event, nonce)
    setResponseHeaders(event, { 'content-security-policy': contentPolicy(nonce) })
  })
  // Only the parts Nuxt writes get the nonce. The page's own content does not, so a script that found its way into it stays dead.
  nitro.hooks.hook('render:html', (html, { event }) => {
    const nonce = nonces.get(event)
    if (!nonce) return
    const mark = withNonce(nonce)
    html.head = html.head.map(mark)
    html.bodyPrepend = html.bodyPrepend.map(mark)
    html.bodyAppend = html.bodyAppend.map(mark)
  })
})
