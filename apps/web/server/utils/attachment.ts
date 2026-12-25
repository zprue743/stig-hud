/**
 * A Content-Disposition value that downloads under this name. A header may hold only Latin-1, so a name with
 * anything else goes in `filename*` (RFC 6266), beside a plain one for programs that do not read it.
 */
export function attachment(name: string): string {
  const plain = name.replace(/[^\x20-\x7e]|["\\]/g, '_')
  const encoded = encodeURIComponent(name.replace(/[\x00-\x1f\x7f]/g, '_').toWellFormed()).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  return `attachment; filename="${plain}"${plain === name ? '' : `; filename*=UTF-8''${encoded}`}`
}
