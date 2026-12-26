import { assert, test } from 'orca/testing'
import { gitlab } from './gitlab'
import type { Ctx } from './types'

const TOKEN = 'glpat-secret-xyz'
const conn = { id: 'gl', platform: 'gitlab', name: 'GitLab', baseUrl: 'https://gitlab.example.com', roles: ['tickets', 'mrs'] as any, scope: ['acme'], team: ['bob'] }
type Call = { url: string; method: string; headers: any; body?: string }
const ctx = (handler: (c: Call) => { status?: number; json: any }) => {
  const calls: Call[] = []
  const fetch = (async (url: string, init: any = {}) => {
    const c = { url, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body }
    calls.push(c)
    const r = handler(c)
    return { ok: (r.status ?? 200) < 300, status: r.status ?? 200, json: async () => r.json }
  }) as any
  return { c: { conn, token: TOKEN, fetch } as Ctx, calls }
}

const mr = (o: any) => ({
  iid: '1', title: 't', webUrl: 'https://gitlab.example.com/acme/api/-/merge_requests/1', draft: false, sourceBranch: 'b',
  approved: false, approvalsLeft: 0, conflicts: false, mergeStatusEnum: 'CAN_BE_MERGED', resolvableDiscussionsCount: 0, resolvedDiscussionsCount: 0,
  author: { username: 'me' }, project: { fullPath: 'acme/api' }, approvedBy: { nodes: [] }, headPipeline: null, ...o
})
const GQL = {
  data: {
    currentUser: { username: 'me', authoredMergeRequests: { nodes: [
      mr({ iid: '1', draft: true, headPipeline: { status: 'RUNNING', stages: { nodes: [{ name: 'build', status: 'SUCCESS' }, { name: 'test', status: 'RUNNING' }, { name: 'deploy', status: 'CREATED' }, { name: 'lint', status: 'FAILED' }] } } }),
      mr({ iid: '2', mergeStatusEnum: 'CANNOT_BE_MERGED_RECHECK', resolvableDiscussionsCount: 5, resolvedDiscussionsCount: 3, approvalsLeft: 1 }),
      mr({ iid: '3', approved: true, approvalsLeft: 1, approvedBy: { nodes: [{ username: 'me' }] }, project: { fullPath: 'acme/sub/web' } })
    ] } },
    g0: { mergeRequests: { nodes: [mr({ iid: '9', author: { username: 'bob' } })] } }
  }
}

test('gitlab.listOpen : mapping des MR (brouillon, conflit paresseux, discussions, approbations)', async () => {
  const { c, calls } = ctx(() => ({ json: GQL }))
  const r = await gitlab.mrs!.listOpen(c, ['bob'])
  assert.equal(calls.length, 2) // currentUser, puis l'équipe
  assert.equal(calls[0].url, 'https://gitlab.example.com/api/graphql')
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].headers['PRIVATE-TOKEN'], TOKEN)
  const query = JSON.parse(calls[1].body!).query
  assert.ok(query.includes('group(fullPath: "acme")') && query.includes('authorUsername: "bob"'))
  assert.equal(r.me, 'me')
  const [a, b, d] = r.mine
  assert.equal(a.draft, true)
  assert.deepEqual(a.stages.map((s) => s.s), ['s', 'w', 'n', 'f'])
  assert.equal(a.ref, 'acme/api!1'); assert.equal(a.repo, 'api'); assert.equal(a.platform, 'gitlab'); assert.equal(a.ticket, null)
  assert.deepEqual(b.stages, []) // pas de pipeline
  assert.equal(b.conflict, true); assert.equal(b.threads, 2); assert.equal(b.missing, 1)
  assert.equal(d.missing, 0); assert.equal(d.approvedByMe, true); assert.equal(d.repo, 'sub/web')
  assert.equal(r.team.length, 1); assert.equal(r.team[0].author, 'bob')
})

test('gitlab.listOpen : page vide', async () => {
  const { c } = ctx(() => ({ json: { data: { currentUser: { username: 'me', authoredMergeRequests: { nodes: [] } } } } }))
  assert.deepEqual(await gitlab.mrs!.listOpen(c, []), { me: 'me', mine: [], team: [] })
})

