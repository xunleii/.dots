// Règles métier du panneau, sans DOM : testées par src/logic.test.ts.
export const failed = (m) => m.stages.some((s) => s.s === 'f')
const running = (m) => m.stages.some((s) => s.s === 'w')

/** Couleur d'une MR, par priorité : gris (brouillon) > rouge > orange > vert. */
export function mrState(m) {
  if (m.draft) return { k: 'grey', label: 'Brouillon' }
  const why = []
  if (failed(m)) why.push('stage en échec')
  if (m.conflict) why.push('conflit')
  if (m.threads > 0) why.push(`${m.threads} discussion${m.threads > 1 ? 's' : ''} non résolue${m.threads > 1 ? 's' : ''}`)
  if (why.length) return { k: 'red', label: `À corriger : ${why.join(', ')}` }
  if (running(m)) why.push('pipeline en cours ou manuel')
  if (m.missing > 0) why.push('approbation manquante')
  if (why.length) return { k: 'orange', label: `En attente : ${why.join(', ')}` }
  return { k: 'green', label: 'Prête à merger' }
}

export const blocking = (m) => !m.draft && (failed(m) || m.conflict || m.threads > 0 || m.missing > 0)
export const isDone = (t) => t.cat === 'Done' || t.status === 'Done'
export const urgent = (t) => !isDone(t) && t.mrs.some(blocking)

/** "REFINED" -> "Refined", "In Review" reste tel quel. */
export const titleCase = (s) => s.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase())

const ORDER = { 'In Review': 1, 'In Progress': 2, Blocked: 2, Ready: 3, Refined: 3, Done: 4 }
const rank = (t) => ORDER[titleCase(t.status)] ?? (isDone(t) ? 4 : t.cat === 'In Progress' ? 2 : 3)
/** Couleur de statut : par nom connu, sinon par catégorie Jira. */
export function statusColor(t) {
  const s = titleCase(t.status)
  if (s === 'In Review') return 'review'
  if (isDone(t)) return 'done'
  if (s === 'In Progress' || t.cat === 'In Progress') return 'progress'
  return 'refined'
}

export const FILTERS = {
  // Vue par défaut : sans les tickets terminés, qui restent sous « Terminés ».
  all: (t) => !isDone(t),
  urgent,
  nomr: (t) => t.mrs.length === 0,
  done: isDone
}

export function visible(tickets, filter) {
  return tickets
    .filter(FILTERS[filter] ?? FILTERS.all)
    .sort((a, b) => Number(urgent(b)) - Number(urgent(a)) || rank(a) - rank(b))
}

/** État d'une MR pour le filtre : la règle de couleur, avec l'orange coupé en review / CI. */
export const KINDS = { fix: 'À corriger', review: 'Review en attente', ci: 'CI en cours', draft: 'Brouillon', ready: 'Prête à merger' }
export function mrKind(m) {
  const k = mrState(m).k
  if (k === 'red') return 'fix'
  if (k === 'grey') return 'draft'
  if (k === 'green') return 'ready'
  return m.missing > 0 ? 'review' : 'ci'
}

/** Garde les MR ouvertes dont l'auteur et l'état sont cochés (plusieurs possibles) ; sans filtre, l'arbre est rendu tel quel. */
export function filterMrs(tree, { authors = [], kinds = [] } = {}) {
  if (!authors.length && !kinds.length) return tree
  const ok = (m) => (!authors.length || authors.includes(m.author)) && (!kinds.length || kinds.includes(mrKind(m)))
  return {
    tickets: tree.tickets.map((t) => ({ ...t, mrs: t.mrs.filter(ok), closed: [] })).filter((t) => t.mrs.length > 0),
    loose: tree.loose.filter(ok)
  }
}

/** Cause principale d'un ticket à débloquer (mêmes règles que mrState, hors brouillons) : CI en échec > conflit > discussions > review. `null` si rien à débloquer. */
export function problemLabel(t) {
  if (isDone(t)) return null
  const open = t.mrs.filter(blocking)
  if (!open.length) return null
  if (open.some(failed)) return 'CI en échec'
  if (open.some((m) => m.conflict)) return 'Conflit'
  const threads = open.reduce((n, m) => n + m.threads, 0)
  if (threads > 0) return `${threads} discussion${threads > 1 ? 's' : ''}`
  return 'Review attendue'
}

/** Nombre d'étapes de pipeline par état ; les étapes non lancées (n) sont ignorées. */
export function stageSummary(mrs) {
  const out = { s: 0, w: 0, f: 0 }
  for (const m of mrs) for (const st of m.stages) if (st.s in out) out[st.s]++
  return out
}

/** Durée écoulée (ms) en français : « à l'instant », « il y a 45 s », « il y a 2 min », « il y a 3 h ». */
export function relativeLabel(ms) {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 5) return "à l'instant"
  if (s < 60) return `il y a ${s} s`
  if (s < 3600) return `il y a ${Math.floor(s / 60)} min`
  return `il y a ${Math.floor(s / 3600)} h`
}
