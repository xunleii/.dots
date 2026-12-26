// Adaptateur GitHub : tickets = issues, MR = pull requests (R1, R5, R6).
import type { ClosedMr, Mr, SearchItem, Stage, Ticket } from '../protocol'
import type { Adapter, Ctx, LinkedMr } from './types'

type Json = any

// Base d'API : github.com -> api.github.com ; sinon GHES {baseUrl}/api/v3 et /api/graphql.
// à vérifier : chemins GHES (documentés mais non testés sur une instance).
const apiBase = (c: Ctx) => (new URL(c.conn.baseUrl).host === 'github.com' ? 'https://api.github.com' : `${c.conn.baseUrl}/api/v3`)
const gqlUrl = (c: Ctx) => (new URL(c.conn.baseUrl).host === 'github.com' ? 'https://api.github.com/graphql' : `${c.conn.baseUrl}/api/graphql`)

class HttpError extends Error { constructor(message: string, readonly status: number) { super(message) } }

async function call(c: Ctx, url: string, init: RequestInit = {}): Promise<Json> {
  let res: Response
  try {
    res = await c.fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${c.token}`, 'X-GitHub-Api-Version': '2022-11-28',
        Accept: 'application/vnd.github+json', 'Content-Type': 'application/json'
      }
    })
  } catch { throw new HttpError('GitHub : réseau injoignable', 0) }
  if (res.status === 401) throw new HttpError('GitHub : token refusé (401)', 401)
  if (res.status === 403 || res.status === 429) {
    const limited = res.headers.get('x-ratelimit-remaining') === '0' || res.status === 429
    throw new HttpError(limited ? 'GitHub : limite de débit atteinte' : 'GitHub : accès refusé (403)', res.status)
  }
  if (!res.ok) throw new HttpError(`GitHub : erreur HTTP ${res.status}`, res.status)
  return res.json()
}

const rest = (c: Ctx, path: string) => call(c, `${apiBase(c)}${path}`)
async function gql(c: Ctx, query: string): Promise<Json> {
  const r = await call(c, gqlUrl(c), { method: 'POST', body: JSON.stringify({ query }) })
  // ponytail: une erreur partielle (ex. dépôt introuvable) fait échouer tout le lot ; on garde `data` si présent.
  if (r.errors?.length && !r.data) throw new Error(`GitHub : erreur GraphQL (${String(r.errors[0]?.message ?? '').slice(0, 120)})`)
  return r.data ?? {}
}

const KEY = /^([^/\s#]+)\/([^/\s#]+)#(\d+)$/
const parseKey = (k: string) => { const m = KEY.exec(k); return m ? { owner: m[1], repo: m[2], n: Number(m[3]) } : null }
const lit = (s: string) => JSON.stringify(s) // chaîne GraphQL sûre

// Périmètre : `owner` ou `owner/repo`.
const inScope = (scope: string[], fullName: string) => {
  if (!scope.length) return true
  const f = fullName.toLowerCase()
  return scope.some((s) => { const x = s.toLowerCase(); return x.includes('/') ? f === x : f.startsWith(`${x}/`) })
}
const scopeQuery = (scope: string[]) => scope.map((s) => (s.includes('/') ? `repo:${s}` : `org:${s}`)).join(' ')
// à vérifier : plusieurs qualificatifs repo:/org: dans une même recherche sont combinés en OU.

const repoFromUrl = (u: string) => u.split('/repos/')[1] ?? ''

const toTicket = (c: Ctx, i: Json, fullName: string): Ticket => {
  const open = i.state === 'open'
  return {
    key: `${fullName}#${i.number}`, title: i.title, url: i.html_url, status: open ? 'Ouvert' : 'Fermé',
    cat: open ? 'In Progress' : 'Done', source: c.conn.id, epic: null, mrs: [], closed: []
  }
}

const PR_FIELDS = 'number title url state mergedAt closedAt headRefName author{login} repository{name nameWithOwner}'
const toClosed = (p: Json): ClosedMr => ({
  ref: `#${p.number}`, repo: p.repository.name, id: p.number, url: p.url, title: p.title, author: p.author?.login ?? '',
  branch: p.headRefName ?? '', state: p.state === 'MERGED' ? 'merged' : 'closed', at: p.mergedAt ?? p.closedAt ?? ''
})
const linkedQuery = (t: { owner: string; repo: string; n: number }) =>
  `{ repository(owner:${lit(t.owner)}, name:${lit(t.repo)}) { issue(number:${t.n}) { closedByPullRequestsReferences(first:20, includeClosedPrs:true) { nodes { ${PR_FIELDS} } } } } }`
const linkedNodes = (d: Json): Json[] => d.repository?.issue?.closedByPullRequestsReferences?.nodes ?? []

const whoami = async (c: Ctx) => (await rest(c, '/user')).login as string

