// Contrat des adaptateurs (R1). Un fichier par plateforme dans src/sources/, enregistré dans index.ts.
import type { ClosedMr, Connection, Mr, SearchItem, Ticket } from '../protocol'

export type Ctx = { conn: Connection; token: string; fetch: typeof fetch }
export type LinkedMr = { url: string; state: 'opened' | 'merged' | 'closed'; closed?: ClosedMr }

export type TicketSource = {
  /** Motif de clé de ticket de la plateforme (utilisé pour repérer les clés dans titres et branches). */
  keyPattern?: RegExp
  listMine(c: Ctx): Promise<Ticket[]>
  getByKeys(c: Ctx, keys: string[]): Promise<Ticket[]>
  linkedMrs?(c: Ctx, ticket: Ticket): Promise<LinkedMr[]>
  /** Identité de l'utilisateur sur cette connexion (sert aussi à `config.test`). */
  whoami(c: Ctx): Promise<string>
}
export type MrSource = {
  listOpen(c: Ctx, authors: string[]): Promise<{ me: string; mine: Mr[]; team: Mr[] }>
  searchClosed(c: Ctx, key: string): Promise<ClosedMr[]>
  whoami(c: Ctx): Promise<string>
}
export type Adapter = {
  tickets?: TicketSource; mrs?: MrSource
  /** Suggestions pour l'assistant ; indépendant des rôles. 8 éléments au plus. */
  search?(c: Ctx, kind: 'scope' | 'person', query: string): Promise<{ items: SearchItem[]; truncated: boolean }>
}
export type Adapters = Record<string, Adapter>
