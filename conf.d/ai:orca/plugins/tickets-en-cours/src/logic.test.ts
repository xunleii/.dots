import { assert, test } from 'orca/testing'
import { mrState, titleCase, urgent, visible } from './logic.js'

const mr = (o: object = {}) => ({ draft: false, conflict: false, threads: 0, missing: 0, stages: [{ name: 'lint', s: 's' }], ...o })
const t = (key: string, status: string, cat: string, mrs: object[]) => ({ key, status, cat, mrs })

test('couleur MR : brouillon prime sur tout, puis rouge, orange, vert', () => {
  assert.equal(mrState(mr({ draft: true, stages: [{ name: 'x', s: 'f' }] })).k, 'grey')
  assert.equal(mrState(mr({ draft: true, conflict: true })).k, 'grey')
  assert.equal(mrState(mr({ threads: 2 })).k, 'red')
  assert.equal(mrState(mr({ draft: true, missing: 1 })).k, 'grey')
  assert.equal(mrState(mr({ stages: [{ name: 'x', s: 'w' }] })).k, 'orange')
  assert.equal(mrState(mr({ missing: 1 })).k, 'orange')
  assert.equal(mrState(mr()).k, 'green')
  assert.ok(mrState(mr({ threads: 2 })).label.includes('2 discussions'))
})

test('à débloquer : pas Done, et une MR bloquante hors brouillon', () => {
  assert.equal(urgent(t('A', 'In Progress', 'In Progress', [mr({ missing: 1 })])), true)
  assert.equal(urgent(t('B', 'In Progress', 'In Progress', [mr({ draft: true, missing: 1 })])), false)
  assert.equal(urgent(t('E', 'In Progress', 'In Progress', [mr({ draft: true, conflict: true })])), false)
  assert.equal(urgent(t('C', 'Done', 'Done', [mr({ conflict: true })])), false)
  assert.equal(urgent(t('D', 'REFINED', 'To Do', [])), false)
})

test('tri : à débloquer d abord, puis In Review, In Progress, Refined ; Done seulement sous Terminés', () => {
  const ts = [t('done', 'Done', 'Done', []), t('ref', 'REFINED', 'To Do', []), t('prog', 'In Progress', 'In Progress', []),
    t('rev', 'In Review', 'In Progress', []), t('urg', 'In Progress', 'In Progress', [mr({ threads: 1 })])]
  assert.deepEqual(visible(ts, 'all').map((x) => x.key), ['urg', 'rev', 'prog', 'ref'])
  assert.deepEqual(visible(ts, 'nomr').map((x) => x.key), ['rev', 'prog', 'ref', 'done'])
  assert.deepEqual(visible(ts, 'done').map((x) => x.key), ['done'])
  assert.equal(titleCase('REFINED'), 'Refined')
})

import { filterMrs, mrKind, problemLabel, relativeLabel, stageSummary } from './logic.js'
test('filtre MR par auteur et par état', () => {
  const a = mr({ author: 'alice', missing: 1 }), b = mr({ author: 'bob', draft: true }), c = mr({ author: 'alice', threads: 1 })
  assert.deepEqual([a, b, c].map(mrKind), ['review', 'draft', 'fix'])
  assert.equal(mrKind(mr({ stages: [{ name: 'x', s: 'w' }] })), 'ci')
  assert.equal(mrKind(mr()), 'ready')
  const tree = { tickets: [{ ...t('T', 'In Progress', 'In Progress', [a, b]), closed: [1] }, t('U', 'In Progress', 'In Progress', [b])], loose: [c] }
  const byAlice = filterMrs(tree, { authors: ['alice'] })
  assert.deepEqual(byAlice.tickets.map((x: any) => [x.key, x.mrs.length, x.closed.length]), [['T', 1, 0]])
  assert.equal(byAlice.loose.length, 1)
  assert.deepEqual(filterMrs(tree, { kinds: ['draft'] }).tickets.map((x: any) => x.key), ['T', 'U'])
  assert.deepEqual(filterMrs(tree, { authors: ['alice', 'bob'], kinds: ['review', 'draft'] }).tickets.map((x: any) => x.mrs.length), [2, 1])
  assert.equal(filterMrs(tree, { authors: [], kinds: [] }), tree)
})

test('problemLabel : CI en échec > conflit > discussions > review ; null si rien à débloquer', () => {
  const T = (mrs: object[], status = 'In Progress', cat = 'In Progress') => t('A', status, cat, mrs)
  assert.equal(problemLabel(T([mr({ missing: 1, threads: 2, conflict: true, stages: [{ name: 'x', s: 'f' }] })])), 'CI en échec')
  assert.equal(problemLabel(T([mr({ missing: 1, threads: 2, conflict: true })])), 'Conflit')
  assert.equal(problemLabel(T([mr({ missing: 1, threads: 2 })])), '2 discussions')
  assert.equal(problemLabel(T([mr({ threads: 1 })])), '1 discussion')
  assert.equal(problemLabel(T([mr({ missing: 1 })])), 'Review attendue')
  assert.equal(problemLabel(T([mr({ conflict: true })], 'Done', 'Done')), null)
  assert.equal(problemLabel(T([mr({ draft: true, conflict: true })])), null)
  assert.equal(problemLabel(T([])), null)
  assert.equal(problemLabel(T([mr()])), null)
})

test('stageSummary : compte s / w / f, ignore n, vide = zéros', () => {
  const st = (...s: string[]) => s.map((x) => ({ name: x, s: x }))
  assert.deepEqual(stageSummary([mr({ stages: st('s', 's', 'f') }), mr({ stages: st('w', 'n', 's') })]), { s: 3, w: 1, f: 1 })
  assert.deepEqual(stageSummary([]), { s: 0, w: 0, f: 0 })
  assert.deepEqual(stageSummary([mr({ stages: st('n', 'n') }), mr({ stages: [] })]), { s: 0, w: 0, f: 0 })
})

test('relativeLabel : à l instant, secondes, minutes, heures', () => {
  assert.equal(relativeLabel(0), "à l'instant")
  assert.equal(relativeLabel(4000), "à l'instant")
  assert.equal(relativeLabel(45000), 'il y a 45 s')
  assert.equal(relativeLabel(120000), 'il y a 2 min')
  assert.equal(relativeLabel(3 * 3600 * 1000), 'il y a 3 h')
  assert.equal(relativeLabel(-5), "à l'instant")
})
