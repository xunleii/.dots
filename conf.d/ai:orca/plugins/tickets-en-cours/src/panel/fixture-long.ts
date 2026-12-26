// Données de démonstration étendues (30 tickets) pour les captures `orca plugin shot --scenario long`.
import type { Brief, Mr, Ticket } from '../protocol'

const mr = (ref: string, o: Partial<Mr> = {}): Mr => ({
  platform: 'gitlab', ref, repo: ref.split('!')[0], id: Number(ref.split('!')[1]), url: `https://gl.example/${ref}`, title: `Titre de la MR ${ref}`, author: 'moi',
  draft: false, branch: `feature/${ref}`, ticket: null, stages: [{ name: 'lint', s: 's' }, { name: 'test', s: 's' }, { name: 'build', s: 's' }], conflict: false, threads: 0,
  missing: 0, approvedByMe: false, ...o
})
const STATUS = [['In Review', 'In Progress'], ['In Progress', 'In Progress'], ['REFINED', 'To Do'], ['Done', 'Done']]
const ticket = (n: number, mrs: Mr[], closed: Ticket['closed'] = []): Ticket => {
  const [status, cat] = STATUS[n % STATUS.length]
  return { key: `PROJ-${n}`, title: `Ticket ${n} : un titre assez long pour passer sur deux lignes dans un panneau étroit`, url: `https://acme.atlassian.net/browse/PROJ-${n}`, source: 'jira',
    status, cat, epic: n % 3 === 0 ? { key: 'PROJ-900', name: 'Epic de migration', url: 'https://acme.atlassian.net/browse/PROJ-900' } : null, mrs, closed }
}

const tickets: Ticket[] = Array.from({ length: 30 }, (_, i) => {
  const n = i + 1
  const m = (k: number, o: Partial<Mr> = {}) => mr(`api!${n * 10 + k}`, { ticket: `PROJ-${n}`, ...o })
  if (n % 6 === 1) return ticket(n, [m(1, { stages: [{ name: 'lint', s: 's' }, { name: 'test', s: 'f' }, { name: 'build', s: 'n' }] })])          // CI en échec
  if (n % 6 === 2) return ticket(n, [m(1, { conflict: true }), m(2, { draft: true, stages: [] })])                                             // conflit + brouillon sans pipeline
  if (n % 6 === 3) return ticket(n, [m(1, { threads: 3, missing: 1 })])                                                                        // discussions
  if (n % 6 === 4) return ticket(n, [m(1, { stages: [], missing: 1, author: 'Alexandrine-Marie de la Tour-d\'Auvergne-Lauragais' })])        // sans pipeline, auteur long
  if (n % 6 === 5) return ticket(n, [m(1, { stages: [{ name: 'lint', s: 's' }, { name: 'test', s: 'w' }, { name: 'build', s: 'n' }] })],
    [{ ref: `api!${n}`, repo: 'api', id: n, url: `https://gl.example/api!${n}`, title: 'Ancienne MR', author: 'moi', branch: 'old', state: 'merged', at: '2026-11-20' }])
  return ticket(n, [])
})

export const fixtureLong: Brief = {
  generatedAt: 1795600000000, me: ['moi'], sources: [{ id: 'jira', name: 'Jira', ok: true }, { id: 'gl', name: 'GitLab', ok: true }],
  mine: { tickets, loose: [mr('api!999', { title: 'MR sans ticket' })] },
  team: { tickets: [], loose: [mr('api!500', { author: 'alice' })] }
}
