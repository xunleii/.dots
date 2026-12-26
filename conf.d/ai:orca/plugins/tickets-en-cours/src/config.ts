// Configuration des connexions (R2, R3) : config.v1 dans storage, token.<id> dans secrets.
import type { OrcaWorkerApi } from 'orca/worker'
import type { ConfigState, Connection, ConnectionInput, SearchResult, TestResult } from './protocol'
import type { Adapters, Ctx } from './sources/types'
import { validateConnection } from './platforms.js'

const KEY = 'config.v1'
const tokenKey = (id: string) => `token.${id}`
const bad = (message: string) => Object.assign(new Error(message), { code: 'invalid_params' })
const failed = (message: string) => Object.assign(new Error(message), { code: 'action_failed' })

export async function loadConnections(orca: OrcaWorkerApi): Promise<Connection[]> {
  const v = (await orca.storage.get(KEY)) as { connections?: Connection[] } | null
  return v?.connections ?? []
}

const protectionOf = async (orca: OrcaWorkerApi): Promise<ConfigState['protection']> => {
  try { return (await orca.host.call('secrets.protection')).status } catch { return 'unavailable' }
}

async function state(orca: OrcaWorkerApi): Promise<ConfigState> {
  const conns = await loadConnections(orca)
  const connections = await Promise.all(conns.map(async (c) => ({ ...c, hasToken: !!(await orca.secrets.get(tokenKey(c.id))) })))
  return { connections, protection: await protectionOf(orca) }
}

const redact = (text: string, token: string) => (token ? text.split(token).join('***') : text)

function check(input: ConnectionInput | undefined, existing: Connection[], tokenGiven: boolean): Connection {
  const r = validateConnection(input, existing, tokenGiven)
  if (!r.ok) throw bad(r.errors.map((e: { field: string; message: string }) => `${e.field} : ${e.message}`).join(' ; '))
  return r.value as Connection
}

export function registerConfig(orca: OrcaWorkerApi, adapters: Adapters, fetchFn: typeof fetch = fetch): void {
  orca.panels.handle('config.get', () => state(orca))

  orca.panels.handle('config.save', async (input) => {
    const token = (input?.token ?? '').trim()
    const conns = await loadConnections(orca)
    const conn = check(input?.connection, conns, !!token)
    if (token && (await protectionOf(orca)) === 'unavailable')
      throw failed('Stockage sécurisé indisponible sur ce système : le token ne peut pas être enregistré (aucun repli en clair).')
    // Le token d'abord : s'il échoue, la config n'est pas modifiée.
    if (token) {
      try { await orca.secrets.set(tokenKey(conn.id), token) } catch { throw failed('Échec de l\'enregistrement du token dans le stockage sécurisé.') }
    }
    await orca.storage.set(KEY, { connections: [...conns.filter((c) => c.id !== conn.id), conn] })
    return state(orca)
  })

  orca.panels.handle('config.remove', async (input) => {
    const id = input?.id
    const conns = await loadConnections(orca)
    if (!conns.some((c) => c.id === id)) throw bad('Connexion inconnue.')
    await orca.secrets.delete(tokenKey(id))
    await orca.storage.set(KEY, { connections: conns.filter((c) => c.id !== id) })
    return state(orca)
  })

  orca.panels.handle('config.test', async (input): Promise<TestResult> => {
    const conns = await loadConnections(orca)
    let token = ''
    let conn: Connection
    if (input && 'connection' in input) {
      token = (input.token ?? '').trim()
      // Les doublons de nom ne comptent pas pour un test : on valide contre les autres connexions seulement.
      conn = check(input.connection, conns.filter((c) => c.id !== input.connection?.id), !!token)
      if (!token && input.connection?.id) token = (await orca.secrets.get(tokenKey(input.connection.id))) ?? ''
    } else {
      const found = conns.find((c) => c.id === (input as { id?: string } | undefined)?.id)
      if (!found) throw bad('Connexion inconnue.')
      conn = found
      token = (await orca.secrets.get(tokenKey(conn.id))) ?? ''
    }
    if (!token) return { ok: false, message: 'Aucun token enregistré pour cette connexion.' }
    const adapter = adapters[conn.platform]
    const src = conn.roles.includes('tickets') && adapter?.tickets ? adapter.tickets : conn.roles.includes('mrs') ? adapter?.mrs : undefined
    if (!src) return { ok: false, message: 'Aucun adaptateur pour cette plateforme et ces rôles.' }
    const ctx: Ctx = { conn, token, fetch: fetchFn }
    try {
      return { ok: true, user: String(await src.whoami(ctx)) }
    } catch (e) {
      return { ok: false, message: redact(e instanceof Error ? e.message : 'échec', token) }
    }
  })

  orca.panels.handle('config.search', async (input): Promise<SearchResult> => {
    const kind = input?.kind
    if (kind !== 'scope' && kind !== 'person') throw bad('kind : scope ou person attendu.')
    const query = String(input?.query ?? '').trim()
    if (query.length < 1 || query.length > 100) throw bad('query : 1 à 100 caractères.')
    const draft = input?.connection
    const conns = await loadConnections(orca)
    // Le périmètre se cherche avant d'être choisi : on valide sans lui (un périmètre factice le rend non vide), puis on le remet.
    const scope = (Array.isArray(draft?.scope) ? draft.scope : []).map((s) => String(s).trim()).filter(Boolean)
    const r = validateConnection({ ...draft, scope: scope.length ? scope : ['-'] }, conns.filter((c) => c.id !== draft?.id), true)
    if (!r.ok) throw bad(r.errors.map((e: { field: string; message: string }) => `${e.field} : ${e.message}`).join(' ; '))
    const conn: Connection = { ...(r.value as Connection), scope }
    if (query.length < (conn.platform === 'jira' ? 1 : 2)) throw bad('query : 2 caractères au minimum.')
    const token = (input.token ?? '').trim() || ((await orca.secrets.get(tokenKey(conn.id))) ?? '')
    if (!token) return { ok: false, reason: 'auth', message: 'Aucun token enregistré pour cette connexion.' }
    const adapter = adapters[conn.platform]
    if (!adapter?.search) return { ok: false, reason: 'other', message: 'Aucun adaptateur pour cette plateforme.' }
    try {
      return { ok: true, ...(await adapter.search({ conn, token, fetch: fetchFn }, kind, query)) }
    } catch (e) {
      const m = e instanceof Error ? e.message : 'échec'
      const reason = /\(401\)/.test(m) ? 'auth' : /\(403\)|limite de débit/.test(m) ? 'forbidden' : /réseau/.test(m) ? 'network' : 'other'
      return { ok: false, reason, message: redact(m, token) }
    }
  })
}
