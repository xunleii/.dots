import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { PLATFORMS, slugify, validateConnection } from './platforms.js'
import { registerConfig } from './config'

const gl = { platform: 'gitlab', name: 'GitLab Perso', roles: ['tickets', 'mrs'], scope: ['acme/api'] }
const errFields = (r: any) => r.errors.map((e: any) => e.field)
const bad = (input: any, field: string, existing: any[] = [], tok = true) => {
  const r: any = validateConnection(input, existing, tok)
  assert.equal(r.ok, false); assert.ok(errFields(r).includes(field), `${field} attendu : ${JSON.stringify(r.errors)}`)
}

test('validateConnection : refus, un cas par règle', () => {
  bad({ ...gl, platform: 'svn' }, 'platform')
  bad({ ...gl, baseUrl: 'http://gitlab.example.com' }, 'baseUrl')
  bad({ ...gl, baseUrl: 'https://gitlab.example.com/sub' }, 'baseUrl')
  bad({ ...gl, roles: [] }, 'roles')
  bad({ ...gl, platform: 'jira', baseUrl: 'https://acme.atlassian.net', email: 'a@b.c', roles: ['tickets', 'mrs'] }, 'roles')
  bad({ platform: 'jira', name: 'J', baseUrl: 'https://acme.atlassian.net', roles: ['tickets'] }, 'email')
  bad({ ...gl, email: 'a@b.c' }, 'email')
  bad({ platform: 'github', name: 'GH', roles: ['mrs'], scope: [] }, 'scope')
  bad({ ...gl, scope: [], team: ['bob'] }, 'scope')
  bad(gl, 'token', [], false)
  bad({ ...gl, id: 'gitlab-perso', baseUrl: 'https://autre.example.com' }, 'token',
    [{ id: 'gitlab-perso', name: 'GitLab Perso', baseUrl: 'https://gitlab.com' }], false)
  bad(gl, 'name', [{ id: 'x', name: 'gitlab perso', baseUrl: 'https://gitlab.com' }])
})

test('validateConnection : acceptation et normalisation', () => {
  const r: any = validateConnection({ ...gl, baseUrl: 'https://gitlab.example.com/', team: [' bob ', ''] }, [], true)
  assert.equal(r.ok, true)
  assert.deepEqual(r.value, { id: 'gitlab-perso', platform: 'gitlab', name: 'GitLab Perso', baseUrl: 'https://gitlab.example.com', roles: ['tickets', 'mrs'], scope: ['acme/api'], team: ['bob'] })
  assert.equal((validateConnection({ ...gl, baseUrl: 'http://localhost:8080' }, [], true) as any).ok, true)
  assert.equal((validateConnection({ ...gl, scope: [] }, [], true) as any).value.baseUrl, 'https://gitlab.com')
  // modification sans token, même hôte : permis
  const prev = [{ id: 'gitlab-perso', name: 'GitLab Perso', baseUrl: 'https://gitlab.com' }]
  assert.equal((validateConnection({ ...gl, id: 'gitlab-perso' }, prev, false) as any).ok, true)
  assert.equal(slugify('Mon Équipe GitLab !'), 'mon-equipe-gitlab')
})

test('tokenUrl : les trois URL du brief', () => {
  assert.equal(PLATFORMS.gitlab.tokenUrl('https://gitlab.example.com'), 'https://gitlab.example.com/-/user_settings/personal_access_tokens?name=Orca+-+Issue+%26+PR&scopes=read_api')
  assert.equal(PLATFORMS.github.tokenUrl('https://github.com'), 'https://github.com/settings/personal-access-tokens/new?name=Orca+-+Issue+%26+PR')
  assert.equal(PLATFORMS.jira.tokenUrl(''), 'https://id.atlassian.com/manage-profile/security/api-tokens')
})

const SECRET = 'tok-secret-123'
const fake = (whoami: () => Promise<string>) => ({ gitlab: { tickets: { whoami, listMine: async () => [], getByKeys: async () => [] } } }) as any
const mount = (host: any, adapters: any = {}) =>
  mountWorker({ default: (o: any) => registerConfig(o, adapters, (async () => { throw new Error('réseau interdit') }) as any) }, { host })
const strict = (x: unknown) => assert.deepEqual(JSON.parse(JSON.stringify(x)), x)

test('save / get / remove : le token reste dans les secrets', async () => {
  const host = mockHost({})
  const w = await mount(host)
  const saved: any = await w.request('config.save', { connection: gl, token: SECRET })
  const got: any = await w.request('config.get')
  for (const x of [saved, got]) { assert.ok(!JSON.stringify(x).includes(SECRET)); strict(x) }
  assert.equal(got.connections[0].id, 'gitlab-perso'); assert.equal(got.connections[0].hasToken, true)
  assert.equal(host.data().secrets['token.gitlab-perso'], SECRET)
  assert.ok(!JSON.stringify(host.data().storage).includes(SECRET))
  // modification sans token : le secret est conservé
  await w.request('config.save', { connection: { ...gl, id: 'gitlab-perso', team: ['bob'] } })
  assert.equal(host.data().secrets['token.gitlab-perso'], SECRET)
  const removed: any = await w.request('config.remove', { id: 'gitlab-perso' })
  assert.deepEqual(removed.connections, [])
  assert.equal(host.data().secrets['token.gitlab-perso'], undefined)
  await w.deactivate()
})