// --- étapes de pipeline (Q10) ---
const RANK = { f: 0, w: 1, s: 2, n: 3 } as const
const CONCLUSION: Record<string, Stage['s']> = {
  SUCCESS: 's', NEUTRAL: 's', SKIPPED: 's',
  FAILURE: 'f', ERROR: 'f', TIMED_OUT: 'f', CANCELLED: 'f', ACTION_REQUIRED: 'f', STARTUP_FAILURE: 'f',
  IN_PROGRESS: 'w', QUEUED: 'w', PENDING: 'w', WAITING: 'w', EXPECTED: 'w', REQUESTED: 'w'
}
function stagesOf(nodes: Json[]): Stage[] {
  const by = new Map<string, Stage>()
  for (const n of nodes ?? []) {
    // à vérifier : forme exacte de `contexts` (CheckRun{name status conclusion} | StatusContext{context state}).
    const name = n.name ?? n.context
    if (!name) continue
    const raw = n.__typename === 'StatusContext' ? n.state : n.status === 'COMPLETED' ? n.conclusion : n.status
    const s = CONCLUSION[String(raw ?? '')] ?? 'n'
    const prev = by.get(name)
    if (!prev || RANK[s] < RANK[prev.s]) by.set(name, { name, s })
  }
  // ponytail: plafond de 12 étapes, les plus graves d'abord.
  return [...by.values()].sort((a, b) => RANK[a.s] - RANK[b.s]).slice(0, 12)
}

function toMr(p: Json, me: string): Mr {
  // à vérifier : forme exacte de `latestOpinionatedReviews` (nodes{state author{login}}).
  const reviews: Json[] = p.latestOpinionatedReviews?.nodes ?? []
  const approvedByMe = reviews.some((r) => r.state === 'APPROVED' && r.author?.login === me)
  const approved = p.reviewDecision === 'APPROVED' || (p.reviewDecision == null && reviews.some((r) => r.state === 'APPROVED'))
  const closing = p.closingIssuesReferences?.nodes?.[0]
  return {
    platform: 'github', ref: `#${p.number}`, repo: p.repository.name, id: p.number, url: p.url, title: p.title,
    author: p.author?.login ?? '', draft: !!p.isDraft, branch: p.headRefName ?? '',
    ticket: closing ? `${closing.repository.nameWithOwner}#${closing.number}` : null,
    stages: stagesOf(p.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? []),
    conflict: p.mergeStateStatus === 'DIRTY' || p.mergeable === 'CONFLICTING', // UNKNOWN = pas de conflit connu
    threads: (p.reviewThreads?.nodes ?? []).filter((t: Json) => !t.isResolved).length,
    missing: approved ? 0 : 1, approvedByMe
  }
}

const PR_DETAIL = `number title url isDraft headRefName author{login} repository{name nameWithOwner}
  mergeable mergeStateStatus reviewDecision reviewThreads(first:100){nodes{isResolved}}
  latestOpinionatedReviews(first:50){nodes{state author{login}}}
  commits(last:1){nodes{commit{statusCheckRollup{state contexts(first:100){nodes{__typename ... on CheckRun{name status conclusion} ... on StatusContext{context state}}}}}}}
  closingIssuesReferences(first:5){nodes{number repository{nameWithOwner}}}`

async function details(c: Ctx, found: { owner: string; repo: string; n: number }[], me: string): Promise<Mr[]> {
  const out: Mr[] = []
  // ponytail: lots de 10 PR par requête GraphQL (plafond de complexité) ; sans pagination au-delà de 100 PR par auteur.
  for (let i = 0; i < found.length; i += 10) {
    const batch = found.slice(i, i + 10)
    const q = `{ ${batch.map((f, k) => `p${k}: repository(owner:${lit(f.owner)}, name:${lit(f.repo)}) { pullRequest(number:${f.n}) { ${PR_DETAIL} } }`).join('\n')} }`
    const d = await gql(c, q)
    batch.forEach((_, k) => { const p = d[`p${k}`]?.pullRequest; if (p) out.push(toMr(p, me)) })
  }
  return out
}

async function searchOpen(c: Ctx, author: string): Promise<{ owner: string; repo: string; n: number }[]> {
  const q = ['is:pr', 'is:open', `author:${author}`, scopeQuery(c.conn.scope)].filter(Boolean).join(' ')
  // ponytail: une page de 100 résultats maximum par auteur.
  const r = await rest(c, `/search/issues?q=${encodeURIComponent(q)}&per_page=100`)
  return (r.items ?? []).map((i: Json) => {
    const [owner, repo] = repoFromUrl(i.repository_url).split('/')
    return { owner, repo, n: i.number as number }
  })
}

