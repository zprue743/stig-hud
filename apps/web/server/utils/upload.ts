import { extractXccdfFromZip, parseXccdf, type ParsedBenchmark } from '@astra/core'

export const MAX_STIG_UPLOAD_BYTES = 20 * 1024 * 1024

export function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/security technical implementation guide/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'stig'
}

/** Reads an uploaded STIG, which may be the XCCDF itself or a DISA zip, and parses it. */
export async function readStigUpload(fileName: string, data: Uint8Array): Promise<{ xccdf: string; parsed: ParsedBenchmark }> {
  const isZip = /\.zip$/i.test(fileName) || (data[0] === 0x50 && data[1] === 0x4b)
  const xccdf = isZip ? await extractXccdfFromZip(data) : new TextDecoder('utf-8').decode(data)
  return { xccdf, parsed: parseXccdf(xccdf) }
}
