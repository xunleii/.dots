// Collecte (R5, R6) : les adaptateurs font les appels HTTP ; ici : orchestration, liaison ticket -> MR, arbres Moi / Équipe.
import type { OrcaWorkerApi } from 'orca/worker'
import type { Brief, ClosedMr, Connection, Mr, SourceStatus, Ticket } from './protocol'
import type { Adapters, Ctx, LinkedMr } from './sources/types'
import { loadConnections } from './config'

const CONCURRENCY = 5
const CLOSED_MAX = 10 // défaut du réglage closed.perTicket
const fail = (msg: string) => Object.assign(new Error(msg), { code: 'action_failed' })

/** Exécute `fn` sur chaque élément, `n` à la fois. */
async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]) }
  }))
  return out
}

const normUrl = (u: string) => u.split(/[?#]/)[0].replace(/\/+$/, '').toLowerCase()

/** Première clé trouvée dans le titre puis dans la branche (insensible à la casse), en majuscules. */
function keyIn(mr: Pick<Mr, 'title' | 'branch'>, patterns: RegExp[]): string | null {
  for (const text of [mr.title, mr.branch])
    for (const p of patterns) { const m = new RegExp(p.source, 'i').exec(text ?? ''); if (m) return m[0].toUpperCase() }
  return null
}

/** Clés de tickets citées par les MR : `Mr.ticket` s'il est connu, sinon le repli par motif de clé. */
export function citedKeys(mrs: Mr[], patterns: RegExp[]): string[] {
  return [...new Set(mrs.map((m) => m.ticket ?? keyIn(m, patterns)).filter((k): k is string => !!k))]
}

/**
 * Liaison ticket -> MR (R6), pure. Ordre : lien natif, puis `Mr.ticket` fourni par l'adaptateur, puis repli par motif de clé (titre, branche).
 * Une MR n'est rattachée qu'à un seul ticket. Les liens natifs vers des MR mergées ou fermées alimentent `closed`.
 * @param native clé de ticket -> liens natifs (`linkedMrs`)
 */
export function linkMrs(tickets: Ticket[], mrs: Mr[], native: Record<string, LinkedMr[]>, patterns: RegExp[] = []): { tickets: Ticket[]; loose: Mr[] } {
  const byKey = new Map(tickets.map((t) => [t.key.toUpperCase(), t.key]))
  const owner = new Map<Mr, string>()
  const byUrl = new Map(mrs.map((m) => [normUrl(m.url), m]))
  const closed = new Map<string, ClosedMr[]>()
  for (const t of tickets) {
    for (const l of native[t.key] ?? []) {
      if (l.state !== 'opened') { if (l.closed) closed.set(t.key, [...(closed.get(t.key) ?? []), l.closed]); continue }
      const m = byUrl.get(normUrl(l.url))
      if (m && !owner.has(m)) owner.set(m, t.key)
    }
  }
  for (const m of mrs) {
    if (owner.has(m)) continue
    const k = (m.ticket && byKey.get(m.ticket.toUpperCase())) || byKey.get(keyIn(m, patterns) ?? '')
    if (k) owner.set(m, k)
  }
  return {
    tickets: tickets.map((t) => {
      const own = [...(t.closed ?? []), ...(closed.get(t.key) ?? [])]
      return { ...t, mrs: mrs.filter((m) => owner.get(m) === t.key).map((m) => ({ ...m, ticket: t.key })), closed: [...new Map(own.map((c) => [c.url, c])).values()] }
    }),
    loose: mrs.filter((m) => !owner.has(m))
  }
}

type Entry = { conn: Connection; ctx: Ctx }

export async function collect(orca: OrcaWorkerApi, adapters: Adapters, fetchFn: typeof fetch): Promise<Brief> {
  const conns = await loadConnections(orca)
  const status = new Map<string, SourceStatus>(conns.map((c) => [c.id, { id: c.id, name: c.name, ok: true }]))
  const tokens = new Map<string, string>()
  const mark = (c: Connection, e: unknown) => {
    const s = status.get(c.id)!
    if (!s.ok) return
    const tok = tokens.get(c.id) ?? ''
    const msg = e instanceof Error ? e.message : 'échec'
    s.ok = false; s.error = tok ? msg.split(tok).join('***') : msg
  }

  const entries: Entry[] = []
  for (const conn of conns) {
    const token = (await orca.secrets.get(`token.${conn.id}`)) ?? ''
    tokens.set(conn.id, token)
    if (!token) mark(conn, new Error('Token manquant.'))
    else if (!adapters[conn.platform]) mark(conn, new Error('Plateforme non prise en charge.'))
    else entries.push({ conn, ctx: { conn, token, fetch: fetchFn } })
  }
  const tsrc = entries.filter((e) => e.conn.roles.includes('tickets') && adapters[e.conn.platform].tickets)
  const msrc = entries.filter((e) => e.conn.roles.includes('mrs') && adapters[e.conn.platform].mrs)

  // 1. Sources de tickets et de MR en parallèle ; une panne n'arrête pas les autres.
  const [tr, mr] = await Promise.all([
    Promise.allSettled(tsrc.map((e) => adapters[e.conn.platform].tickets!.listMine(e.ctx))),
    Promise.allSettled(msrc.map((e) => adapters[e.conn.platform].mrs!.listOpen(e.ctx, e.conn.team)))
  ])
  const assigned = new Map<string, Ticket>()
  tr.forEach((r, i) => r.status === 'fulfilled' ? r.value.forEach((t) => assigned.has(t.key) || assigned.set(t.key, t)) : mark(tsrc[i].conn, r.reason))
  const me: string[] = []
  const mine: Mr[] = [], team: Mr[] = []
  mr.forEach((r, i) => {
    if (r.status === 'rejected') return mark(msrc[i].conn, r.reason)
    if (r.value.me && !me.includes(r.value.me)) me.push(r.value.me)
    mine.push(...r.value.mine); team.push(...r.value.team)
  })
  if (status.size && [...status.values()].every((s) => !s.ok))
    throw fail([...status.values()].map((s) => `${s.name} : ${s.error}`).join(' ; '))

  // 2. Tickets cités par une MR et absents de mes tickets.
  const patterns = [...new Set(tsrc.map((e) => adapters[e.conn.platform].tickets!.keyPattern).filter((p): p is RegExp => !!p))]
  const seen = new Set<string>()
  const mrs = [...mine, ...team].filter((m) => !seen.has(m.url) && seen.add(m.url))
  const have = new Set([...assigned.keys()].map((k) => k.toUpperCase()))
  const wanted = citedKeys(mrs, patterns).filter((k) => !have.has(k.toUpperCase()))
  const cited = new Map<string, Ticket>()
  // Un motif de clé route vers les sources qui le portent (Jira) ; les autres clés vont aux sources sans motif (GitLab, GitHub).
  const routes = new Map<Entry, string[]>()
  for (const k of wanted) {
    const hit = tsrc.filter((e) => { const p = adapters[e.conn.platform].tickets!.keyPattern; return p ? new RegExp(`^(?:${p.source})$`, 'i').test(k) : false })
    for (const e of hit.length ? hit : tsrc.filter((e) => !adapters[e.conn.platform].tickets!.keyPattern)) routes.set(e, [...(routes.get(e) ?? []), k])
  }
  await Promise.all([...routes].map(async ([e, keys]) => {
    try { for (const t of await adapters[e.conn.platform].tickets!.getByKeys(e.ctx, keys)) cited.has(t.key) || cited.set(t.key, t) }
    catch (err) { mark(e.conn, err) }
  }))
  for (const k of wanted) {
    if ([...cited.keys()].some((x) => x.toUpperCase() === k.toUpperCase())) continue
    // ponytail: ticket introuvable : fiche vide, comme l'ancien script ; l'URL /browse/ vaut pour les sources à motif de clé (Jira)
    const e = tsrc.find((e) => adapters[e.conn.platform].tickets!.keyPattern?.test(k))
    cited.set(k, { key: k, title: '', url: e ? `${e.conn.baseUrl}/browse/${k}` : '', status: '?', cat: '?', source: e?.conn.id ?? '', epic: null, mrs: [], closed: [] })
  }
  const all = [...assigned.values(), ...cited.values()]

  // 3. Liens natifs (facultatifs : une panne ne bloque pas, le repli par clé prend le relais).
  const native: Record<string, LinkedMr[]> = {}
  const bySource = (t: Ticket) => tsrc.find((e) => e.conn.id === t.source)
  await pool(all, CONCURRENCY, async (t) => {
    const e = bySource(t), src = e && adapters[e.conn.platform].tickets!
    if (!e || !src?.linkedMrs) return
    try { native[t.key] = await src.linkedMrs(e.ctx, t) } catch (err) { mark(e.conn, err) }
  })
  const linked = linkMrs(all, mrs, native, patterns)

  // 4. MR fermées : liens natifs d'abord, sinon recherche par clé sur chaque source de MR (une clé par appel, 5 en parallèle).
  const tickets = new Map(linked.tickets.map((t) => [t.key, t]))
  const closedMax = Number((await orca.settings.get('closed.perTicket')) ?? CLOSED_MAX)
  const wantClosed = closedMax ? linked.tickets.filter((t) => !t.closed.length) : []
  await pool(wantClosed, CONCURRENCY, async (t) => {
    const found = (await Promise.all(msrc.map(async (e) => {
      try { return await adapters[e.conn.platform].mrs!.searchClosed(e.ctx, t.key) } catch (err) { mark(e.conn, err); return [] as ClosedMr[] }
    }))).flat()
    t.closed = [...new Map(found.map((c) => [c.url, c])).values()].sort((a, b) => b.at.localeCompare(a.at)).slice(0, closedMax)
  })

  // 5. Arbres. Moi : mes tickets + ceux de mes MR ; MR de collègues sur mes tickets incluses. Équipe : MR de l'équipe.
  const tree = (list: Mr[], base: string[]) => {
    const keys = [...new Set([...base, ...list.flatMap((m) => (m.ticket && tickets.has(m.ticket) ? [m.ticket] : []))])]
    return {
      tickets: keys.map((k) => ({ ...tickets.get(k)!, mrs: list.filter((m) => m.ticket === k) })),
      loose: list.filter((m) => !m.ticket || !tickets.has(m.ticket))
    }
  }
  const owner = new Map(linked.tickets.flatMap((t) => t.mrs.map((m) => [m.url, t.key] as const)))
  const relink = (m: Mr): Mr => ({ ...m, ticket: owner.get(m.url) ?? null })
  const mineL = mine.map(relink), teamL = team.map(relink)
  const mineSet = new Set(mineL.map((m) => m.url))
  const mineTree = tree(
    [...mineL, ...teamL.filter((m) => !mineSet.has(m.url) && m.ticket && assigned.has(m.ticket))],
    [...assigned.keys()])
  return { generatedAt: Date.now(), me, sources: [...status.values()], mine: mineTree, team: tree(teamL, []) }
}
