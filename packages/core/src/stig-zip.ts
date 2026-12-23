import { strFromU8, unzipSync } from 'fflate'

export class StigZipError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StigZipError'
  }
}

const MAX_DEPTH = 3

function find(zip: Uint8Array, depth: number): string | null {
  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(zip, { filter: (f) => /xccdf\.xml$/i.test(f.name) || /\.zip$/i.test(f.name) })
  } catch {
    if (depth === 0) throw new StigZipError('This file is not a zip archive.')
    return null
  }
  const names = Object.keys(entries).sort()
  const xccdf = names.find((n) => /xccdf\.xml$/i.test(n))
  if (xccdf) return strFromU8(entries[xccdf]!)
  if (depth >= MAX_DEPTH) return null
  for (const n of names) {
    const found = find(entries[n]!, depth + 1)
    if (found) return found
  }
  return null
}

/** Returns the text of the XCCDF file in a DISA STIG zip. DISA nests the manual STIG zip inside the download. */
export async function extractXccdfFromZip(zip: Uint8Array): Promise<string> {
  const found = find(zip, 0)
  if (!found) throw new StigZipError('No XCCDF file (a name ending in xccdf.xml) was found in this zip.')
  return found
}
