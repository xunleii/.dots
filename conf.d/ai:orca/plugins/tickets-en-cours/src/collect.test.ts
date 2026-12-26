import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { collect, linkMrs } from './collect'
import { fixture } from './fixture'
import type { Mr, Ticket } from './protocol'
import type { Adapters } from './sources/types'

const mr = (ref: string, o: Partial<Mr> = {}): Mr => ({
  platform: 'gitlab', ref, repo: ref.split('!')[0], id: Number(ref.split('!')[1]), url: `https://gl/${ref}`, title: `titre ${ref}`, author: 'bob',
  draft: false, branch: `b-${ref}`, ticket: null, stages: [{ name: 'lint', s: 's' }], conflict: false, threads: 0,
  missing: 1, approvedByMe: false, ...o
})
const tk = (key: string, o: Partial<Ticket> = {}): Ticket => ({ key, title: '', url: `https://x/${key}`, status: 'In Review', cat: 'In Progress', source: 'jira', epic: null, mrs: [], closed: [], ...o })
const KEY = [/[A-Z][A-Z0-9]+-\d+/i]

test('linkMrs R6 : natif sans clé dans le titre -> rattachée', () => {
  const r = linkMrs([tk('PROJ-1')], [mr('a!1')], { 'PROJ-1': [{ url: 'https://gl/a!1/', state: 'opened' }] }, KEY)
  assert.deepEqual(r.tickets[0].mrs.map((m) => m.ref), ['a!1'])
  assert.equal(r.tickets[0].mrs[0].ticket, 'PROJ-1')
})
test('linkMrs R6 : clé dans le titre ou la branche sans natif -> repli, insensible à la casse', () => {
  const r = linkMrs([tk('PROJ-1'), tk('PROJ-2')], [mr('a!1', { title: 'fix proj-1 bug' }), mr('a!2', { branch: 'feat/PROJ-2-x' })], {}, KEY)
  assert.deepEqual(r.tickets.map((t) => t.mrs.map((m) => m.ref)), [['a!1'], ['a!2']])
})
test('linkMrs R6 : natif et clé contradictoires -> le natif gagne ; une MR sous un seul ticket', () => {
  const r = linkMrs([tk('PROJ-1'), tk('PROJ-2')], [mr('a!1', { title: 'PROJ-1' })],
    { 'PROJ-2': [{ url: 'https://gl/a!1', state: 'opened' }], 'PROJ-1': [{ url: 'https://gl/a!1', state: 'opened' }] }, KEY)
  assert.deepEqual(r.tickets.map((t) => t.mrs.length), [1, 0])
  const r2 = linkMrs([tk('PROJ-1'), tk('PROJ-2')], [mr('a!1', { title: 'PROJ-1' })], { 'PROJ-2': [{ url: 'https://gl/a!1', state: 'opened' }] }, KEY)
  assert.deepEqual(r2.tickets.map((t) => t.mrs.length), [0, 1])
})
test('linkMrs R6 : aucune info -> loose ; MR mergée native -> closed', () => {
  const closed = { ref: 'a!5', repo: 'a', id: 5, url: 'https://gl/a!5', title: 't', author: 'bob', branch: 'b', state: 'merged' as const, at: '2026-11-01' }
  const r = linkMrs([tk('PROJ-1')], [mr('a!1')], { 'PROJ-1': [{ url: closed.url, state: 'merged', closed }] }, KEY)
  assert.deepEqual(r.loose.map((m) => m.ref), ['a!1'])
  assert.deepEqual(r.tickets[0].closed, [closed])
})

