// Adaptateur Jira Cloud : tickets seulement (REST v3). Auth Basic e-mail:token.
import type { SearchItem, Ticket } from '../protocol'
import type { Adapter, Ctx, LinkedMr } from './types'

const L = 'Jira'
const fail = (status: number) =>
  new Error(`${L} : ${status === 401 ? 'token refusé (401)' : status === 403 ? 'accès refusé (403)' : status === 404 ? 'ressource introuvable (404)' : `erreur HTTP ${status}`}`)

const b64 = (s: string) => (typeof Buffer !== 'undefined' ? Buffer.from(s).toString('base64') : btoa(s))

async function get(c: Ctx, path: string): Promise<any> {
  let res: Response
  try {
    res = await c.fetch(`${c.conn.baseUrl}${path}`, {
      method: 'GET', headers: { Authorization: `Basic ${b64(`${c.conn.email ?? ''}:${c.token}`)}`, Accept: 'application/json' }
    })
  } catch {
    throw new Error(`${L} : réseau indisponible`)
  }
  if (!res.ok) throw fail(res.status)
  return res.json()
}

const KEY = /^[A-Z][A-Z0-9_]+-\d+$/i
const PROJECT = /^[A-Z][A-Z0-9_]*$/i

// ponytail: une page de 100 max, pas de nextPageToken
async function search(c: Ctx, jql: string): Promise<Ticket[]> {
  const r = await get(c, `/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&fields=summary,status,parent&maxResults=100`)
  return (r?.issues ?? []).map((i: any): Ticket => {
    const f = i.fields ?? {}
    // à vérifier : `status.statusCategory.name` et `parent.fields` (summary, issuetype) sur l'instance réelle
    const p = f.parent
    const isEpic = p?.fields?.issuetype?.name === 'Epic'
    return {
      key: i.key, title: f.summary ?? '', url: `${c.conn.baseUrl}/browse/${i.key}`,
      status: f.status?.name ?? '?', cat: f.status?.statusCategory?.name ?? '?',
      source: c.conn.id,
      epic: isEpic ? { key: p.key, name: p.fields?.summary ?? '', url: `${c.conn.baseUrl}/browse/${p.key}` } : null,
      mrs: [], closed: []
    }
  })
}

/** Filtre d'affichage de l'ancien script : Ready et au-delà (en cours, review, bloqué, terminé), pas Canceled. Un statut inconnu est masqué, sans planter. */
export const jiraVisible = (t: Pick<Ticket, 'status' | 'cat'>) =>
  t.status === 'Ready' || ((t.cat === 'In Progress' || t.cat === 'Done') && t.status !== 'Canceled')

export const jira: Adapter = {
  tickets: {
    keyPattern: /[A-Z][A-Z0-9]+-\d+/i,
    async listMine(c) {
      const projects = c.conn.scope.filter((p) => PROJECT.test(p))
      const scope = projects.length ? ` AND project in (${projects.join(', ')})` : ''
      // ORDER BY doit rester en fin de requête
      const all = await search(c, `assignee = currentUser() AND statusCategory != Done${scope} ORDER BY updated DESC`)
      // Le critère « MR ouverte garde le ticket visible » n'est pas connu ici : T4 le réapplique via getByKeys.
      return all.filter(jiraVisible)
    },
    async getByKeys(c, keys) {
      const ok = keys.filter((k) => KEY.test(k))
      return ok.length ? search(c, `key in (${ok.join(', ')})`) : []
    },
    async linkedMrs(c, ticket): Promise<LinkedMr[]> {
      if (!KEY.test(ticket.key)) return []
      const r = await get(c, `/rest/api/3/issue/${ticket.key}/remotelink`)
      // à vérifier : l'instance dépose-t-elle les MR dans remotelink ? État inconnu : `opened` par défaut.
      return (Array.isArray(r) ? r : [])
        .map((l: any) => String(l?.object?.url ?? ''))
        .filter((u) => /\/(merge_requests|pull)\/\d+/.test(u))
        .map((url): LinkedMr => ({ url, state: 'opened' }))
    },
    async whoami(c) {
      // à vérifier : `emailAddress` peut être masqué par la confidentialité ; displayName en repli
      const r = await get(c, '/rest/api/3/myself')
      return String(r?.displayName ?? r?.emailAddress ?? '')
    }
  },
  async search(c, kind, query) {
    if (kind === 'person') return { items: [], truncated: false } // pas d'équipe pour Jira
    // à vérifier : paramètres `query`, `maxResults`, `orderBy` et champ `isLast` (non rejoués sur une instance)
    const r = await get(c, `/rest/api/3/project/search?query=${encodeURIComponent(query)}&maxResults=8&orderBy=key`)
    const items = (r?.values ?? []).slice(0, 8).map((p: any): SearchItem => ({ value: String(p.key), label: String(p.key), hint: String(p.name ?? '') }))
    return { items, truncated: r?.isLast === false }
  }
}
