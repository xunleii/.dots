import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import { fixture } from './fixture'

test('refresh collecte une fois, stocke et prévient les panneaux', async () => {
  let runs = 0
  const worker = await mountWorker({ default: (o: any) => main.default(o, async () => (runs++, fixture)) }, { host: mockHost({}) })
  assert.equal(await worker.request('brief.get'), null)
  await Promise.all([worker.request('brief.refresh'), worker.request('brief.refresh')])
  assert.equal(runs, 1)
  assert.deepEqual(await worker.request('brief.get'), fixture)
  assert.equal(worker.posts[0].event, 'brief.updated')
  await worker.deactivate()
})

test('bouton Claude : ticket = discussion sans action avec contexte ; MR = ouverture directe, sans bot', async () => {
  const prompts: string[] = []
  const worker = await mountWorker({ default: (o: any) => main.default(o, async () => fixture, async (p: string) => { prompts.push(p) }) }, { host: mockHost({ storage: { 'brief.v3': fixture } }) })
  const r: any = await worker.request('claude.open', { kind: 'ticket', key: 'PROJ-1', title: 'Un ticket' })
  assert.ok(r.message.includes('PROJ-1'))
  assert.ok(prompts[0].includes(fixture.mine.tickets[0].url))
  // Ticket : contexte du brief, lecture seule, aucune action ni message à un bot, puis question à l'owner.
  assert.ok(prompts[0].includes('Statut Jira : In Review') && prompts[0].includes('Epic PROJ-9') && prompts[0].includes('gitops!1'))
  assert.ok(prompts[0].includes('gitops!0') && prompts[0].includes('merged le 2026-11-20'))
  assert.ok(prompts[0].includes('Ne fais aucune action') && prompts[0].includes('demande-moi ce que je veux faire'))
  assert.ok(!prompts[0].includes('orchestration send'))
  await worker.request('claude.open', { kind: 'mr', url: 'https://gl/x/-/merge_requests/3', ref: 'gitops!3', branch: 'b', ticket: null, title: 't' })
  assert.ok(prompts[1].includes('Ouvre toi-même') && prompts[1].includes('gitops!3'))
  assert.ok(!prompts[1].includes('Strateur') && !prompts[1].includes('orchestration send'))
  await worker.deactivate()
})

test('fetch existe dans le worker', () => { assert.equal(typeof fetch, 'function') })

test('brief.get : un cache d\'ancien format (sans sources, me en chaîne) est ignoré', async () => {
  const old = { generatedAt: 1, me: 'moi', mine: { tickets: [], loose: [] }, team: { tickets: [], loose: [] } }
  const worker = await mountWorker({ default: (o: any) => main.default(o, async () => fixture) }, { host: mockHost({ storage: { 'brief.v3': old } }) })
  assert.equal(await worker.request('brief.get'), null)
  await worker.deactivate()
})

test('brief.refresh : toutes les sources en échec -> action_failed, rien en cache', async () => {
  const conn = { id: 'gl', platform: 'gitlab', name: 'GitLab', baseUrl: 'https://gitlab.example.com', roles: ['tickets'], scope: [], team: [] }
  const boom = { tickets: { listMine: async () => { throw new Error('HTTP 500') } } } as any
  const worker = await mountWorker({ default: (o: any) => main.default(o, undefined, undefined, { gitlab: boom }) },
    { host: mockHost({ storage: { 'config.v1': { connections: [conn] } }, secrets: { 'token.gl': 'tok' } }) })
  let err: any
  try { await worker.request('brief.refresh') } catch (e) { err = e }
  assert.ok(err && /HTTP 500/.test(String(err.message)), String(err?.message))
  assert.equal(await worker.request('brief.get'), null)
  await worker.deactivate()
})
