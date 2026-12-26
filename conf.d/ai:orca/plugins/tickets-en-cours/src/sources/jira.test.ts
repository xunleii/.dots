import { assert, test } from 'orca/testing'
import { jira, jiraVisible } from './jira'
import type { Ctx } from './types'

const TOKEN = 'jira-token-secret'
const conn = { id: 'jr', platform: 'jira', name: 'Jira', baseUrl: 'https://acme.atlassian.net', roles: ['tickets'] as any, scope: [] as string[], email: 'me@example.com', team: [] }
type Call = { url: string; method: string; headers: any }
const ctx = (handler: (c: Call) => { status?: number; json: any }, scope: string[] = []) => {
  const calls: Call[] = []
  const fetch = (async (url: string, init: any = {}) => {
    const c = { url, method: init.method ?? 'GET', headers: init.headers ?? {} }
    calls.push(c)
    const r = handler(c)
    return { ok: (r.status ?? 200) < 300, status: r.status ?? 200, json: async () => r.json }
  }) as any
  return { c: { conn: { ...conn, scope }, token: TOKEN, fetch } as Ctx, calls }
}
const issue = (key: string, status: string, cat: string, parent?: any) => ({ key, fields: { summary: `Titre ${key}`, status: { name: status, statusCategory: { name: cat } }, parent } })
const jql = (u: string) => decodeURIComponent(new URL(u).searchParams.get('jql')!)

test('jira.listMine : JQL, auth Basic, filtre d\'affichage, epic', async () => {
  const epic = { key: 'PROJ-1', fields: { summary: 'Mon epic', issuetype: { name: 'Epic' } } }
  const { c, calls } = ctx(() => ({ json: { issues: [
    issue('PROJ-10', 'In Progress', 'In Progress', epic),
    issue('PROJ-11', 'Ready', 'To Do', { key: 'PROJ-2', fields: { summary: 'Parent', issuetype: { name: 'Story' } } }),
    issue('PROJ-12', 'Backlog', 'To Do'),
    issue('PROJ-13', 'Canceled', 'Done'),
    issue('PROJ-14', 'Statut inconnu', 'Autre')
  ] } }))
  const t = await jira.tickets!.listMine(c)
  assert.ok(calls[0].url.startsWith('https://acme.atlassian.net/rest/api/3/search/jql?'))
  assert.ok(!calls[0].url.includes('/search?'))
  assert.equal(jql(calls[0].url), 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC')
  assert.equal(calls[0].headers.Authorization, 'Basic ' + Buffer.from(`me@example.com:${TOKEN}`).toString('base64'))
  assert.deepEqual(t.map((x) => x.key), ['PROJ-10', 'PROJ-11'])
  assert.deepEqual(t[0].epic, { key: 'PROJ-1', name: 'Mon epic', url: 'https://acme.atlassian.net/browse/PROJ-1' })
  assert.equal(t[1].epic, null)
  assert.equal(t[0].url, 'https://acme.atlassian.net/browse/PROJ-10'); assert.equal(t[0].source, 'jr'); assert.equal(t[0].cat, 'In Progress')
})

test('jira.listMine : périmètre projets, page vide', async () => {
  const { c, calls } = ctx(() => ({ json: { issues: [] } }), ['PROJ', 'bad key'])
  assert.deepEqual(await jira.tickets!.listMine(c), [])
  assert.equal(jql(calls[0].url), 'assignee = currentUser() AND statusCategory != Done AND project in (PROJ) ORDER BY updated DESC')
})

test('jira.getByKeys : key in (...), clés invalides écartées, statut inconnu sans plantage', async () => {
  const { c, calls } = ctx(() => ({ json: { issues: [issue('PROJ-5', 'Zzz', 'Zzz')] } }))
  const t = await jira.tickets!.getByKeys(c, ['PROJ-5', 'x) OR (1=1', 'PROJ-6'])
  assert.equal(jql(calls[0].url), 'key in (PROJ-5, PROJ-6)')
  assert.equal(t[0].status, 'Zzz')
  assert.equal(jiraVisible(t[0]), false)
  assert.deepEqual(await jira.tickets!.getByKeys(ctx(() => ({ json: {} })).c, ['n/a']), [])
})

test('jira.linkedMrs : seulement les liens de forme MR/PR', async () => {
  const { c, calls } = ctx(() => ({ json: [
    { object: { url: 'https://gitlab.example.com/acme/api/-/merge_requests/7', title: 'MR' } },
    { object: { url: 'https://github.com/acme/api/pull/8' } },
    { object: { url: 'https://wiki.example.com/page' } },
    { object: { url: 'https://gitlab.example.com/acme/api/-/issues/3' } }
  ] }))
  const r = await jira.tickets!.linkedMrs!(c, { key: 'PROJ-123' } as any)
  assert.ok(calls[0].url.endsWith('/rest/api/3/issue/PROJ-123/remotelink'))
  assert.deepEqual(r, [
    { url: 'https://gitlab.example.com/acme/api/-/merge_requests/7', state: 'opened' },
    { url: 'https://github.com/acme/api/pull/8', state: 'opened' }
  ])
})

test('jira : whoami, 401 sans fuite du token', async () => {
  const ok = ctx(() => ({ json: { displayName: 'Moi', emailAddress: 'me@example.com' } }))
  assert.equal(await jira.tickets!.whoami(ok.c), 'Moi')
  assert.ok(ok.calls[0].url.endsWith('/rest/api/3/myself'))
  const { c } = ctx(() => ({ status: 401, json: {} }))
  for (const p of [jira.tickets!.whoami(c), jira.tickets!.listMine(c)]) {
    const e: any = await p.then(() => null, (x) => x)
    assert.ok(e && /401/.test(e.message) && !e.message.includes(TOKEN) && !/Basic/.test(e.message))
  }
})

test('jira.search scope : project/search, mapping, truncated = !isLast ; person vide', async () => {
  const { c, calls } = ctx(() => ({ json: { values: [{ key: 'PROJ', name: 'Mon projet' }, { key: 'PRO2', name: 'Autre' }], isLast: false } }))
  const r = await jira.search!(c, 'scope', 'pro')
  assert.equal(calls[0].url, 'https://acme.atlassian.net/rest/api/3/project/search?query=pro&maxResults=8&orderBy=key')
  assert.ok(String(calls[0].headers.Authorization).startsWith('Basic '))
  assert.deepEqual(r, { items: [{ value: 'PROJ', label: 'PROJ', hint: 'Mon projet' }, { value: 'PRO2', label: 'PRO2', hint: 'Autre' }], truncated: true })
  const last = ctx(() => ({ json: { values: [], isLast: true } }))
  assert.deepEqual(await jira.search!(last.c, 'scope', 'zz'), { items: [], truncated: false })
  assert.deepEqual(await jira.search!(c, 'person', 'x'), { items: [], truncated: false })
  assert.equal(calls.length, 1)
  const e: any = await jira.search!(ctx(() => ({ status: 403, json: {} })).c, 'scope', 'a').then(() => null, (x) => x)
  assert.ok(/\(403\)/.test(e.message) && !e.message.includes(TOKEN))
})
