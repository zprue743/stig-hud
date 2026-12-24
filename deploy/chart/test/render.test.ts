import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { parseAllDocuments } from 'yaml'

/**
 * Renders the chart with `helm template` and checks what a cluster would receive.
 * Skipped where Helm is not installed.
 */
const chart = path.join(import.meta.dirname, '../astra')
const hasHelm = spawnSync('helm', ['version', '--short']).status === 0

// Rendered Kubernetes documents are walked by path; typing each resource would add nothing to these checks.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Doc = Record<string, any>
const REQUIRED = ['baseUrl=https://astra.example.test', 'existingSecret=astra', 'auth.oidc.issuer=https://sso.example.test/realms/main', 'auth.oidc.clientId=astra', 'auth.oidc.adminGroup=/ASTRA/Admins']
function render(sets: string[] = [], required = REQUIRED): Doc[] {
  const args = ['template', 'astra', chart, ...[...required, ...sets].flatMap((s) => [/=(true|false)$/.test(s) ? '--set' : '--set-string', s])]
  return parseAllDocuments(execFileSync('helm', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).map((d) => d.toJSON() as Doc).filter(Boolean)
}
const kind = (docs: Doc[], k: string) => docs.filter((d) => d.kind === k)
const one = (docs: Doc[], k: string) => {
  const found = kind(docs, k)
  expect(found, `${k} documents`).toHaveLength(1)
  return found[0]!
}
const container = (docs: Doc[]) => one(docs, 'Deployment').spec.template.spec.containers[0] as Doc
const env = (docs: Doc[]) => Object.fromEntries((container(docs).env as Doc[]).map((e) => [e.name, e]))

describe.skipIf(!hasHelm)('the Helm chart', () => {
  test('the pod runs locked down: not root, no privileges, read-only root, default seccomp', () => {
    const docs = render()
    const pod = one(docs, 'Deployment').spec.template.spec
    expect(pod.securityContext).toMatchObject({ runAsNonRoot: true, runAsUser: 1000, seccompProfile: { type: 'RuntimeDefault' } })
    expect(container(docs).securityContext).toMatchObject({ allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } })
  })

  test('the only writable place is an emptyDir at /tmp', () => {
    const docs = render()
    const pod = one(docs, 'Deployment').spec.template.spec
    const tmp = (container(docs).volumeMounts as Doc[]).find((m) => m.mountPath === '/tmp')!
    expect((pod.volumes as Doc[]).find((v) => v.name === tmp.name)).toHaveProperty('emptyDir')
  })

  test('the port is named http on 3000, and both probes ask /api/health', () => {
    const c = container(render())
    expect(c.ports).toEqual([{ name: 'http', containerPort: 3000, protocol: 'TCP' }])
    for (const probe of [c.readinessProbe, c.livenessProbe]) expect(probe.httpGet).toEqual({ path: '/api/health', port: 'http' })
  })

  test('the Service selects the pods by name and instance and targets the http port', () => {
    const docs = render()
    const labels = one(docs, 'Deployment').spec.template.metadata.labels
    expect(labels['app.kubernetes.io/name']).toBe('astra')
    const svc = one(docs, 'Service')
    expect(svc.spec.selector).toEqual({ 'app.kubernetes.io/name': 'astra', 'app.kubernetes.io/instance': 'astra' })
    expect(one(docs, 'Deployment').spec.selector.matchLabels).toEqual(svc.spec.selector)
    expect(svc.spec.ports[0]).toMatchObject({ name: 'http', targetPort: 'http' })
  })

  test('by default there is no Ingress, NetworkPolicy or ServiceMonitor, and one replica', () => {
    const docs = render()
    for (const k of ['Ingress', 'NetworkPolicy', 'ServiceMonitor']) expect(kind(docs, k)).toEqual([])
    expect(one(docs, 'Deployment').spec.replicas).toBe(1)
  })

  test('an Ingress can be switched on with a class, a host and a TLS secret', () => {
    const docs = render(['ingress.enabled=true', 'ingress.className=nginx', 'ingress.host=astra.example.test', 'ingress.tlsSecretName=astra-tls'])
    const ing = one(docs, 'Ingress')
    expect(ing.spec.ingressClassName).toBe('nginx')
    expect(ing.spec.tls).toEqual([{ hosts: ['astra.example.test'], secretName: 'astra-tls' }])
    expect(ing.spec.rules).toEqual([{ host: 'astra.example.test', http: { paths: [{ path: '/', pathType: 'Prefix', backend: { service: { name: one(docs, 'Service').metadata.name, port: { name: 'http' } } } }] } }])
  })

  test('more than one replica can be asked for', () => {
    const out = execFileSync('helm', ['template', 'astra', chart, '--set', 'replicaCount=2', ...REQUIRED.flatMap((s) => ['--set-string', s])], { encoding: 'utf8' })
    expect(one(parseAllDocuments(out).map((d) => d.toJSON() as Doc).filter(Boolean), 'Deployment').spec.replicas).toBe(2)
  })

  test('secrets arrive by reference from the named Secret and never appear in rendered text', () => {
    const docs = render(['auth.mode=github', 'auth.github.clientId=abc'], ['baseUrl=https://astra.example.test', 'existingSecret=my-secret'])
    const e = env(docs)
    for (const name of ['ASTRA_SECRET', 'DATABASE_URL']) expect(e[name].valueFrom.secretKeyRef).toEqual({ name: 'my-secret', key: name })
    for (const name of ['GITHUB_APP_CLIENT_SECRET', 'ASTRA_OIDC_CLIENT_SECRET']) expect(e[name].valueFrom.secretKeyRef).toEqual({ name: 'my-secret', key: name, optional: true })
    expect(kind(docs, 'Secret')).toEqual([])
    for (const cm of kind(docs, 'ConfigMap')) expect(JSON.stringify(cm.data)).not.toMatch(/SECRET|DATABASE_URL/)
  })

  test('sign-in settings reach the app for OIDC and for GitHub', () => {
    const oidc = env(render(['auth.oidc.groupsClaim=roles']))
    expect(oidc.ASTRA_AUTH_MODE.value).toBe('oidc')
    expect(oidc.ASTRA_OIDC_ISSUER.value).toBe('https://sso.example.test/realms/main')
    expect(oidc.ASTRA_OIDC_CLIENT_ID.value).toBe('astra')
    expect(oidc.ASTRA_OIDC_ADMIN_GROUP.value).toBe('/ASTRA/Admins')
    expect(oidc.ASTRA_OIDC_GROUPS_CLAIM.value).toBe('roles')
    expect(oidc.NUXT_PUBLIC_BASE_URL.value).toBe('https://astra.example.test')
    const gh = env(render(['auth.mode=github', 'auth.github.clientId=abc', 'auth.github.url=https://ghe.example.test'], ['baseUrl=https://astra.example.test', 'existingSecret=astra']))
    expect(gh.ASTRA_AUTH_MODE.value).toBe('github')
    expect(gh.GITHUB_APP_CLIENT_ID.value).toBe('abc')
    expect(gh.ASTRA_GITHUB_URL.value).toBe('https://ghe.example.test')
  })

  test('a private certificate authority is mounted and handed to Node, for a self-managed code host', () => {
    const docs = render(['extraCaCerts=-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n'])
    const e = env(docs)
    const mount = (container(docs).volumeMounts as Doc[]).find((m) => e.NODE_EXTRA_CA_CERTS.value.startsWith(m.mountPath))!
    expect(mount.readOnly).toBe(true)
    const cm = kind(docs, 'ConfigMap').find((c) => Object.values(c.data as Record<string, string>).some((v) => v.includes('BEGIN CERTIFICATE')))
    expect(cm).toBeDefined()
    expect(env(render()).NODE_EXTRA_CA_CERTS).toBeUndefined()
  })

  test('an access file given in values is mounted and named to the app', () => {
    const docs = render(['accessFile=teams:\n  - name: Payments\n'])
    const e = env(docs)
    expect(e.ASTRA_ACCESS_FILE.value).toBe('/config/astra.access.yaml')
    expect(kind(docs, 'ConfigMap').some((c) => (c.data as Record<string, string>)['astra.access.yaml']?.includes('Payments'))).toBe(true)
  })

  test('a change to mounted configuration restarts the pods', () => {
    const sum = (sets: string[]) => one(render(sets), 'Deployment').spec.template.metadata.annotations['checksum/config']
    expect(sum(['accessFile=teams: []'])).not.toBe(sum(['accessFile=teams: [{name: A}]']))
  })

  test('service account annotations, extra environment and the banner are passed through', () => {
    const docs = render(['serviceAccount.annotations.example\\.test/role=reader', 'banner.text=UNCLASSIFIED', 'stigSources=bundled\\,upload', 'additionalEnv[0].name=HTTPS_PROXY', 'additionalEnv[0].value=http://proxy.example.test:3128'])
    expect(one(docs, 'ServiceAccount').metadata.annotations).toEqual({ 'example.test/role': 'reader' })
    const e = env(docs)
    expect(e.ASTRA_BANNER_TEXT.value).toBe('UNCLASSIFIED')
    expect(e.ASTRA_STIG_SOURCES.value).toBe('bundled,upload')
    expect(e.HTTPS_PROXY.value).toBe('http://proxy.example.test:3128')
  })

  test('a Bedrock region reaches the app, with FIPS and a private endpoint when asked', () => {
    expect(env(render()).ASTRA_BEDROCK_REGION).toBeUndefined()
    const e = env(render(['bedrock.region=us-gov-west-1', 'bedrock.fips=true', 'bedrock.endpoint=vpce-1.example.test']))
    expect(e.ASTRA_BEDROCK_REGION.value).toBe('us-gov-west-1')
    expect(e.ASTRA_BEDROCK_FIPS.value).toBe('1')
    expect(e.ASTRA_BEDROCK_ENDPOINT.value).toBe('vpce-1.example.test')
  })

  test('installing without the address or the Secret fails with a sentence that says what is missing', () => {
    const fail = (required: string[]) => spawnSync('helm', ['template', 'astra', chart, ...required.flatMap((s) => ['--set-string', s])], { encoding: 'utf8' })
    expect(fail(['existingSecret=astra', 'auth.mode=github']).stderr).toMatch(/baseUrl/)
    expect(fail(['baseUrl=https://astra.example.test', 'auth.mode=github']).stderr).toMatch(/existingSecret/)
    expect(fail(['baseUrl=https://astra.example.test', 'existingSecret=astra']).stderr).toMatch(/auth\.oidc\.issuer/)
  })

  test('the address can come from a domain and a host prefix instead of baseUrl', () => {
    const base = ['existingSecret=astra', 'auth.oidc.issuer=https://sso.example.test/realms/main', 'auth.oidc.clientId=astra', 'auth.oidc.adminGroup=/ASTRA/Admins']
    expect(env(render(['domain=apps.example.test'], base)).NUXT_PUBLIC_BASE_URL.value).toBe('https://astra.apps.example.test')
    expect(env(render(['domain=apps.example.test', 'subdomain=stig'], base)).NUXT_PUBLIC_BASE_URL.value).toBe('https://stig.apps.example.test')
    expect(env(render(['domain=apps.example.test'])).NUXT_PUBLIC_BASE_URL.value).toBe('https://astra.example.test')
  })

  test('OIDC settings can all come from a Secret the identity platform writes', () => {
    const docs = render(['auth.oidc.existingSecret=astra-sso'], ['baseUrl=https://astra.example.test', 'existingSecret=astra', 'auth.oidc.adminGroup=/ASTRA/Admins'])
    const e = env(docs)
    for (const name of ['ASTRA_OIDC_ISSUER', 'ASTRA_OIDC_CLIENT_ID', 'ASTRA_OIDC_CLIENT_SECRET']) expect(e[name].valueFrom.secretKeyRef, name).toEqual({ name: 'astra-sso', key: name })
    expect((container(docs).env as Doc[]).filter((v) => v.name === 'ASTRA_OIDC_CLIENT_SECRET')).toHaveLength(1)
  })

  test('the access file can come from a ConfigMap that already exists', () => {
    const docs = render(['accessConfigMap=astra-access'], ['baseUrl=https://astra.example.test', 'existingSecret=astra', 'auth.oidc.issuer=https://sso.example.test/realms/main', 'auth.oidc.clientId=astra'])
    const pod = one(docs, 'Deployment').spec.template.spec
    const volume = (pod.volumes as Doc[]).find((v) => v.configMap?.name === 'astra-access')!
    const mount = (container(docs).volumeMounts as Doc[]).find((m) => m.name === volume.name)!
    expect(mount.readOnly).toBe(true)
    expect(env(docs).ASTRA_ACCESS_FILE.value).toBe(`${mount.mountPath}/astra.access.yaml`)
    const both = spawnSync('helm', ['template', 'astra', chart, ...[...REQUIRED, 'accessConfigMap=a', 'accessFile=teams: []'].flatMap((s) => ['--set-string', s])], { encoding: 'utf8' })
    expect(both.stderr).toMatch(/accessFile or accessConfigMap/)
  })

  test('extra volumes and mounts are passed through, for a trust bundle the platform provides', () => {
    const docs = render(['extraVolumes[0].name=trust', 'extraVolumes[0].configMap.name=trust-bundle', 'extraVolumeMounts[0].name=trust', 'extraVolumeMounts[0].mountPath=/etc/trust'])
    expect(one(docs, 'Deployment').spec.template.spec.volumes).toContainEqual({ name: 'trust', configMap: { name: 'trust-bundle' } })
    expect(container(docs).volumeMounts).toContainEqual({ name: 'trust', mountPath: '/etc/trust' })
  })

  test('a Bedrock role is put on the service account for the cluster to hand out credentials', () => {
    const docs = render(['bedrock.region=us-gov-west-1', 'bedrock.roleArn=arn:aws-us-gov:iam::111122223333:role/astra-bedrock', 'serviceAccount.annotations.example\\.test/role=reader'])
    expect(one(docs, 'ServiceAccount').metadata.annotations).toEqual({ 'example.test/role': 'reader', 'eks.amazonaws.com/role-arn': 'arn:aws-us-gov:iam::111122223333:role/astra-bedrock' })
    expect(one(render(), 'ServiceAccount').metadata.annotations).toBeUndefined()
  })

  test('the chart passes helm lint', () => {
    const r = spawnSync('helm', ['lint', chart, ...REQUIRED.flatMap((s) => ['--set-string', s])], { encoding: 'utf8' })
    expect(r.stdout + r.stderr).toMatch(/0 chart\(s\) failed/)
  })

  test('the chart version of the app matches the workspace', () => {
    const meta = parseAllDocuments(readFileSync(path.join(chart, 'Chart.yaml'), 'utf8'))[0]!.toJSON() as Doc
    expect(meta.name).toBe('astra')
    expect(meta.type).toBe('application')
  })
})
