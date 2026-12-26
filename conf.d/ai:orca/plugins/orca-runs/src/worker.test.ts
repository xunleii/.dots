import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import { writeFileSync } from 'node:fs'

// CLI factice : réponses au format réel (payload et result en chaînes JSON, dates mixtes)
const CLI: Record<string, unknown> = {
  'run-list': { runs: [{ id: 'run_a', objective: 'Tache : faire X' }, { id: 'run_unbound', objective: 'Mail' }] },
  'task-list run_a': { tasks: [{ id: 'task_1', run_id: 'run_a', deps: '["task_0"]', task_title: 'T1', spec: 's', status: 'dispatched', result: null }] },
  'task-list run_unbound': { tasks: [] },
  'inbox run_a': { messages: [{ id: 'msg_q', run_id: 'run_a', type: 'question', subject: 'Q ?', body: 'b', created_at: '2026-11-24T19:28:08Z', thread_id: 'msg_q', read: 0, to_handle: 'run:run_a', payload: '{"taskId":"task_1","dispatchId":"ctx_1","options":["Oui","Non"]}' }] },
  'inbox run_unbound': { messages: [] },
  'worker-list run_a': { workers: [{ dispatchId: 'ctx_1', taskId: 'task_1', state: 'running', liveness: 'alive', terminalState: 'retained', terminal: 'term_1', workspace: 'repo::/w/feat-x', host: 'local' }] },
  'worker-show ctx_1': { dispatch: { dispatchedAt: '2026-11-24 19:20:14', completedAt: null, failureCount: 0 }, worker: { startOptions: { launch: { effective: { model: 'claude-opus-5-5' } } } } }
}
function fakeCli(calls: string[][]) {
  return async (args: string[]) => {
    calls.push(args)
    const [, cmd] = args, flag = args.findIndex((a) => a === '--run' || a === '--dispatch'), id = flag >= 0 ? args[flag + 1] : ''
    // terminal éphémère de la réponse : on simule la CLI lancée dedans en écrivant son résultat dans le fichier attendu
    if (cmd === 'create') { const out = /> '([^']+)'/.exec(args[args.indexOf('--command') + 1])![1]; writeFileSync(out, JSON.stringify({ ok: true, result: { messageId: 'msg_r' } })); return JSON.stringify({ ok: true, result: { terminal: { handle: 'term_x' } } }) }
    const r = CLI[`${cmd} ${id}`] ?? CLI[cmd!] ?? {}
    return JSON.stringify({ ok: true, result: r })
  }
}

test('collecte : forme de la maquette, payload et deps décodés, worker rattaché avec ses dates', async () => {
  const { data } = await main.collect(fakeCli([]), { closed: { msg_q: true }, snooze: {}, deleted: {}, archive: {} }, {})
  assert.equal(data.runs[1].special, 'unbound')
  const t = data.tasks[0]
  assert.deepEqual(t.deps, ['task_0'])
  assert.equal(t.workers[0].workspace, '/w/feat-x')
  assert.equal(t.workers[0].worktreeId, 'repo::/w/feat-x')
  assert.equal(t.workers[0].dispatchedAt, '2026-11-24 19:20:14')
  assert.equal(t.workers[0].model, 'claude-opus-5-5')
  assert.deepEqual(data.messages[0].payload.options, ['Oui', 'Non'])
  assert.equal(data.messages[0].closed, true)
})

test('actions : run choisi avant de répondre, traité gardé dans le plugin', async () => {
  const calls: string[][] = []
  const x = fakeCli(calls)
  const worker = await mountWorker({ default: (o: any) => main.default(o, x) }, { host: mockHost({}) })
  await worker.request('data.refresh')
  await worker.request('action', { kind: 'reply', id: 'msg_q', text: 'Oui' })
  // la réponse part d'un terminal Orca éphémère (Orca refuse une réponse sans terminal appelant), refermé ensuite
  const create = calls.find((c) => c[0] === 'terminal' && c[1] === 'create')!
  assert.ok(create[create.indexOf('--command') + 1].includes("'orchestration' 'reply' '--id' 'msg_q' '--run' 'run_a' '--body' 'Oui'"))
  assert.ok(calls.some((c) => c.join(' ') === 'terminal close --terminal term_x --json'))
  const r: any = await worker.request('action', { kind: 'close', id: 'msg_q' })
  assert.ok(r.message.includes('traité'))
  assert.ok(!('output' in r), 'pas de champ undefined dans la réponse (Orca la refuse)')
  await worker.deactivate(); main.deactivate()
})

test('réglage tokens coupé : détail lu sans tokens', async () => {
  const { data, wcache } = await main.collect(fakeCli([]), { closed: {}, snooze: {}, deleted: {}, archive: {} }, {}, false)
  assert.equal(data.tasks[0].workers[0].tokens, null)
  assert.equal(wcache.ctx_1.tokens, undefined)
})

test('barre de statut : tâches en cours et questions à traiter', async () => {
  const { data } = await main.collect(fakeCli([]), { closed: {}, snooze: {}, deleted: {}, archive: {} }, {})
  assert.deepEqual(main.statusOf(data), { text: 'Runs 1 · 1 à traiter', tone: 'warning' })
  data.messages[0].closed = true
  assert.deepEqual(main.statusOf(data), { text: 'Runs 1', tone: 'neutral' })
})