test('gitlab : 401 et erreurs GraphQL sans fuite du token', async () => {
  const { c } = ctx(() => ({ status: 401, json: {} }))
  for (const p of [gitlab.mrs!.whoami(c), gitlab.mrs!.listOpen(c, []), gitlab.tickets!.listMine(c)]) {
    const e: any = await p.then(() => null, (x) => x)
    assert.ok(e && /401/.test(e.message) && !e.message.includes(TOKEN) && !/PRIVATE/.test(e.message))
  }
  const g = ctx(() => ({ json: { errors: [{ message: 'boom' }] } }))
  const e: any = await gitlab.mrs!.listOpen(g.c, []).then(() => null, (x) => x)
  assert.ok(e && /GraphQL/.test(e.message) && !e.message.includes(TOKEN))
  const n = { conn, token: TOKEN, fetch: (async () => { throw new Error(`down ${TOKEN}`) }) as any }
  const e2: any = await gitlab.mrs!.whoami(n).then(() => null, (x) => x)
  assert.ok(!e2.message.includes(TOKEN))
})

test('gitlab.searchClosed : MR mergées et fermées seulement', async () => {
  const node = (o: any) => ({ iid: '4', title: 'PROJ', webUrl: 'u', sourceBranch: 'b', state: 'merged', mergedAt: '2026-11-02T10:00:00Z', closedAt: null, author: { username: 'me' }, project: { fullPath: 'acme/api' }, ...o })
  const { c, calls } = ctx(() => ({ json: { data: { g0: { mergeRequests: { nodes: [node({}), node({ iid: '5', state: 'closed', mergedAt: null, closedAt: '2026-10-01T00:00:00Z' }), node({ iid: '6', state: 'opened' })] } } } } }))
  const r = await gitlab.mrs!.searchClosed(c, 'acme/api#1')
  assert.ok(JSON.parse(calls[0].body!).query.includes('MERGED_AT_DESC'))
  assert.deepEqual(r.map((m) => [m.id, m.state, m.at, m.repo]), [[4, 'merged', '2026-11-02', 'api'], [5, 'closed', '2026-10-01', 'api']])
})

const issue = (o: any) => ({ iid: 12, title: 'Faire X', web_url: 'https://gitlab.example.com/acme/api/-/issues/12', state: 'opened', labels: [], references: { full: 'acme/api#12' }, ...o })

test('gitlab tickets : listMine, statut par label, repli web_url, périmètre', async () => {
  const { c, calls } = ctx(() => ({ json: [
    issue({ labels: ['status::En review'] }),
    issue({ iid: 13, references: undefined, web_url: 'https://gitlab.example.com/acme/web/-/issues/13' }),
    issue({ iid: 14, references: { full: 'autre/projet#14' } })
  ] }))
  const t = await gitlab.tickets!.listMine(c)
  assert.equal(calls[0].url, 'https://gitlab.example.com/api/v4/issues?scope=assigned_to_me&state=opened&per_page=100')
  assert.equal(calls[0].method, 'GET'); assert.equal(calls[0].headers['PRIVATE-TOKEN'], TOKEN)
  assert.deepEqual(t.map((x) => [x.key, x.status, x.cat, x.source]), [['acme/api#12', 'En review', 'In Progress', 'gl'], ['acme/web#13', 'Ouvert', 'In Progress', 'gl']])
  assert.equal(t[0].url, 'https://gitlab.example.com/acme/api/-/issues/12')
  const closed = ctx(() => ({ json: [issue({ state: 'closed' })] }))
  assert.deepEqual((await gitlab.tickets!.listMine(closed.c)).map((x) => [x.status, x.cat]), [['Fermé', 'Done']])
  assert.deepEqual(await gitlab.tickets!.listMine(ctx(() => ({ json: [] })).c), [])
})

test('gitlab tickets : getByKeys (404 ignoré) et linkedMrs ouvertes, mergées, fermées', async () => {
  const g = ctx((c) => c.url.includes('/issues/99') ? { status: 404, json: {} } : { json: issue({}) })
  const t = await gitlab.tickets!.getByKeys(g.c, ['acme/api#12', 'acme/api#99', 'invalide'])
  assert.deepEqual(t.map((x) => x.key), ['acme/api#12'])
  assert.ok(g.calls.some((c) => c.url === 'https://gitlab.example.com/api/v4/projects/acme%2Fapi/issues/12'))

  const l = ctx(() => ({ json: [
    { iid: 1, state: 'opened', web_url: 'https://gitlab.example.com/acme/api/-/merge_requests/1' },
    { iid: 2, state: 'merged', web_url: 'https://gitlab.example.com/acme/api/-/merge_requests/2', title: 'm', author: { username: 'me' }, source_branch: 'b2', merged_at: '2026-11-03T08:00:00Z', references: { full: 'acme/api!2' } },
    { iid: 3, state: 'closed', web_url: 'https://gitlab.example.com/acme/api/-/merge_requests/3', title: 'c', author: { username: 'me' }, source_branch: 'b3', closed_at: '2026-10-05T08:00:00Z' }
  ] }))
  const r = await gitlab.tickets!.linkedMrs!(l.c, t[0])
  assert.ok(l.calls[0].url.endsWith('/projects/acme%2Fapi/issues/12/related_merge_requests'))
  assert.deepEqual(r.map((m) => m.state), ['opened', 'merged', 'closed'])
  assert.equal(r[0].closed, undefined)
  assert.deepEqual(r[1].closed, { ref: 'acme/api!2', repo: 'api', id: 2, url: 'https://gitlab.example.com/acme/api/-/merge_requests/2', title: 'm', author: 'me', branch: 'b2', state: 'merged', at: '2026-11-03' })
  assert.equal(r[2].closed!.at, '2026-10-05')
})

