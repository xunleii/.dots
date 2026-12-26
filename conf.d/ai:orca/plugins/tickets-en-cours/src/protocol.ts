// Contrat panneau <-> worker (src/panel/panel.js, src/worker.ts).
export type Stage = { name: string; s: 's' | 'w' | 'f' | 'n' }
export type Role = 'tickets' | 'mrs'
export type Connection = {
  id: string; platform: string; name: string; baseUrl: string; roles: Role[]
  scope: string[]; email?: string; team: string[]
}
/** Connexion telle que renvoyée au panneau : jamais le token, seulement sa présence. */
export type ConnectionView = Connection & { hasToken: boolean }
/** Saisie d'une connexion : `id` absent = création, présent = remplacement. */
export type ConnectionInput = Omit<Connection, 'id' | 'baseUrl' | 'scope' | 'team'> & { id?: string; baseUrl?: string; scope?: string[]; team?: string[] }
export type ConfigState = { connections: ConnectionView[]; protection: 'os-keyring' | 'unavailable' }
export type TestResult = { ok: true; user: string } | { ok: false; message: string }
export type SearchItem = { value: string; label: string; hint?: string }
export type SearchResult =
  | { ok: true; items: SearchItem[]; truncated: boolean }
  | { ok: false; reason: 'auth' | 'forbidden' | 'network' | 'other'; message: string }
export type SourceStatus = { id: string; name: string; ok: boolean; error?: string }
export type Mr = {
  platform: string
  ref: string; repo: string; id: number; url: string; title: string; author: string; draft: boolean
  branch: string; ticket: string | null; stages: Stage[]; conflict: boolean; threads: number
  missing: number; approvedByMe: boolean
}
export type ClosedMr = { ref: string; repo: string; id: number; url: string; title: string; author: string; branch: string; state: 'merged' | 'closed'; at: string }
export type Ticket = {
  key: string; title: string; url: string; status: string; cat: string
  /** Id de la connexion d'où vient le ticket. */
  source: string
  epic: { key: string; name: string; url: string } | null; mrs: Mr[]
  /** MR mergées ou fermées trouvées par recherche de la clé (10 dernières). */
  closed: ClosedMr[]
}
export type Tree = { tickets: Ticket[]; loose: Mr[] }
export type Brief = { generatedAt: number; me: string[]; sources: SourceStatus[]; mine: Tree; team: Tree }
export type OpenInput =
  | { kind: 'ticket'; key: string; title: string }
  | { kind: 'mr'; url: string; ref: string; branch: string; ticket: string | null; title: string }

declare module 'orca' {
  interface PluginRequests {
    'brief.get': { output: Brief | null }
    'brief.refresh': { output: Brief }
    /** Bouton Claude : lance un Claude dans le floating workspace, qui passe par Orca Strateur. */
    'config.get': { output: ConfigState }
    'config.save': { input: { connection: ConnectionInput; token?: string }; output: ConfigState }
    'config.remove': { input: { id: string }; output: ConfigState }
    'config.test': { input: { id: string } | { connection: ConnectionInput; token?: string }; output: TestResult }
    /** Suggestions de l'assistant : périmètre (groupes, projets, dépôts) ou personne. */
    'config.search': { input: { kind: 'scope' | 'person'; connection: ConnectionInput; token?: string; query: string }; output: SearchResult }
    'claude.open': { input: OpenInput; output: { message: string } }
  }
  interface PluginPanelEvents {
    'brief.updated': Brief
  }
}
