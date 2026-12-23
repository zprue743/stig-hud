import { runCatalogCheck } from '../../jobs/catalog-check'
import { definePolicy } from '../../utils/access'
import { audit } from '../../utils/audit'
import { sourcesForPack } from '../../utils/stig-sources'

export default definePolicy('installation.manage', async (_event, { db, user }) => {
  const r = await runCatalogCheck(db, 'asd', sourcesForPack('asd'))
  await audit(db, user.id, 'library.checked', 'asd', { result: r.result })
  return r
})