test('gitlab.whoami', async () => {
  const { c, calls } = ctx(() => ({ json: { username: 'me' } }))
  assert.equal(await gitlab.tickets!.whoami(c), 'me')
  assert.equal(calls[0].url, 'https://gitlab.example.com/api/v4/user')
})

const withScope = (c: Ctx, scope: string[]): Ctx => ({ ...c, conn: { ...c.conn, scope } })
const aliasCount = (q: string) => (q.match(/\b[gp]\d+: (group|project)\(/g) ?? []).length
const gqlBody = (c: { body?: string }) => JSON.parse(c.body!).query as string

test('gitlab.listOpen : multi-périmètre, groupe et projet, doublons fusionnés, lots de 4 alias max', async () => {
  const dup = mr({ iid: '9', author: { username: 'bob' } })
  const { c, calls } = ctx((call) => {
    const q = gqlBody(call)
    return { json: { data: {
      ...(q.includes('currentUser') ? { currentUser: { username: 'me', authoredMergeRequests: { nodes: [] } } } : {}),
      g0: { mergeRequests: { nodes: [dup] } },
      p0: { mergeRequests: { nodes: [dup, mr({ iid: '10', author: { username: 'bob' }, project: { fullPath: 'autre/proj' } })] } },
      g1: null
    } } }
  })
  const r = await gitlab.mrs!.listOpen(withScope(c, ['acme', 'autre/proj']), ['bob'])
  const q = gqlBody(calls[1]) // calls[0] = currentUser
  for (const s of ['group(fullPath: "acme")', 'project(fullPath: "acme")', 'group(fullPath: "autre/proj")', 'project(fullPath: "autre/proj")']) assert.ok(q.includes(s), s)
  assert.deepEqual(r.team.map((m) => m.ref).sort(), ['acme/api!9', 'autre/proj!10']) // doublon supprimé
  assert.equal(r.team.find((m) => m.id === 10)!.repo, 'autre/proj')

  // 8 paires (4 auteurs x 2 éléments) : 4 requêtes d'équipe + 1 currentUser, jamais plus de 4 alias par requête
  const many = ctx(() => ({ json: { data: { currentUser: { username: 'me', authoredMergeRequests: { nodes: [] } } } } }))
  await gitlab.mrs!.listOpen(withScope(many.c, ['a', 'b']), ['w', 'x', 'y', 'z'])
  assert.equal(many.calls.length, 5)
  assert.equal(many.calls.filter((k) => gqlBody(k).includes('currentUser')).length, 1)
  assert.ok(!many.calls.some((k) => gqlBody(k).includes('currentUser') && /\b[gp]\d+:/.test(gqlBody(k))))
  for (const k of many.calls) assert.ok(aliasCount(gqlBody(k)) <= 4, gqlBody(k))
})

test('gitlab.searchClosed : multi-périmètre, doublons fusionnés, 10 au plus, tri par date', async () => {
  const node = (iid: string, at: string, path = 'acme/api') => ({ iid, title: 'PROJ', webUrl: 'u', sourceBranch: 'b', state: 'merged', mergedAt: `${at}T10:00:00Z`, author: { username: 'me' }, project: { fullPath: path } })
  const { c, calls } = ctx(() => ({ json: { data: {
    g0: { mergeRequests: { nodes: [node('1', '2026-10-01')] } },
    p0: null,
    g1: null,
    p1: { mergeRequests: { nodes: [node('1', '2026-10-01'), node('2', '2026-11-01', 'autre/proj')] } }
  } } }))
  const r = await gitlab.mrs!.searchClosed(withScope(c, ['acme', 'autre/proj']), 'PROJ')
  assert.equal(calls.length, 1)
  assert.ok(gqlBody(calls[0]).includes('project(fullPath: "autre/proj")'))
  assert.deepEqual(r.map((m) => m.ref), ['autre/proj!2', 'acme/api!1'])
  assert.deepEqual(await gitlab.mrs!.searchClosed(withScope(c, []), 'PROJ'), [])
  // 5 éléments : 3 requêtes, jamais plus de 4 alias chacune
  const many = ctx(() => ({ json: { data: {} } }))
  await gitlab.mrs!.searchClosed(withScope(many.c, ['a', 'b', 'c', 'd', 'e']), 'PROJ')
  assert.equal(many.calls.length, 3)
  for (const k of many.calls) assert.ok(aliasCount(gqlBody(k)) <= 4, gqlBody(k))
})

test('gitlab.search scope : groupes puis projets, 8 au plus, truncated', async () => {
  const { c, calls } = ctx((call) => call.url.includes('/groups?')
    ? { json: [{ full_path: 'acme/platform', description: 'Outils\nd\'équipe' }] }
    : { json: Array.from({ length: 5 }, (_, i) => ({ path_with_namespace: `acme/platform-${i}`, description: i ? '' : 'Doc' })) })
  const r = await gitlab.search!(c, 'scope', 'plat')
  assert.ok(calls[0].url.startsWith('https://gitlab.example.com/api/v4/groups?search=plat&all_available=true&per_page=5'))
  assert.ok(calls[1].url.includes('/api/v4/projects?search=plat&search_namespaces=true&membership=true&simple=true&per_page=5'))
  assert.equal(calls[0].headers['PRIVATE-TOKEN'], TOKEN)
  assert.deepEqual(r.items[0], { value: 'acme/platform', label: 'acme/platform', hint: 'Groupe · Outils d\'équipe' })
  assert.deepEqual(r.items[1], { value: 'acme/platform-0', label: 'acme/platform-0', hint: 'Projet · Doc' })
  assert.equal(r.items[2].hint, 'Projet')
  assert.equal(r.items.length, 6); assert.equal(r.truncated, true) // projets : page pleine
  const small = ctx(() => ({ json: [] }))
  assert.deepEqual(await gitlab.search!(small.c, 'scope', 'zz'), { items: [], truncated: false })
  const big = ctx(() => ({ json: Array.from({ length: 5 }, (_, i) => ({ full_path: `g${i}`, path_with_namespace: `p${i}` })) }))
  assert.equal((await gitlab.search!(big.c, 'scope', 'zz')).items.length, 8)
})

test('gitlab.search person : sans périmètre, puis membres de tous les éléments (repli projet sur 404)', async () => {
  const none = ctx(() => ({ json: [{ username: 'alice', name: 'Alice D.' }] }))
  const r0 = await gitlab.search!(withScope(none.c, []), 'person', 'ali')
  assert.equal(none.calls[0].url, 'https://gitlab.example.com/api/v4/users?search=ali&active=true&per_page=8')
  assert.deepEqual(r0, { items: [{ value: 'alice', label: 'alice', hint: 'Alice D.' }], truncated: false })

  const { c, calls } = ctx((call) => call.url.includes('/groups/acme/members/all') ? { json: [{ username: 'alice', name: 'A' }] }
    : call.url.includes('/groups/autre%2Fproj/') ? { status: 404, json: {} }
      : { json: [{ username: 'alice', name: 'A' }, { username: 'bob', name: 'B' }] })
  const r = await gitlab.search!(withScope(c, ['acme', 'autre/proj']), 'person', 'a')
  assert.ok(calls.some((k) => k.url === 'https://gitlab.example.com/api/v4/projects/autre%2Fproj/members/all?query=a&per_page=8'))
  assert.deepEqual(r.items.map((i) => i.value), ['alice', 'bob'])
})

test('gitlab.search : 401, 403, réseau sans fuite du token', async () => {
  for (const status of [401, 403]) {
    const e: any = await gitlab.search!(ctx(() => ({ status, json: {} })).c, 'scope', 'ab').then(() => null, (x) => x)
    assert.ok(e.message.includes(`(${status})`) && !e.message.includes(TOKEN))
  }
  const n = { conn, token: TOKEN, fetch: (async () => { throw new Error(`down ${TOKEN}`) }) as any }
  const e: any = await gitlab.search!(n, 'person', 'ab').then(() => null, (x) => x)
  assert.ok(/réseau/.test(e.message) && !e.message.includes(TOKEN))
})
