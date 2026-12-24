import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { parse, parseAllDocuments } from 'yaml'

/**
 * The optional UDS package in `uds/` wraps the Helm chart. No UDS cluster runs in the tests, so these
 * checks render both charts with the package's own values, the way the package would, and hold the
 * pieces to each other: the `Package` resource must point at what the app chart really renders, and
 * every name one chart hands the other must match. Skipped where Helm is not installed.
 */
const root = path.join(import.meta.dirname, '../..')
const uds = path.join(root, 'uds')
const appChart = path.join(root, 'deploy/chart/astra')
const configChart = path.join(uds, 'chart')
const hasHelm = spawnSync('helm', ['version', '--short']).status === 0

// Rendered Kubernetes documents are walked by path; typing each resource would add nothing to these checks.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Doc = Record<string, any>
const readYaml = (file: string) => parse(readFileSync(path.join(uds, file), 'utf8')) as Doc

/** Renders a chart as the package does: the package defaults, then what a deployer set. */
function render(chart: string, sets: string[] = [], files: string[] = []): Doc[] {
  const valueFiles = chart === appChart ? ['values/common-values.yaml', 'values/upstream-values.yaml', 'zarf-values.yaml'] : ['zarf-values.yaml']
  const args = ['template', chart === appChart ? 'astra' : 'uds-astra-config', chart, '--namespace', 'astra',
    ...valueFiles.flatMap((f) => ['-f', path.join(uds, f)]), ...files.flatMap((f) => ['-f', f]), ...sets.flatMap((s) => ['--set-json', s])]
  return parseAllDocuments(execFileSync('helm', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).map((d) => d.toJSON() as Doc).filter(Boolean)
}
const one = (docs: Doc[], kind: string, name?: string) => {
  const found = docs.filter((d) => d.kind === kind && (!name || d.metadata.name === name))
  expect(found, `${kind} ${name ?? ''}`).toHaveLength(1)
  return found[0]!
}
const pkg = (sets: string[] = []) => one(render(configChart, sets), 'Package').spec as Doc
const allow = (sets: string[] = []) => pkg(sets).network.allow as Doc[]
const hosts = (sets: string[]) => allow(sets).filter((r) => r.remoteHost).map((r) => r.remoteHost as string)

describe.skipIf(!hasHelm)('the UDS package', () => {
  test('the Package resource exposes the Service the app chart renders, on the tenant gateway', () => {
    const app = render(appChart)
    const service = one(app, 'Service')
    const expose = pkg().network.expose as Doc[]
    expect(expose).toHaveLength(1)
    expect(expose[0]).toMatchObject({ service: service.metadata.name, gateway: 'tenant', host: 'astra', port: service.spec.ports[0].port })
    const pod = one(app, 'Deployment').spec.template
    expect(pod.metadata.labels).toMatchObject(expose[0]!.selector)
    expect(expose[0]!.targetPort).toBe(pod.spec.containers[0].ports[0].containerPort)
    expect(pkg().network.serviceMesh.mode).toBe('ambient')
  })

  test('sign-in is a native client named by the platform rules, and the app reads the Secret it writes', () => {
    const sso = pkg(['domain="apps.example.test"']).sso as Doc[]
    expect(sso).toHaveLength(1)
    expect(sso[0]).toMatchObject({ name: 'ASTRA Login', clientId: 'uds-astra', redirectUris: ['https://astra.apps.example.test/auth/oidc'] })
    expect(sso[0]!.secretConfig.template).toEqual({
      ASTRA_OIDC_ISSUER: 'https://sso.apps.example.test/realms/uds',
      ASTRA_OIDC_CLIENT_ID: 'clientField(clientId)',
      ASTRA_OIDC_CLIENT_SECRET: 'clientField(secret)',
    })
    const env = one(render(appChart), 'Deployment').spec.template.spec.containers[0].env as Doc[]
    for (const key of Object.keys(sso[0]!.secretConfig.template as object)) {
      expect(env.find((e) => e.name === key)!.valueFrom.secretKeyRef).toEqual({ name: sso[0]!.secretConfig.name, key })
    }
    expect(env.find((e) => e.name === 'ASTRA_AUTH_MODE')!.value).toBe('oidc')
  })

  test('the address, the exposed host and the redirect address come from one domain and one host prefix', () => {
    const sets = ['domain="apps.example.test"', 'subdomain="stig"']
    const env = one(render(appChart, sets), 'Deployment').spec.template.spec.containers[0].env as Doc[]
    expect(env.find((e) => e.name === 'NUXT_PUBLIC_BASE_URL')!.value).toBe('https://stig.apps.example.test')
    expect(pkg(sets).network.expose[0].host).toBe('stig')
    expect(pkg(sets).sso[0].redirectUris).toEqual(['https://stig.apps.example.test/auth/oidc'])
  })

  test('required groups limit who may sign in, and are left out when none are named', () => {
    expect(pkg().sso[0].groups).toBeUndefined()
    expect(pkg(['sso.requiredGroups=["/ASTRA/Users"]']).sso[0].groups).toEqual({ anyOf: ['/ASTRA/Users'] })
  })

  test('no rule opens the network to anywhere, and every rule names its pods, a port and a reason', () => {
    const rules = allow(['codeHosts=["gitlab.example.test"]', 'bedrock.region="us-gov-west-1"', 'postgres.internal=false', 'postgres.remoteCidr="10.0.8.0/24"'])
    for (const rule of rules) {
      expect(JSON.stringify(rule)).not.toContain('Anywhere')
      expect(rule.selector, rule.description).toEqual({ 'app.kubernetes.io/name': 'astra' })
      expect(rule.port, rule.description).toBeTypeOf('number')
      expect(rule.description).toBeTruthy()
    }
  })

  test('every rule for an outside host is tied to the service account the app chart renders', () => {
    const account = one(render(appChart), 'ServiceAccount').metadata.name
    const outside = allow(['codeHosts=["gitlab.example.test","ghe.example.test"]', 'bedrock.region="us-east-1"']).filter((r) => r.remoteHost)
    expect(outside.length).toBe(5)
    for (const rule of outside) expect(rule).toMatchObject({ direction: 'Egress', serviceAccount: account, port: 443, remoteProtocol: 'TLS' })
  })

  test('code hosts get one rule each, and none by default', () => {
    expect(hosts([])).toEqual([])
    expect(hosts(['codeHosts=["gitlab.example.test","api.github.com"]'])).toEqual(['gitlab.example.test', 'api.github.com'])
  })

  test('Bedrock opens exactly its own hosts for the region, the FIPS ones when asked, or the one private endpoint', () => {
    expect(hosts(['bedrock.region="us-east-1"'])).toEqual(['bedrock-runtime.us-east-1.amazonaws.com', 'bedrock.us-east-1.amazonaws.com', 'sts.us-east-1.amazonaws.com'])
    expect(hosts(['bedrock.region="us-gov-west-1"', 'bedrock.fips=true'])).toEqual(['bedrock-runtime-fips.us-gov-west-1.amazonaws.com', 'bedrock-fips.us-gov-west-1.amazonaws.com', 'sts.us-gov-west-1.amazonaws.com'])
    expect(hosts(['bedrock.region="us-gov-west-1"', 'bedrock.endpoint="vpce-1.bedrock.example.test"'])).toEqual(['vpce-1.bedrock.example.test', 'sts.us-gov-west-1.amazonaws.com'])
  })

  test('the same Bedrock values reach the app and its service account', () => {
    const sets = ['bedrock.region="us-gov-west-1"', 'bedrock.fips=true', 'bedrock.roleArn="arn:aws-us-gov:iam::111122223333:role/astra-bedrock"']
    const app = render(appChart, sets)
    const env = one(app, 'Deployment').spec.template.spec.containers[0].env as Doc[]
    expect(env.find((e) => e.name === 'ASTRA_BEDROCK_REGION')!.value).toBe('us-gov-west-1')
    expect(env.find((e) => e.name === 'ASTRA_BEDROCK_FIPS')!.value).toBe('1')
    expect(one(app, 'ServiceAccount').metadata.annotations['eks.amazonaws.com/role-arn']).toBe('arn:aws-us-gov:iam::111122223333:role/astra-bedrock')
  })

  test('the database rule points at the operator cluster, or at a network range for an outside database', () => {
    const inside = allow().find((r) => /database/i.test(r.description))!
    expect(inside).toMatchObject({ direction: 'Egress', remoteNamespace: 'postgres', remoteSelector: { 'cluster-name': 'pg-cluster' }, port: 5432 })
    const outside = allow(['postgres.internal=false', 'postgres.remoteCidr="10.0.8.0/24"']).find((r) => /database/i.test(r.description))!
    expect(outside).toMatchObject({ direction: 'Egress', remoteCidr: '10.0.8.0/24', port: 5432 })
    expect(outside.remoteNamespace).toBeUndefined()
    const missing = spawnSync('helm', ['template', 'c', configChart, '-f', path.join(uds, 'zarf-values.yaml'), '--set', 'postgres.internal=false'], { encoding: 'utf8' })
    expect(missing.stderr).toMatch(/postgres\.remoteCidr/)
  })

  test('Keycloak is reachable in its namespace and through the tenant gateway', () => {
    const rules = allow()
    expect(rules).toContainEqual(expect.objectContaining({ direction: 'Egress', remoteNamespace: 'keycloak', port: 8080 }))
    expect(rules).toContainEqual(expect.objectContaining({ direction: 'Egress', remoteNamespace: 'istio-tenant-gateway', port: 443 }))
  })

  test('an environment can add its own rules without changing the package', () => {
    const extra = { direction: 'Egress', selector: { 'app.kubernetes.io/name': 'astra' }, remoteNamespace: 'models', port: 8000, description: 'Model server' }
    expect(allow([`additionalNetworkAllow=${JSON.stringify([extra])}`]).at(-1)).toEqual(extra)
  })

  test('the app takes its two secrets from the Secret the config chart renders, and nothing secret is in a value', () => {
    const secret = one(render(configChart, ['postgres.username="astra"', 'postgres.password="p@ss/word"']), 'Secret')
    expect(secret.stringData.DATABASE_URL).toBe('postgres://astra:p%40ss%2Fword@pg-cluster.postgres.svc.cluster.local:5432/astra')
    expect(secret.stringData.ASTRA_SECRET.length).toBeGreaterThanOrEqual(32)
    const env = one(render(appChart), 'Deployment').spec.template.spec.containers[0].env as Doc[]
    for (const key of ['ASTRA_SECRET', 'DATABASE_URL']) expect(env.find((e) => e.name === key)!.valueFrom.secretKeyRef).toEqual({ name: secret.metadata.name, key })
  })

  test('admin groups and teams become the access file the app mounts', () => {
    const config = render(configChart, ['sso.adminGroups=["/ASTRA/Admins"]', 'access.teams=[{"name":"Payments","groups":[{"group":"/Payments/Engineers","role":"reviewer"}]}]'])
    const map = config.find((d) => d.kind === 'ConfigMap' && 'astra.access.yaml' in d.data)!
    expect(parse(map.data['astra.access.yaml'] as string)).toEqual({
      admins: { groups: ['/ASTRA/Admins'] },
      teams: [{ name: 'Payments', groups: [{ group: '/Payments/Engineers', role: 'reviewer' }] }],
    })
    const pod = one(render(appChart), 'Deployment').spec.template.spec
    expect((pod.volumes as Doc[]).some((v) => v.configMap?.name === map.metadata.name)).toBe(true)
    expect(map.metadata.labels['uds.dev/pod-reload']).toBe('true')
  })

  test('the platform trust bundle is mounted and handed to Node', () => {
    const pod = one(render(appChart), 'Deployment').spec.template.spec
    const volume = (pod.volumes as Doc[]).find((v) => v.configMap?.name === 'uds-trust-bundle')!
    expect(volume.configMap.optional).toBe(true)
    const mount = (pod.containers[0].volumeMounts as Doc[]).find((m) => m.name === volume.name)!
    const env = pod.containers[0].env as Doc[]
    expect(env.find((e) => e.name === 'NODE_EXTRA_CA_CERTS')!.value).toBe(`${mount.mountPath}/ca-bundle.pem`)
  })

  test('the package leaves the chart Ingress off and keeps STIG downloads to what an airgap has', () => {
    const app = render(appChart)
    expect(app.filter((d) => d.kind === 'Ingress')).toEqual([])
    const env = one(app, 'Deployment').spec.template.spec.containers[0].env as Doc[]
    expect(env.find((e) => e.name === 'ASTRA_STIG_SOURCES')!.value).toBe('bundled,upload')
  })

  test('the image in the package, the image the chart runs and the chart version are one release', () => {
    const zarf = readYaml('zarf.yaml')
    const images = (zarf.components as Doc[]).flatMap((c) => (c.images ?? []) as string[])
    expect(images).toHaveLength(1)
    const running = one(render(appChart), 'Deployment').spec.template.spec.containers[0].image
    expect(running).toBe(images[0])
    const appVersion = (parse(readFileSync(path.join(appChart, 'Chart.yaml'), 'utf8')) as Doc).appVersion
    expect(images[0]!.endsWith(`:${appVersion}`)).toBe(true)
  })

  test('the package lists both charts, config chart first, and keeps the image and wiring out of a deployer\'s reach', () => {
    const common = readYaml('common/zarf.yaml')
    const charts = common.components[0].charts as Doc[]
    expect(charts.map((c) => c.name)).toEqual(['uds-astra-config', 'astra'])
    expect(existsSync(path.join(uds, 'common', charts[0]!.localPath as string, 'Chart.yaml'))).toBe(true)
    expect(path.resolve(uds, 'common', charts[1]!.localPath as string)).toBe(appChart)
    for (const c of charts) expect(c.namespace).toBe('astra')
    const excluded = charts[1]!.values[0].excludePaths as string[]
    for (const p of ['.image', '.imagePullSecrets', '.ingress', '.existingSecret', '.baseUrl', '.auth', '.accessFile', '.accessConfigMap', '.serviceAccount', '.additionalEnv', '.extraVolumes', '.extraVolumeMounts']) expect(excluded, p).toContain(p)
  })

  test('every package value is a value one of the two charts reads', () => {
    const known = new Set([...Object.keys(parse(readFileSync(path.join(appChart, 'values.yaml'), 'utf8')) as Doc), ...Object.keys(readYaml('chart/values.yaml'))])
    expect(Object.keys(readYaml('zarf-values.yaml')).filter((k) => !known.has(k))).toEqual([])
  })

  test('the documents the package ships exist, and the root package declares its values and its one flavor', () => {
    const zarf = readYaml('zarf.yaml')
    for (const file of Object.values(zarf.documentation as Record<string, string>)) expect(existsSync(path.join(uds, file)), file).toBe(true)
    for (const file of [...(zarf.values.files as string[]), zarf.values.schema as string]) expect(existsSync(path.join(uds, file)), file).toBe(true)
    expect((zarf.components as Doc[]).map((c) => c.only?.flavor)).toEqual(['upstream'])
    expect(zarf.metadata.annotations['dev.uds.title']).toBe('ASTRA')
  })

  test('the bundle turns its variables into package values the config chart accepts', () => {
    // The bundle renders its values file as a template with the variables under `.vars`. Helm has the
    // same template language, so a throwaway chart stands in for the bundle tool here.
    const dir = mkdtempSync(path.join(os.tmpdir(), 'astra-bundle-'))
    try {
      mkdirSync(path.join(dir, 'templates'))
      writeFileSync(path.join(dir, 'Chart.yaml'), 'apiVersion: v2\nname: bundle-values\nversion: 0.0.0\n')
      writeFileSync(path.join(dir, 'templates/values.yaml'), readFileSync(path.join(uds, 'bundle/values/astra.yaml'), 'utf8').replaceAll('.vars', '.Values.vars'))
      const vars = (v: object) => parse(execFileSync('helm', ['template', 'v', dir, '--set-json', `vars=${JSON.stringify(v)}`], { encoding: 'utf8' })) as Doc
      const base = { domain: 'uds.dev', required_groups: [], admin_groups: ['/UDS Core/Admin'], teams: [], all_teams: [], code_hosts: [], bedrock: { region: '', fips: false, endpoint: '', role_arn: '' } }
      const file = path.join(dir, 'out.yaml')

      const defaults = vars(base)
      // Empty lists, not nulls: the generated values schema accepts only arrays here.
      expect(defaults.access).toEqual({ teams: [], allTeams: [] })
      writeFileSync(file, JSON.stringify(defaults))
      const plain = one(render(configChart, [], [file]), 'Package').spec as Doc
      expect(plain.sso[0].groups).toBeUndefined()
      expect((plain.network.allow as Doc[]).filter((r) => r.remoteHost)).toEqual([])

      const full = vars({ ...base, domain: 'apps.example.test', required_groups: ['/ASTRA/Users'], admin_groups: ['/ASTRA/Admins', '/Ops "Night" Shift'],
        teams: [{ name: 'Payments', groups: [{ group: '/Payments/Engineers', role: 'reviewer' }, { group: '/Payments/Leads', role: 'lead' }] }],
        all_teams: [{ group: '/Security Office', role: 'viewer' }], code_hosts: ['gitlab.example.test'], bedrock: { region: 'us-gov-west-1', fips: true, endpoint: '', role_arn: 'arn:aws-us-gov:iam::111122223333:role/astra-bedrock' } })
      expect(full).toMatchObject({ domain: 'apps.example.test', codeHosts: ['gitlab.example.test'], bedrock: { region: 'us-gov-west-1', fips: true, roleArn: 'arn:aws-us-gov:iam::111122223333:role/astra-bedrock' } })
      writeFileSync(file, JSON.stringify(full))
      const config = render(configChart, [], [file])
      expect(one(config, 'Package').spec.sso[0].groups).toEqual({ anyOf: ['/ASTRA/Users'] })
      expect(parse(one(config, 'ConfigMap').data['astra.access.yaml'] as string)).toEqual({
        admins: { groups: ['/ASTRA/Admins', '/Ops "Night" Shift'] },
        teams: [{ name: 'Payments', groups: [{ group: '/Payments/Engineers', role: 'reviewer' }, { group: '/Payments/Leads', role: 'lead' }] }],
        allTeams: [{ group: '/Security Office', role: 'viewer' }],
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('the bundle defaults, the example and the test configuration set only variables the values file reads', () => {
    const used = new Set([...readFileSync(path.join(uds, 'bundle/values/astra.yaml'), 'utf8').matchAll(/\.vars\.([a-z_]+)/g)].map((m) => m[1]!))
    const defined = (file: string) => [...readFileSync(path.join(uds, 'bundle', file), 'utf8').matchAll(/^ {2}(?:# )?([a-z_]+)\s*=/gm)].map((m) => m[1]!)
    expect(new Set(defined('defaults.uds.hcl'))).toEqual(used)
    for (const file of ['config.example.uds.hcl', 'config.uds.hcl']) expect(defined(file).filter((v) => !used.has(v)), file).toEqual([])
  })

  test('the people the tests sign in as are in the groups the test configuration maps', () => {
    const config = readFileSync(path.join(uds, 'bundle/config.uds.hcl'), 'utf8')
    const mapped = [...config.matchAll(/group = "([^"]+)"/g)].map((m) => m[1]!)
    const tasks = readFileSync(path.join(uds, 'tasks/test.yaml'), 'utf8')
    const given = [...tasks.matchAll(/group: "([^"]*)"/g)].map((m) => m[1]!)
    for (const group of mapped) expect(given, group).toContain(group)
    // Adding a repository takes the lead role, which two of the tests rely on.
    expect(config).toMatch(/"\/astra-payments", role = "lead"/)
    expect(config).toMatch(/"\/astra-ledger", role = "lead"/)
  })

  test('both charts pass helm lint with the package values', () => {
    for (const [chart, files] of [[configChart, ['zarf-values.yaml']], [appChart, ['values/common-values.yaml', 'values/upstream-values.yaml', 'zarf-values.yaml']]] as const) {
      const r = spawnSync('helm', ['lint', chart, ...files.flatMap((f) => ['-f', path.join(uds, f)])], { encoding: 'utf8' })
      expect(r.stdout + r.stderr).toMatch(/0 chart\(s\) failed/)
    }
  })
})