test('refus : validation, changement d\'hôte sans token, protection indisponible', async () => {
  const host = mockHost({})
  const w = await mount(host)
  await assert.rejects(w.request('config.save', { connection: gl }), (e: any) => e.code === 'invalid_params')
  await w.request('config.save', { connection: gl, token: SECRET })
  await assert.rejects(w.request('config.save', { connection: { ...gl, id: 'gitlab-perso', baseUrl: 'https://autre.example.com' } }), (e: any) => e.code === 'invalid_params')
  await w.deactivate()

  const h2 = mockHost({ results: { 'secrets.protection': { status: 'unavailable' } } })
  const w2 = await mount(h2)
  await assert.rejects(w2.request('config.save', { connection: gl, token: SECRET }), /Stockage sécurisé indisponible/)
  assert.deepEqual(h2.data().storage, {}); assert.deepEqual(h2.data().secrets, {})
  await w2.deactivate()
})

test('config.test : succès et échec sans secret', async () => {
  const host = mockHost({})
  const w = await mount(host, fake(async () => 'alice'))
  await w.request('config.save', { connection: gl, token: SECRET })
  const ok: any = await w.request('config.test', { id: 'gitlab-perso' })
  assert.deepEqual(ok, { ok: true, user: 'alice' })
  await w.deactivate()

  const w2 = await mount(mockHost({}), fake(async () => { throw new Error(`401 avec ${SECRET}`) }))
  const ko: any = await w2.request('config.test', { connection: gl, token: SECRET })
  assert.equal(ko.ok, false); assert.ok(!JSON.stringify(ko).includes(SECRET)); strict(ko)
  await w2.deactivate()
})

// --- config.search ---
const gh = { platform: 'github', name: 'GH', roles: ['mrs'], scope: [] as string[] }
const searchAdapters = (search: (c: any, kind: string, q: string) => Promise<any>) => ({ gitlab: { search }, github: { search }, jira: { search } }) as any
const ok1 = async () => ({ items: [{ value: 'acme', label: 'acme' }], truncated: false })

test('config.search : sortie, token de repli, brouillon GitHub + MR sans périmètre accepté', async () => {
  const seen: any[] = []
  const host = mockHost({})
  const w = await mount(host, searchAdapters(async (c, kind, q) => { seen.push({ token: c.token, scope: c.conn.scope, kind, q }); return ok1() }))
  // token du panneau
  const a: any = await w.request('config.search', { kind: 'scope', connection: gh, token: ' tok-panneau ', query: ' ac ' })
  assert.deepEqual(a, { ok: true, items: [{ value: 'acme', label: 'acme' }], truncated: false }); strict(a)
  assert.deepEqual(seen[0], { token: 'tok-panneau', scope: [], kind: 'scope', q: 'ac' })
  // sans token ni secret : auth
  const b: any = await w.request('config.search', { kind: 'scope', connection: gl, query: 'ac' })
  assert.deepEqual(b, { ok: false, reason: 'auth', message: 'Aucun token enregistré pour cette connexion.' })
  // repli sur token.<id>
  await w.request('config.save', { connection: gl, token: SECRET })
  await w.request('config.search', { kind: 'person', connection: { ...gl, id: 'gitlab-perso' }, query: 'al' })
  assert.equal(seen[1].token, SECRET); assert.deepEqual(seen[1].scope, ['acme/api'])
  await w.deactivate()
})

test('config.search : invalid_params', async () => {
  const w = await mount(mockHost({}), searchAdapters(ok1))
  const refuse = (input: any) => assert.rejects(w.request('config.search', { token: 't', ...input }), (e: any) => e.code === 'invalid_params')
  await refuse({ kind: 'scope', connection: gl, query: '' })
  await refuse({ kind: 'scope', connection: gl, query: '   ' })
  await refuse({ kind: 'scope', connection: gl, query: 'x'.repeat(101) })
  await refuse({ kind: 'scope', connection: gl, query: 'a' }) // 2 caractères minimum hors Jira
  await refuse({ kind: 'autre', connection: gl, query: 'ab' })
  await refuse({ kind: 'scope', connection: { ...gl, platform: 'svn' }, query: 'ab' })
  await refuse({ kind: 'scope', connection: { ...gl, baseUrl: 'http://gitlab.example.com' }, query: 'ab' })
  await refuse({ kind: 'scope', connection: { ...gl, roles: [] }, query: 'ab' })
  const j: any = await w.request('config.search', { kind: 'scope', connection: { platform: 'jira', name: 'J', baseUrl: 'https://acme.atlassian.net', roles: ['tickets'], email: 'a@b.c' }, token: 't', query: 'p' })
  assert.equal(j.ok, true) // Jira : 1 caractère suffit
  await w.deactivate()
})

test('config.search : 401 -> auth, 403 -> forbidden, réseau -> network, reste -> other, token jamais renvoyé', async () => {
  const run = async (msg: string) => {
    const w = await mount(mockHost({}), searchAdapters(async () => { throw new Error(`${msg} ${SECRET}`) }))
    const r: any = await w.request('config.search', { kind: 'scope', connection: gl, token: SECRET, query: 'ab' })
    await w.deactivate()
    assert.ok(!JSON.stringify(r).includes(SECRET)); strict(r)
    return r.reason
  }
  assert.equal(await run('GitLab : token refusé (401)'), 'auth')
  assert.equal(await run('GitLab : accès refusé (403)'), 'forbidden')
  assert.equal(await run('GitHub : limite de débit atteinte'), 'forbidden')
  assert.equal(await run('GitLab : réseau indisponible'), 'network')
  assert.equal(await run('GitLab : erreur HTTP 500'), 'other')
})
