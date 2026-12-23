import { getDb } from '../../db/client'
import { runCatalogCheck } from '../../jobs/catalog-check'
import { sourcesForPack } from '../../utils/stig-sources'

export default defineEventHandler(async () => {
  return runCatalogCheck(getDb(), 'asd', sourcesForPack('asd'))
})
