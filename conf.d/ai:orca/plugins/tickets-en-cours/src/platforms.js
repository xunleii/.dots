// Métadonnées et validation des plateformes. JS pur, sans import : importé par le worker ET le panneau.
const norm = (u) => u.replace(/\/+$/, '')
export const PLATFORMS = {
  gitlab: {
    label: 'GitLab', roles: ['tickets', 'mrs'], defaultBaseUrl: 'https://gitlab.com', needsEmail: false,
    scopeLabel: 'Groupes ou projets', scopeHint: 'Chemins de groupe ou de projet, ex. groupe/sous-groupe',
    mrSigil: '!',
    tokenUrl: (baseUrl) => `${norm(baseUrl || 'https://gitlab.com')}/-/user_settings/personal_access_tokens?name=Orca+-+Issue+%26+PR&scopes=read_api`,
    tokenHelp: 'Jeton d\'accès personnel avec le droit read_api (lecture seule).'
  },
  github: {
    label: 'GitHub', roles: ['tickets', 'mrs'], defaultBaseUrl: 'https://github.com', needsEmail: false,
    scopeLabel: 'Organisations ou dépôts', scopeHint: 'owner ou owner/repo, ex. acme ou acme/api',
    mrSigil: '#',
    tokenUrl: () => 'https://github.com/settings/personal-access-tokens/new?name=Orca+-+Issue+%26+PR',
    tokenHelp: 'Jeton fine-grained en lecture seule : Issues, Pull requests et Metadata (read).'
  },
  jira: {
    label: 'Jira', roles: ['tickets'], defaultBaseUrl: '', needsEmail: true,
    scopeLabel: 'Projets', scopeHint: 'Clés de projet, ex. PROJ',
    mrSigil: '#',
    tokenUrl: () => 'https://id.atlassian.com/manage-profile/security/api-tokens',
    tokenHelp: 'Jeton d\'API Atlassian ; l\'e-mail du compte est utilisé avec lui (authentification Basic).'
  }
}

export function slugify(name) {
  return String(name ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

const list = (v) => (Array.isArray(v) ? v : []).map((s) => String(s).trim()).filter(Boolean)
const host = (u) => { try { return new URL(u).host } catch { return '' } }

/**
 * Valide et normalise une connexion (R2). `existing` = toutes les connexions déjà enregistrées.
 * `tokenGiven` = un token non vide accompagne la saisie.
 * Renvoie { ok, errors: [{field, message}], value } ; `value` n'est fourni que si ok.
 */
export function validateConnection(input, existing = [], tokenGiven = false) {
  const errors = []
  const err = (field, message) => errors.push({ field, message })
  const i = input ?? {}
  const name = String(i.name ?? '').trim()
  const p = PLATFORMS[i.platform]
  const prev = i.id ? existing.find((c) => c.id === i.id) : undefined

  if (!p) err('platform', 'Plateforme inconnue : choisir GitLab, GitHub ou Jira.')
  if (!name) err('name', 'Le nom est obligatoire.')
  const id = prev ? prev.id : slugify(name)
  if (name && !id) err('name', 'Le nom doit contenir au moins une lettre ou un chiffre.')
  if (name && existing.some((c) => c.id !== prev?.id && (c.name.trim().toLowerCase() === name.toLowerCase() || (!prev && c.id === id))))
    err('name', 'Une connexion porte déjà ce nom.')

  let baseUrl = ''
  const raw = String(i.baseUrl ?? '').trim() || (p ? p.defaultBaseUrl : '')
  if (!raw) err('baseUrl', 'L\'URL de l\'instance est obligatoire.')
  else {
    let u = null
    try { u = new URL(raw) } catch { /* invalide */ }
    if (!u) err('baseUrl', 'URL invalide.')
    else if (u.protocol !== 'https:' && !(u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')))
      err('baseUrl', 'L\'URL doit être en https (http n\'est permis que pour localhost et 127.0.0.1).')
    else if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash || u.username)
      err('baseUrl', 'L\'URL ne doit contenir ni chemin, ni paramètres : seulement l\'hôte.')
    else baseUrl = u.origin
  }

  const roles = list(i.roles)
  if (!roles.length) err('roles', 'Choisir au moins un rôle (tickets ou MR).')
  else if (roles.some((r) => r !== 'tickets' && r !== 'mrs') || new Set(roles).size !== roles.length)
    err('roles', 'Rôles permis : tickets, mrs.')
  else if (p && roles.some((r) => !p.roles.includes(r)))
    err('roles', `${p.label} ne permet pas ce rôle (rôles permis : ${p.roles.join(', ')}).`)

  const scope = list(i.scope)
  const team = list(i.team)
  if (p) {
    const mrs = roles.includes('mrs')
    if (i.platform === 'github' && mrs && !scope.length) err('scope', 'GitHub : l\'organisation ou le dépôt est obligatoire avec le rôle MR.')
    if (i.platform === 'gitlab' && mrs && team.length && !scope.length) err('scope', 'GitLab : un groupe ou un projet est obligatoire quand une équipe est renseignée.')
  }

  const email = String(i.email ?? '').trim()
  if (p?.needsEmail && !email) err('email', 'Jira : l\'e-mail du compte est obligatoire.')
  else if (p && !p.needsEmail && email) err('email', 'L\'e-mail n\'est utilisé que pour Jira.')

  const hostChanged = !!prev && !!baseUrl && host(prev.baseUrl) !== host(baseUrl)
  if (!tokenGiven && (!prev || hostChanged))
    err('token', hostChanged ? 'L\'hôte a changé : ressaisir le token.' : 'Le token est obligatoire à la création.')

  if (errors.length) return { ok: false, errors, value: undefined }
  const value = { id, platform: i.platform, name, baseUrl, roles, scope, team }
  if (p.needsEmail) value.email = email
  return { ok: true, errors, value }
}
