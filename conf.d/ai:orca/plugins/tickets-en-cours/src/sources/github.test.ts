import { assert, test } from 'orca/testing'
import { github } from './github'
import type { Ctx } from './types'

const TOKEN = 'ghp_secret_token_value'
const conn = { id: 'gh', platform: 'github', name: 'GH', baseUrl: 'https://github.com', roles: ['tickets', 'mrs'] as any, scope: ['acme'], team: ['bob'] }
type Call = { url: string; method: string; auth: string; body?: string }
const json = (b: any, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers })

function ctx(route: (url: string, body?: string) => Response, over: any = {}) {
  const calls: Call[] = []
  const fetch = (async (url: string, init: any = {}) => {
    calls.push({ url, method: init.method ?? 'GET', auth: init.headers?.Authorization, body: init.body })
    return route(url, init.body)
  }) as any
  const c: Ctx = { conn: { ...conn, ...over }, token: TOKEN, fetch }
  return { c, calls }
}

const check = (name: string, status: string, conclusion: string | null = null) => ({ __typename: 'CheckRun', name, status, conclusion })
const pr = (over: any) => ({
  number: 7, title: 'Ajoute X', url: 'https://github.com/acme/api/pull/7', isDraft: false, headRefName: 'feat/x',
  author: { login: 'alice' }, repository: { name: 'api', nameWithOwner: 'acme/api' }, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
  reviewDecision: 'APPROVED', reviewThreads: { nodes: [] }, latestOpinionatedReviews: { nodes: [] },
  commits: { nodes: [] }, closingIssuesReferences: { nodes: [] }, ...over
})
const withChecks = (nodes: any[]) => ({ nodes: [{ commit: { statusCheckRollup: { contexts: { nodes } } } }] })

