// Adaptateur GitLab : tickets (issues REST) et MR (GraphQL).
import type { ClosedMr, Mr, SearchItem, Stage, Ticket } from '../protocol'
import type { Adapter, Ctx, LinkedMr } from './types'

const L = 'GitLab'
const fail = (status: number) =>
  new Error(`${L} : ${status === 401 ? 'token refusé (401)' : status === 403 ? 'accès refusé (403)' : status === 404 ? 'ressource introuvable (404)' : `erreur HTTP ${status}`}`)

// Jamais de token ni d'en-tête dans les messages : on ne relaie que le statut.
async function call(c: Ctx, path: string, body?: unknown): Promise<any> {
  let res: Response
  try {
    res = await c.fetch(`${c.conn.baseUrl}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'PRIVATE-TOKEN': c.token, Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
  } catch {
    throw new Error(`${L} : réseau indisponible`)
  }
  if (!res.ok) throw fail(res.status)
  return res.json()
}

async function gql(c: Ctx, query: string): Promise<any> {
  const r = await call(c, '/api/graphql', { query })
  if (r?.errors?.length) throw new Error(`${L} : requête GraphQL refusée (${String(r.errors[0]?.message ?? 'erreur').slice(0, 120)})`)
  return r?.data ?? {}
}

// Chemin relatif au plus long élément de `scope` qui le contient.
const repoOf = (c: Ctx, path: string) => {
  const s = c.conn.scope.filter((x) => path.startsWith(x + '/')).sort((a, b) => b.length - a.length)[0]
  return s ? path.slice(s.length + 1) : path
}
const q = (s: string) => JSON.stringify(s)
// ponytail: plafond de complexité GraphQL (300, mesuré 568 avec 10 alias) : 4 alias par requête max, soit 2 paires group+project ; requêtes en parallèle
const LOT = 2
const lots = <T>(a: T[]): T[][] => Array.from({ length: Math.ceil(a.length / LOT) }, (_, i) => a.slice(i * LOT, (i + 1) * LOT))
// Un élément de `scope` est un groupe ou un projet : on interroge les deux, l'un des deux renvoie null.
const ALIAS = /^[gp]\d+$/
const aliasNodes = (d: any): any[] => Object.keys(d).filter((k) => ALIAS.test(k)).flatMap((k) => d[k]?.mergeRequests?.nodes ?? [])
const uniqBy = <T>(a: T[], key: (x: T) => string): T[] => [...new Map(a.map((x) => [key(x), x])).values()]

const FRAG = `fragment M on MergeRequest { iid title webUrl draft sourceBranch approved approvalsLeft conflicts mergeStatusEnum
  resolvableDiscussionsCount resolvedDiscussionsCount
  author { username } project { fullPath } approvedBy { nodes { username } }
  headPipeline { status stages { nodes { name status } } } }`
const CLOSED_FRAG = 'fragment C on MergeRequest { iid title webUrl sourceBranch state mergedAt closedAt author { username } project { fullPath } }'

const STAGE: Record<string, Stage['s']> = {
  success: 's', failed: 'f', running: 'w', pending: 'w', preparing: 'w', manual: 'w', waiting_for_resource: 'w', scheduled: 'w'
}

function normMr(c: Ctx, m: any, me: string): Mr {
  const path = m.project?.fullPath ?? ''
  return {
    platform: 'gitlab',
    ref: `${path}!${m.iid}`, repo: repoOf(c, path), id: Number(m.iid), url: m.webUrl, title: m.title ?? '',
    author: m.author?.username ?? '', draft: !!m.draft, branch: m.sourceBranch ?? '', ticket: null,
    stages: (m.headPipeline?.stages?.nodes ?? []).map((s: any): Stage => ({ name: s.name, s: STAGE[String(s.status ?? '').toLowerCase()] ?? 'n' })),
    // ponytail: GitLab recalcule les conflits paresseusement ; CANNOT_BE_MERGED(_RECHECK) garde la dernière réponse connue
    conflict: !!m.conflicts || String(m.mergeStatusEnum ?? '').startsWith('CANNOT_BE_MERGED'),
    threads: (m.resolvableDiscussionsCount ?? 0) - (m.resolvedDiscussionsCount ?? 0),
    missing: m.approved ? 0 : (m.approvalsLeft ?? 0),
    approvedByMe: (m.approvedBy?.nodes ?? []).some((u: any) => u.username === me)
  }
}

function normClosed(c: Ctx, m: any): ClosedMr {
  const path = m.project?.fullPath ?? ''
  return {
    ref: `${path}!${m.iid}`, repo: repoOf(c, path), id: Number(m.iid), url: m.webUrl, title: m.title ?? '',
    author: m.author?.username ?? '', branch: m.sourceBranch ?? '', state: String(m.state).toLowerCase() === 'merged' ? 'merged' : 'closed',
    at: String(m.mergedAt ?? m.closedAt ?? '').slice(0, 10)
  }
}

const whoami = async (c: Ctx): Promise<string> => String((await call(c, '/api/v4/user')).username ?? '')

// Clé de ticket : `groupe/projet#iid`.
const parseKey = (key: string) => { const m = /^(.+)#(\d+)$/.exec(key); return m ? { path: m[1], iid: m[2] } : null }

function normIssue(c: Ctx, i: any): Ticket {
  // à vérifier : `references.full` selon la version de GitLab ; repli sur web_url (/groupe/projet/-/issues/12)
  const w = /^https?:\/\/[^/]+\/(.+?)\/-\/issues\/(\d+)/.exec(i.web_url ?? '')
  const key = i.references?.full ?? (w ? `${w[1]}#${w[2]}` : `#${i.iid}`)
  const label = (i.labels ?? []).find((l: any) => typeof l === 'string' && l.startsWith('status::'))
  const open = i.state === 'opened'
  return {
    key, title: i.title ?? '', url: i.web_url ?? '',
    status: label ? label.slice('status::'.length) : open ? 'Ouvert' : 'Fermé',
    cat: open ? 'In Progress' : 'Done', // R5 : catégories lues par logic.js
    source: c.conn.id,
    // à vérifier : champ `epic` (GitLab Premium/Ultimate seulement) ; absent sur l'offre gratuite
    epic: i.epic?.web_url ? { key: `&${i.epic.iid}`, name: i.epic.title ?? '', url: i.epic.web_url } : null,
    mrs: [], closed: []
  }
}

const inScope = (c: Ctx, key: string) => !c.conn.scope.length || c.conn.scope.some((s) => key === s || key.startsWith(s + '/'))

export const gitlab: Adapter = {
  tickets: {
    async listMine(c) {
      // ponytail: une page de 100 max, pas de pagination (x-next-page)
      const r = await call(c, '/api/v4/issues?scope=assigned_to_me&state=opened&per_page=100')
      return (Array.isArray(r) ? r : []).map((i) => normIssue(c, i)).filter((t) => inScope(c, t.key))
    },
    async getByKeys(c, keys) {
      const out = await Promise.all(keys.map(async (k) => {
        const p = parseKey(k)
        if (!p) return null
        try { return normIssue(c, await call(c, `/api/v4/projects/${encodeURIComponent(p.path)}/issues/${p.iid}`)) }
        catch (e) { if (/\(404\)/.test(String((e as Error).message))) return null; throw e }
      }))
      return out.filter((t): t is Ticket => !!t)
    },
    async linkedMrs(c, ticket): Promise<LinkedMr[]> {
      const p = parseKey(ticket.key)
      if (!p) return []
      const r = await call(c, `/api/v4/projects/${encodeURIComponent(p.path)}/issues/${p.iid}/related_merge_requests`)
      return (Array.isArray(r) ? r : []).map((m: any): LinkedMr => {
        const state = m.state === 'merged' ? 'merged' : m.state === 'closed' || m.state === 'locked' ? 'closed' : 'opened'
        if (state === 'opened') return { url: m.web_url, state }
        // à vérifier : `references.full` (groupe/projet!iid) sur la version de l'instance
        const path = String(m.references?.full ?? '').replace(/!\d+$/, '') || p.path
        return {
          url: m.web_url, state,
          closed: {
            ref: `${path}!${m.iid}`, repo: repoOf(c, path), id: Number(m.iid), url: m.web_url, title: m.title ?? '',
            author: m.author?.username ?? '', branch: m.source_branch ?? '', state, at: String(m.merged_at ?? m.closed_at ?? '').slice(0, 10)
          }
        }
      })
    },
    whoami
  },
  mrs: {
    async listOpen(c, authors) {
      // Sans périmètre, pas de requête d'équipe.
      const pairs = authors.flatMap((u) => c.conn.scope.map((s) => [u, s] as const))
      const args = (u: string) => `state: opened, authorUsername: ${q(u)}, first: 50`
      const batches = lots(pairs).map((b) => b.map(([u, s], i) =>
        `g${i}: group(fullPath: ${q(s)}) { mergeRequests(${args(u)}, includeSubgroups: true) { nodes { ...M } } } ` +
        `p${i}: project(fullPath: ${q(s)}) { mergeRequests(${args(u)}) { nodes { ...M } } }`).join(' '))
      // currentUser dans sa propre requête (first: 100 pèse lourd dans la complexité)
      const [d0, ...ds] = await Promise.all([
        gql(c, `${FRAG} query { currentUser { username authoredMergeRequests(state: opened, first: 100) { nodes { ...M } } } }`),
        ...batches.map((b) => gql(c, `${FRAG} query { ${b} }`))
      ])
      const me = String(d0.currentUser?.username ?? '')
      const mine = (d0.currentUser?.authoredMergeRequests?.nodes ?? []).map((m: any) => normMr(c, m, me))
      const team = uniqBy(ds.flatMap(aliasNodes).map((m: any) => normMr(c, m, me)), (m) => m.ref)
      return { me, mine, team }
    },
    async searchClosed(c, key) {
      if (!c.conn.scope.length) return [] // ponytail: sans périmètre, pas de recherche de MR fermées
      const args = `search: ${q(key)}, state: all, first: 10, sort: MERGED_AT_DESC`
      const ds = await Promise.all(lots(c.conn.scope).map((b) => gql(c, `${CLOSED_FRAG} query { ${b.map((s, i) =>
        `g${i}: group(fullPath: ${q(s)}) { mergeRequests(${args}, includeSubgroups: true) { nodes { ...C } } } ` +
        `p${i}: project(fullPath: ${q(s)}) { mergeRequests(${args}) { nodes { ...C } } }`).join(' ')} }`)))
      return uniqBy(ds.flatMap(aliasNodes).filter((m: any) => String(m.state).toLowerCase() !== 'opened').map((m: any) => normClosed(c, m)), (m) => m.ref)
        .sort((a, b) => b.at.localeCompare(a.at)).slice(0, 10)
    },
    whoami
  },
  async search(c, kind, query) {
    const s = encodeURIComponent(query)
    const desc = (what: string, d?: string) => (d ? `${what} · ${String(d).replace(/\s+/g, ' ').trim()}` : what)
    if (kind === 'scope') {
      // à vérifier : `all_available=true` (groupes), `search_namespaces=true` (projets), recherche sur le chemin d'un sous-groupe
      const [gr, pr] = await Promise.all([
        call(c, `/api/v4/groups?search=${s}&all_available=true&per_page=5`),
        call(c, `/api/v4/projects?search=${s}&search_namespaces=true&membership=true&simple=true&per_page=5&order_by=last_activity_at`)
      ])
      const groups: any[] = Array.isArray(gr) ? gr : []
      const projects: any[] = Array.isArray(pr) ? pr : []
      const items: SearchItem[] = [
        ...groups.map((x) => ({ value: String(x.full_path), label: String(x.full_path), hint: desc('Groupe', x.description) })),
        ...projects.map((x) => ({ value: String(x.path_with_namespace), label: String(x.path_with_namespace), hint: desc('Projet', x.description) }))
      ]
      return { items: items.slice(0, 8), truncated: groups.length >= 5 || projects.length >= 5 || items.length > 8 }
    }
    // à vérifier : `members/all` (membres directs et hérités) ; recherche d'utilisateurs limitée aux noms publics sur gitlab.com
    const lists: any[][] = c.conn.scope.length
      ? await Promise.all(c.conn.scope.map(async (p) => {
        const e = encodeURIComponent(p)
        try { return await call(c, `/api/v4/groups/${e}/members/all?query=${s}&per_page=8`) }
        catch (err) { if (/\(404\)/.test(String((err as Error).message))) return call(c, `/api/v4/projects/${e}/members/all?query=${s}&per_page=8`); throw err }
      }))
      : [await call(c, `/api/v4/users?search=${s}&active=true&per_page=8`)]
    const users = uniqBy(lists.flatMap((l) => (Array.isArray(l) ? l : [])), (u) => String(u.username))
    return {
      items: users.slice(0, 8).map((u): SearchItem => ({ value: String(u.username), label: String(u.username), hint: String(u.name ?? '') })),
      truncated: lists.some((l) => Array.isArray(l) && l.length >= 8) || users.length > 8
    }
  }
}
