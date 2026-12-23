import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parse } from 'yaml'
import { z } from 'zod'
import { packsDir } from './paths'

const PackMeta = z.object({ slug: z.string().min(1), title: z.string().min(1), downloadStem: z.string().min(1) })
export type PackMeta = z.infer<typeof PackMeta>

export function readPackMeta(slug: string): PackMeta & { dir: string; catalogDir: string } {
  const dir = path.join(packsDir(), slug)
  const meta = PackMeta.parse(parse(readFileSync(path.join(dir, 'pack.yaml'), 'utf8')))
  return { ...meta, dir, catalogDir: path.join(dir, 'catalog') }
}
