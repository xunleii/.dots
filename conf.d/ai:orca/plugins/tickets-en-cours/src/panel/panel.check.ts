import { defineCheck, hostError } from 'orca/testing'
import { fixture } from '../fixture'
import { fixtureLong } from './fixture-long'

// Données de départ ; `brief.refresh` rend la même chose pour que la collecte simulée aboutisse.
const withBrief = (brief: unknown) => ({ requests: { 'brief.get': brief, 'brief.refresh': brief } as any })
export default defineCheck({
  defaut: { ...withBrief(fixture) },
  long: { ...withBrief(fixtureLong) },
  // Collecte en échec : le brief en cache reste affiché, la ligne d'état porte l'erreur.
  erreur: { requests: { 'brief.get': fixture, 'brief.refresh': () => { throw hostError('action_failed', 'GitLab : 401 jeton refusé') } } as any },
  // Aucune source configurée : état vide plein panneau.
  vide: { ...withBrief({ ...fixture, sources: [], mine: { tickets: [], loose: [] }, team: { tickets: [], loose: [] } }) }
})