// Adaptateurs factices : Jira (tickets) + GitLab (MR) qui rejouent la fixture.
const fx = fixture
const fxTickets = fx.mine.tickets.map((t) => ({ ...t, mrs: [], closed: [] }))
const fxMine = [...fx.mine.tickets.flatMap((t) => t.mrs), ...fx.mine.loose]
const fakes = (over: Partial<Adapters> = {}): Adapters => ({
  jira: { tickets: { keyPattern: KEY[0], listMine: async () => fxTickets, getByKeys: async () => [], whoami: async () => 'me' } },
  gitlab: { mrs: {
    listOpen: async () => ({ me: 'me', mine: fxMine, team: fx.team.loose }),
    searchClosed: async (_c, key) => key === 'PROJ-1' ? fx.mine.tickets[0].closed : [],
    whoami: async () => 'me' } },
  ...over
})
const conns = [
  { id: 'gl', platform: 'gitlab', name: 'GitLab', baseUrl: 'https://gl', roles: ['mrs'], scope: [], team: ['alice'] },
  { id: 'jira', platform: 'jira', name: 'Jira', baseUrl: 'https://acme.atlassian.net', roles: ['tickets'], scope: [], team: [], email: 'a@b.c' }
]
const host = (c = conns) => mockHost({ storage: { 'config.v1': { connections: c } }, secrets: { 'token.gl': 'tok-gl', 'token.jira': 'tok-jira', 'token.z1': 'tok-z' } })
const run = async (adapters: Adapters, c = conns) => {
  let out: any, err: any
  const w = await mountWorker({ default: (o: any) => { o.panels.handle('t', async () => { try { out = await collect(o, adapters, fetch) } catch (e) { err = e } return {} }) } }, { host: host(c) })
  await (w as any).request('t'); await w.deactivate()
  return { out, err }
}

test('collect : équivalent à la fixture (tickets, MR, closed, loose, me, sources)', async () => {
  const { out, err } = await run(fakes())
  assert.ok(!err, String(err?.message))
  assert.deepEqual({ ...out, generatedAt: 0 }, { ...fx, generatedAt: 0 })
})

test('collect : une source qui lève -> ok=false sans secret, les autres données restent', async () => {
  const { out, err } = await run(fakes({ jira: { tickets: { listMine: async () => { throw new Error('boom tok-jira') }, getByKeys: async () => [], whoami: async () => '' } } }))
  assert.ok(!err)
  assert.deepEqual(out.sources, [{ id: 'gl', name: 'GitLab', ok: true }, { id: 'jira', name: 'Jira', ok: false, error: 'boom ***' }])
  assert.ok(out.mine.loose.length === 1 && out.team.loose.length === 1)
})

test('collect : toutes les sources en échec -> action_failed', async () => {
  const bad = { tickets: { listMine: async () => { throw new Error('x') }, getByKeys: async () => [], whoami: async () => '' } }
  const { err } = await run({ jira: bad, gitlab: { mrs: { listOpen: async () => { throw new Error('y') }, searchClosed: async () => [], whoami: async () => '' } } })
  assert.equal(err?.code, 'action_failed')
})

test('collect : plateforme factice, ses tickets apparaissent sans toucher au panneau', async () => {
  const fake = { tickets: { listMine: async (c: any) => [tk('zz/app#7', { source: c.conn.id, status: 'Ouvert' })], getByKeys: async () => [], whoami: async () => 'z' } }
  const { out, err } = await run({ zz: fake }, [{ id: 'z1', platform: 'zz', name: 'Zed', baseUrl: 'https://zz', roles: ['tickets'], scope: [], team: [] }])
  assert.ok(!err, String(err?.message))
  assert.deepEqual(out.mine.tickets.map((t: Ticket) => [t.key, t.source]), [['zz/app#7', 'z1']])
})

test('réglage closed.perTicket = 0 : aucune recherche de MR fermées', async () => {
  let searched = 0
  const adapters = fakes()
  adapters.gitlab.mrs!.searchClosed = async () => (searched++, [])
  const w = await mountWorker({ default: (o: any) => { o.panels.handle('t', async () => { await collect(o, adapters, fetch); return {} }) } },
    { host: mockHost({ storage: { 'config.v1': { connections: conns } }, secrets: { 'token.gl': 'tok-gl', 'token.jira': 'tok-jira' }, settings: { 'closed.perTicket': 0 } }) })
  await w.request('t')
  assert.equal(searched, 0)
  await w.deactivate()
})