test('listOpen : brouillon, conflit, fils, revues, issue fermée', async () => {
  const prs = [
    pr({ number: 1, isDraft: true, mergeStateStatus: 'DIRTY', reviewDecision: 'REVIEW_REQUIRED', reviewThreads: { nodes: [{ isResolved: false }, { isResolved: false }, { isResolved: true }] } }),
    pr({ number: 2, mergeable: 'CONFLICTING', reviewDecision: null }),
    pr({ number: 3, mergeStateStatus: 'UNKNOWN', mergeable: 'UNKNOWN', latestOpinionatedReviews: { nodes: [{ state: 'APPROVED', author: { login: 'me' } }] }, reviewDecision: null,
      closingIssuesReferences: { nodes: [{ number: 42, repository: { nameWithOwner: 'acme/api' } }] } }),
    pr({ number: 4, reviewDecision: 'CHANGES_REQUESTED' })
  ]
  const { c, calls } = ctx((url, body) => {
    if (url.endsWith('/user')) return json({ login: 'me' })
    if (url.includes('/search/issues')) {
      const q = decodeURIComponent(url.split('q=')[1])
      if (q.includes('author:@me')) return json({ items: [1, 2, 3].map((n) => ({ number: n, repository_url: 'https://api.github.com/repos/acme/api' })) })
      assert.ok(q.includes('author:bob') && q.includes('org:acme'), q)
      return json({ items: [{ number: 4, repository_url: 'https://api.github.com/repos/acme/api' }] })
    }
    assert.ok(url.endsWith('/graphql'))
    const b = JSON.parse(body!).query as string
    const d: any = {}
    ;[...b.matchAll(/p(\d+): repository\(owner:"acme", name:"api"\) \{ pullRequest\(number:(\d+)/g)].forEach((m) => { d[`p${m[1]}`] = { pullRequest: prs.find((p) => p.number === Number(m[2])) } })
    return json({ data: d })
  })
  const r = await github.mrs!.listOpen(c, ['bob'])
  assert.equal(r.me, 'me')
  const [a, b, d, e] = [...r.mine, ...r.team]
  assert.deepEqual([a.draft, a.conflict, a.threads, a.missing, a.approvedByMe], [true, true, 2, 1, false])
  assert.equal(b.conflict, true); assert.equal(b.missing, 1) // pas de règle, pas de revue approuvée
  assert.deepEqual([d.conflict, d.missing, d.approvedByMe, d.ticket], [false, 0, true, 'acme/api#42'])
  assert.deepEqual([e.missing, e.author, e.platform, e.repo, e.ref, e.ticket], [1, 'alice', 'github', 'api', '#4', null])
  assert.equal(r.mine.length, 3); assert.equal(r.team.length, 1)
  assert.ok(calls.every((x) => x.auth === `Bearer ${TOKEN}`))
  assert.ok(calls.some((x) => x.method === 'POST' && x.url === 'https://api.github.com/graphql'))
})

test('stages : mêlés, dédoublonnés, plafond de 12, vide', async () => {
  const many = Array.from({ length: 14 }, (_, i) => check(`ok${i}`, 'COMPLETED', 'SUCCESS'))
  const nodes = [...many, check('build', 'COMPLETED', 'SUCCESS'), check('build', 'COMPLETED', 'FAILURE'), check('lint', 'IN_PROGRESS'),
    { __typename: 'StatusContext', context: 'ci/legacy', state: 'ERROR' }, check('odd', 'COMPLETED', 'STALE')]
  const prs = [pr({ number: 1, commits: withChecks(nodes) }), pr({ number: 2 })]
  const { c } = ctx((url, body) => {
    if (url.endsWith('/user')) return json({ login: 'me' })
    if (url.includes('/search/issues')) return json({ items: [1, 2].map((n) => ({ number: n, repository_url: 'https://api.github.com/repos/acme/api' })) })
    return json({ data: { p0: { pullRequest: prs[0] }, p1: { pullRequest: prs[1] } } })
  })
  const { mine } = await github.mrs!.listOpen(c, [])
  const s = mine[0].stages
  assert.equal(s.length, 12)
  assert.deepEqual(s.slice(0, 3).map((x) => x.s), ['f', 'f', 'w'])
  assert.equal(s.filter((x) => x.name === 'build').length, 1)
  assert.equal(s.find((x) => x.name === 'build')!.s, 'f')
  assert.deepEqual(mine[1].stages, [])
})

test('listMine : écarte les PR, applique le périmètre, statut Ouvert', async () => {
  const issue = (n: number, full: string, extra: any = {}) => ({ number: n, title: `T${n}`, html_url: `https://github.com/${full}/issues/${n}`, state: 'open', repository: { full_name: full }, ...extra })
  const { c, calls } = ctx(() => json([issue(42, 'acme/api'), issue(43, 'acme/api', { pull_request: {} }), issue(5, 'autre/x')]))
  const t = await github.tickets!.listMine(c)
  assert.equal(t.length, 1)
  assert.deepEqual([t[0].key, t[0].status, t[0].cat, t[0].source, t[0].url, t[0].epic], ['acme/api#42', 'Ouvert', 'In Progress', 'gh', 'https://github.com/acme/api/issues/42', null])
  assert.equal(calls[0].url, 'https://api.github.com/issues?filter=assigned&state=open&per_page=100')
})

test('getByKeys : 404 ignoré, fermé -> Fermé', async () => {
  const { c, calls } = ctx((url) => url.endsWith('/issues/1') ? json({ number: 1, title: 'A', html_url: 'u', state: 'closed' }) : json({}, 404))
  const t = await github.tickets!.getByKeys(c, ['acme/api#1', 'acme/api#2', 'PROJ-123'])
  assert.deepEqual(t.map((x) => [x.key, x.status, x.cat]), [['acme/api#1', 'Fermé', 'Done']])
  assert.equal(calls.length, 2)
})

test('linkedMrs : ouverte, mergée, fermée', async () => {
  const n = (number: number, state: string, extra: any = {}) => ({ number, title: `PR${number}`, url: `https://github.com/acme/api/pull/${number}`, state, headRefName: `b${number}`, author: { login: 'alice' }, repository: { name: 'api', nameWithOwner: 'acme/api' }, ...extra })
  const nodes = [n(1, 'OPEN'), n(2, 'MERGED', { mergedAt: '2026-01-02T00:00:00Z' }), n(3, 'CLOSED', { closedAt: '2026-01-03T00:00:00Z' })]
  const { c } = ctx(() => json({ data: { repository: { issue: { closedByPullRequestsReferences: { nodes } } } } }))
  const t: any = { key: 'acme/api#42' }
  const l = await github.tickets!.linkedMrs!(c, t)
  assert.deepEqual(l.map((x) => x.state), ['opened', 'merged', 'closed'])
  assert.equal(l[0].closed, undefined)
  assert.deepEqual([l[1].closed!.state, l[1].closed!.at, l[1].closed!.ref, l[1].closed!.repo], ['merged', '2026-01-02T00:00:00Z', '#2', 'api'])
  assert.equal(l[2].closed!.state, 'closed')
  assert.deepEqual(await github.tickets!.linkedMrs!(c, { key: 'PROJ-123' } as any), [])
  const sc = await github.mrs!.searchClosed(c, 'acme/api#42')
  assert.deepEqual(sc.map((x) => x.id), [2, 3])
})

test('searchClosed : clé libre -> recherche dans les titres', async () => {
  const { c, calls } = ctx(() => json({ items: [
    { number: 9, title: 'PROJ-123 fix', html_url: 'https://github.com/acme/api/pull/9', user: { login: 'bob' }, repository_url: 'https://api.github.com/repos/acme/api', pull_request: { merged_at: '2026-02-01T00:00:00Z' }, closed_at: '2026-02-01T00:00:00Z' },
    { number: 10, title: 'PROJ-123 essai', html_url: 'https://github.com/acme/api/pull/10', user: { login: 'bob' }, repository_url: 'https://api.github.com/repos/acme/api', pull_request: {}, closed_at: '2026-02-02T00:00:00Z' }
  ] }))
  const r = await github.mrs!.searchClosed(c, 'PROJ-123')
  assert.deepEqual(r.map((x) => x.state), ['merged', 'closed'])
  assert.ok(decodeURIComponent(calls[0].url).includes('is:pr is:closed PROJ-123 in:title'))
})

test('GHES : bases d\'API', async () => {
  const { c, calls } = ctx(() => json({ login: 'me' }), { baseUrl: 'https://ghe.example.com' })
  assert.equal(await github.tickets!.whoami(c), 'me')
  assert.equal(calls[0].url, 'https://ghe.example.com/api/v3/user')
})

test('erreurs : 401, limite de débit, GraphQL, jamais de token', async () => {
  for (const [res, msg] of [
    [json({}, 401), 'token refusé (401)'],
    [json({}, 403, { 'x-ratelimit-remaining': '0' }), 'limite de débit atteinte'],
    [json({}, 500), 'erreur HTTP 500']
  ] as [Response, string][]) {
    const { c } = ctx(() => res.clone())
    try { await github.tickets!.whoami(c); assert.fail('aurait dû lever') } catch (e: any) {
      assert.ok(e.message.includes(msg), e.message); assert.ok(!e.message.includes(TOKEN))
    }
  }
  const { c } = ctx(() => json({ errors: [{ message: 'Field boom' }] }))
  try { await github.tickets!.linkedMrs!(c, { key: 'acme/api#1' } as any); assert.fail('aurait dû lever') } catch (e: any) {
    assert.ok(e.message.includes('GraphQL') && !e.message.includes(TOKEN))
  }
  const { c: c2 } = ctx(() => { throw new Error(`boom ${TOKEN}`) })
  try { await github.tickets!.whoami(c2); assert.fail('aurait dû lever') } catch (e: any) { assert.ok(!e.message.includes(TOKEN)) }
})

test('page vide', async () => {
  const { c } = ctx((url) => url.includes('/search/') ? json({ items: [] }) : url.endsWith('/user') ? json({ login: 'me' }) : json([]))
  assert.deepEqual(await github.tickets!.listMine(c), [])
  assert.deepEqual(await github.mrs!.listOpen(c, ['bob']), { me: 'me', mine: [], team: [] })
})

test('github.search scope sans « / » : organisations et dépôts filtrés, 8 au plus', async () => {
  const { c, calls } = ctx((url) => url.includes('/user/orgs') ? json([{ login: 'acme' }, { login: 'autre' }])
    : json(Array.from({ length: 9 }, (_, i) => ({ full_name: `acme/api${i}`, description: i ? null : 'Service' })).concat([{ full_name: 'zzz/x', description: null }])))
  const r = await github.search!(c, 'scope', 'ACM')
  assert.ok(calls.some((k) => k.url === 'https://api.github.com/user/orgs?per_page=100'))
  assert.ok(calls.some((k) => k.url === 'https://api.github.com/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member'))
  assert.ok(calls.every((k) => k.auth === `Bearer ${TOKEN}`))
  assert.deepEqual(r.items[0], { value: 'acme', label: 'acme', hint: 'Organisation' })
  assert.deepEqual(r.items[1], { value: 'acme/api0', label: 'acme/api0', hint: 'Dépôt · Service' })
  assert.equal(r.items[2].hint, 'Dépôt')
  assert.equal(r.items.length, 8); assert.equal(r.truncated, true) // 10 correspondances
  const small = ctx((url) => json(url.includes('/user/orgs') ? [] : [{ full_name: 'acme/api', description: null }]))
  assert.deepEqual(await github.search!(small.c, 'scope', 'api'), { items: [{ value: 'acme/api', label: 'acme/api', hint: 'Dépôt' }], truncated: false })
})

test('github.search scope « owner/xxx » : repli users si l\'organisation n\'existe pas, source pleine = truncated', async () => {
  const { c, calls } = ctx((url) => url.includes('/orgs/') ? json({}, 404)
    : json(Array.from({ length: 100 }, (_, i) => ({ full_name: i < 2 ? `alice/api${i}` : `alice/x${i}`, description: null }))))
  const r = await github.search!(c, 'scope', 'alice/api')
  assert.deepEqual(calls.map((k) => k.url), ['https://api.github.com/orgs/alice/repos?per_page=100&sort=pushed', 'https://api.github.com/users/alice/repos?per_page=100&sort=pushed'])
  assert.deepEqual(r.items.map((i) => i.value), ['alice/api0', 'alice/api1'])
  assert.equal(r.truncated, true)
})

test('github.search person : search/users in:login', async () => {
  const { c, calls } = ctx(() => json({ items: [{ login: 'alice' }, { login: 'alicia' }] }))
  const r = await github.search!(c, 'person', 'ali')
  assert.equal(calls[0].url, 'https://api.github.com/search/users?q=ali+in:login&per_page=8')
  assert.deepEqual(r, { items: [{ value: 'alice', label: 'alice', hint: 'Utilisateur' }, { value: 'alicia', label: 'alicia', hint: 'Utilisateur' }], truncated: false })
  const full = ctx(() => json({ items: Array.from({ length: 8 }, (_, i) => ({ login: `u${i}` })) }))
  assert.equal((await github.search!(full.c, 'person', 'u')).truncated, true)
})

test('github.search : 401, 403, réseau sans fuite du token', async () => {
  for (const [status, re] of [[401, /\(401\)/], [403, /\(403\)/]] as [number, RegExp][]) {
    const e: any = await github.search!(ctx(() => json({}, status)).c, 'person', 'ab').then(() => null, (x) => x)
    assert.ok(re.test(e.message) && !e.message.includes(TOKEN))
  }
  const e: any = await github.search!(ctx(() => { throw new Error(`down ${TOKEN}`) }).c, 'scope', 'ab').then(() => null, (x) => x)
  assert.ok(/réseau/.test(e.message) && !e.message.includes(TOKEN))
})