export const github: Adapter = {
  tickets: {
    async listMine(c) {
      // ponytail: une page de 100 issues maximum, sans suivre `Link: rel="next"`.
      const items: Json[] = await rest(c, '/issues?filter=assigned&state=open&per_page=100')
      return items.filter((i) => !i.pull_request && inScope(c.conn.scope, i.repository?.full_name ?? repoFromUrl(i.repository_url)))
        .map((i) => toTicket(c, i, i.repository?.full_name ?? repoFromUrl(i.repository_url)))
    },
    async getByKeys(c, keys) {
      const out: Ticket[] = []
      for (const k of keys) {
        const t = parseKey(k)
        if (!t) continue
        try {
          const i = await rest(c, `/repos/${t.owner}/${t.repo}/issues/${t.n}`)
          if (!i.pull_request) out.push(toTicket(c, i, `${t.owner}/${t.repo}`))
        } catch (e) { if (!(e instanceof HttpError && (e.status === 404 || e.status === 410))) throw e }
      }
      return out
    },
    async linkedMrs(c, ticket): Promise<LinkedMr[]> {
      const t = parseKey(ticket.key)
      if (!t) return []
      return linkedNodes(await gql(c, linkedQuery(t))).map((p) => {
        const state = p.state === 'OPEN' ? 'opened' : p.state === 'MERGED' ? 'merged' : 'closed'
        return state === 'opened' ? { url: p.url, state } : { url: p.url, state, closed: toClosed(p) }
      })
    },
    whoami
  },
  mrs: {
    async listOpen(c, authors) {
      const me = await whoami(c)
      const mineFound = await searchOpen(c, '@me')
      const teamFound = []
      for (const a of authors.filter((x) => x.toLowerCase() !== me.toLowerCase())) teamFound.push(...await searchOpen(c, a))
      const mine = await details(c, mineFound, me)
      const team = await details(c, teamFound, me)
      return { me, mine, team }
    },
    async searchClosed(c, key) {
      const t = parseKey(key)
      if (t) {
        return linkedNodes(await gql(c, linkedQuery(t))).filter((p) => p.state !== 'OPEN').slice(0, 10).map(toClosed)
      }
      const q = ['is:pr', 'is:closed', key, 'in:title', scopeQuery(c.conn.scope)].filter(Boolean).join(' ')
      const r = await rest(c, `/search/issues?q=${encodeURIComponent(q)}&per_page=10`)
      return (r.items ?? []).slice(0, 10).map((i: Json): ClosedMr => {
        const full = repoFromUrl(i.repository_url)
        return {
          ref: `#${i.number}`, repo: full.split('/')[1] ?? full, id: i.number, url: i.html_url, title: i.title,
          author: i.user?.login ?? '', branch: '', // la recherche ne donne pas la branche
          state: i.pull_request?.merged_at ? 'merged' : 'closed', at: i.pull_request?.merged_at ?? i.closed_at ?? ''
        }
      })
    },
    whoami
  },
  async search(c, kind, query) {
    if (kind === 'person') {
      // à vérifier : qualificatif `in:login` ; fonctionnement sur GHES
      const r = await rest(c, `/search/users?q=${encodeURIComponent(query)}+in:login&per_page=8`)
      const raw: Json[] = r.items ?? []
      // La recherche ne renvoie pas le nom affiché.
      return { items: raw.slice(0, 8).map((u): SearchItem => ({ value: u.login, label: u.login, hint: 'Utilisateur' })), truncated: raw.length >= 8 }
    }
    const x = query.toLowerCase()
    const desc = (d?: string) => (d ? `Dépôt · ${String(d).replace(/\s+/g, ' ').trim()}` : 'Dépôt')
    const repoItem = (r: Json): SearchItem => ({ value: r.full_name, label: r.full_name, hint: desc(r.description) })
    let orgs: Json[] = []
    let repos: Json[]
    // à vérifier : plafond de 100 dépôts (pas de pagination) ; fonctionnement avec un jeton fine-grained
    if (query.includes('/')) {
      const owner = encodeURIComponent(query.split('/')[0])
      try { repos = await rest(c, `/orgs/${owner}/repos?per_page=100&sort=pushed`) }
      catch (e) { if (e instanceof HttpError && e.status === 404) repos = await rest(c, `/users/${owner}/repos?per_page=100&sort=pushed`); else throw e }
    } else {
      [orgs, repos] = await Promise.all([
        rest(c, '/user/orgs?per_page=100'),
        rest(c, '/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member')
      ])
    }
    orgs = Array.isArray(orgs) ? orgs : []
    repos = Array.isArray(repos) ? repos : []
    const items: SearchItem[] = [
      ...orgs.filter((o) => String(o.login).toLowerCase().includes(x)).map((o) => ({ value: o.login, label: o.login, hint: 'Organisation' })),
      ...repos.filter((r) => String(r.full_name).toLowerCase().includes(x)).map(repoItem)
    ]
    return { items: items.slice(0, 8), truncated: orgs.length >= 100 || repos.length >= 100 || items.length > 8 }
  }
}
