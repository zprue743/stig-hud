import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parseXccdf } from '@astra/core'
import type { Db } from '../../server/db/client'
import { repositories, teams, users } from '../../server/db/schema'
import { importBenchmark } from '../../server/repos/catalog'

export const miniXccdf = readFileSync(path.join(import.meta.dirname, '../../../../packages/core/test/fixtures/mini-xccdf.xml'), 'utf8')

let n = 0
export async function seedTeam(db: Db, name = `Team ${++n}`): Promise<string> {
  const [t] = await db.insert(teams).values({ name, slug: name.toLowerCase().replace(/\W+/g, '-') }).returning({ id: teams.id })
  return t!.id
}
export async function seedUser(db: Db, login = `user${++n}`, isAdmin = false): Promise<string> {
  const [u] = await db.insert(users).values({ subject: `sub-${login}`, login, name: login, isAdmin }).returning({ id: users.id })
  return u!.id
}
export async function seedRepo(db: Db, teamId: string, fullPath = `acme/app-${++n}`): Promise<string> {
  const [r] = await db.insert(repositories).values({ teamId, fullPath }).returning({ id: repositories.id })
  return r!.id
}
/** The three-rule fixture benchmark (V-222400 medium, V-222576, V-222653). */
export async function seedMiniBenchmark(db: Db, slug = 'asd'): Promise<string> {
  const r = await importBenchmark(db, { slug, parsed: parseXccdf(miniXccdf), xccdf: miniXccdf, source: 'bundled' })
  return r.versionId
}
/** A team, a reviewer, a repository and the fixture benchmark. */
export async function seedBasics(db: Db) {
  const teamId = await seedTeam(db)
  const userId = await seedUser(db)
  const repositoryId = await seedRepo(db, teamId)
  const versionId = await seedMiniBenchmark(db)
  return { teamId, userId, repositoryId, versionId }
}

/** The fixture as its next release: V-222576 has new check text and a new rule revision, V-222653 is gone, V-299999 is new. */
export function nextReleaseXccdf(): string {
  const group = miniXccdf.match(/<Group id="V-222653">[\s\S]*?<\/Group>/)![0]
  return miniXccdf
    .replace(/Release: (\d+)/, (_m, r: string) => `Release: ${Number(r) + 1}`)
    .replace('Placeholder check two.', 'Placeholder check two, reworded with a new step.')
    .replace('SV-222576r961068_rule', 'SV-222576r999999_rule')
    .replace(group, group.replaceAll('222653', '299999').replace('APSC-DV-003215', 'APSC-DV-009999').replace(/<ident system="http:\/\/cyber.mil\/legacy">[^<]*<\/ident>/g, ''))
}
export async function seedNextRelease(db: Db, slug = 'asd'): Promise<string> {
  const xml = nextReleaseXccdf()
  const r = await importBenchmark(db, { slug, parsed: parseXccdf(xml), xccdf: xml, source: 'upload' })
  return r.versionId
}
