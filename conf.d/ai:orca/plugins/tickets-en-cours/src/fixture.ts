import type { Brief, Mr } from './protocol'
const mr = (ref: string, o: Partial<Mr> = {}): Mr => ({
  platform: 'gitlab', ref, repo: ref.split('!')[0], id: Number(ref.split('!')[1]), url: `https://gl/${ref}`, title: `titre ${ref}`, author: 'bob',
  draft: false, branch: `b-${ref}`, ticket: null, stages: [{ name: 'lint', s: 's' }], conflict: false, threads: 0,
  missing: 1, approvedByMe: false, ...o
})
export const fixture: Brief = {
  generatedAt: 1795600000000, me: ['me'], sources: [{ id: 'gl', name: 'GitLab', ok: true }, { id: 'jira', name: 'Jira', ok: true }],
  mine: {
    tickets: [
      { key: 'PROJ-1', title: 'Un ticket', url: 'https://acme.atlassian.net/browse/PROJ-1', source: 'jira', status: 'In Review', cat: 'In Progress', epic: { key: 'PROJ-9', name: 'Epic', url: 'https://acme.atlassian.net/browse/PROJ-9' },
        closed: [{ ref: 'gitops!0', repo: 'gitops', id: 0, url: 'https://gl/0', title: 'ancienne', author: 'bob', branch: 'x', state: 'merged', at: '2026-11-20' }],
        mrs: [mr('gitops!1', { ticket: 'PROJ-1', stages: [{ name: 'lint', s: 'f' }] }), mr('gitops!2', { ticket: 'PROJ-1', draft: true })] },
      { key: 'PROJ-2', title: 'Sans MR', url: 'https://acme.atlassian.net/browse/PROJ-2', source: 'jira', status: 'REFINED', cat: 'To Do', epic: null, mrs: [], closed: [] }
    ],
    loose: [mr('gitops!3', { missing: 0 })]
  },
  team: { tickets: [], loose: [mr('gitops!9', { author: 'alice', approvedByMe: true })] }
}
