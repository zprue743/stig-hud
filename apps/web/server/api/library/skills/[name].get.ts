import { getRouterParam } from 'h3'
import { scanDeps } from '../../../repos/scans'
import { definePolicy } from '../../../utils/access'
import { NotFoundError } from '../../../utils/errors'

/** The review method for one family of rules, as ASTRA's own scans use it (spec 12.2). */
export default definePolicy('library.read', async (event) => {
  const name = getRouterParam(event, 'name') ?? ''
  const { skills } = await scanDeps().pack('asd')
  const text = skills.get(name)
  if (!text) throw new NotFoundError(`There is no method called "${name.slice(0, 80)}". The families are: ${[...skills.keys()].join(', ')}.`)
  return { name, text }
})
