// Panneau Tickets en cours : rendu sur les données du worker.
import { FILTERS, KINDS, filterMrs, mrKind, mrState, problemLabel, relativeLabel, stageSummary, statusColor, titleCase, urgent, visible } from '../logic.js'
import { PLATFORMS } from '../platforms.js'
import { mountConfig } from './config.js'

const $ = (id) => document.getElementById(id)
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

const icons = {
  mr: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="6" r="2.2"/><circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="18" r="2.2"/><path d="M6 8.2v7.6"/><path d="M18 15.8V10a3 3 0 0 0-3-3h-3"/><path d="m13.5 4.5-1.8 2.5 1.8 2.5"/></svg>',
  check: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
  bot: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/></svg>',
  epic: '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13.5 2 5 13.5h6L10 22l9-12h-6.2L13.5 2Z"/></svg>',
  comment: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4V5Z"/></svg>',
  conflict: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 2.5 20h19L12 3Z"/><path d="M12 10v4.5"/></svg>',
  person: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.5"/><path d="M5 20c.8-3.6 3.5-5.5 7-5.5s6.2 1.9 7 5.5"/></svg>',
  merged: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
  closed: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>',
  chev: '<svg class="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>',
  sync: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>',
  alert: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 2.5 20h19L12 3Z"/><path d="M12 10v4.5"/><circle cx="12" cy="17.3" r=".6" fill="currentColor"/></svg>'
}

const state = { brief: null, tab: 'mine', filter: 'all', authors: [], kinds: [], showFilters: false, openKey: null, loading: false, error: null, configDismissed: false }
const LOOSE = '__loose'
const rawTree = () => state.brief?.[state.tab] ?? { tickets: [], loose: [] }
const tree = () => filterMrs(rawTree(), state)
// `Brief.me` : tous mes identifiants (un par source).
const me = () => [].concat(state.brief?.me ?? [])
// Auteur affiché seulement quand ce n'est pas moi (MR d'un collègue sur mon ticket, onglet Équipe).
const who = (name) => me().includes(name) ? '' : `<span class="who" title="Auteur">${esc(name)}</span>`
const ext = (url, cls, inner, title = '') =>
  `<a class="${cls}" href="${esc(url)}" target="_blank" rel="noopener noreferrer" data-ext${title ? ` title="${esc(title)}"` : ''}>${inner}</a>`

// --- rendu ---------------------------------------------------------------
const sigil = (m) => PLATFORMS[m.platform]?.mrSigil ?? '!'
const openMr = (m) => `Ouvrir la MR sur ${PLATFORMS[m.platform]?.label ?? 'la plateforme'}`
const STAGE_LABEL = { s: 'réussi', w: 'en cours ou manuel', f: 'en échec', n: 'non lancé' }
function stagesHTML(m) {
  if (!m.stages.length) return '<span class="nopipe">pas de pipeline</span>'
  return `<span class="dots">${m.stages.map((s) => {
    const tip = `${s.name} : ${STAGE_LABEL[s.s]}`
    return `<span class="dot ${s.s}" role="img" tabindex="0" data-tip="${esc(tip)}" aria-label="${esc(tip)}"></span>`
  }).join('')}</span>`
}
function approvalHTML(m) {
  if (m.missing === 0) return `<span class="tag ok">${icons.check}Approuvée</span>`
  const tip = `${m.missing} approbation${m.missing > 1 ? 's' : ''} manquante${m.missing > 1 ? 's' : ''}`
  return `<span class="tag ${m.draft ? '' : 'warn'}" title="${tip}" aria-label="Non approuvée, ${tip}">${icons.person}Non approuvée</span>`
}
function flagsHTML(m) {
  const out = []
  if (m.conflict) out.push(`<span class="flag" title="Conflit avec la branche cible">${icons.conflict}Conflit</span>`)
  if (m.threads > 0) out.push(`<span class="flag" title="${m.threads} discussion(s) non résolue(s)" aria-label="${m.threads} discussion(s) non résolue(s)">${icons.comment}${m.threads}</span>`)
  return out.length ? `<span class="flags">${out.join('')}</span>` : ''
}
function mrHTML(m) {
  const st = mrState(m)
  return `
  <div class="mr">
    <span class="sq ${st.k}" title="${esc(st.label)}" role="img" aria-label="${esc(st.label)}">${icons.mr}</span>
    <div>
      <div class="mr-top">
        ${ext(m.url, 'mr-ref', `<span class="repo">${esc(m.repo)}</span>${sigil(m)}${m.id}`, openMr(m))}
        ${who(m.author)}
        ${m.draft ? '<span class="draft-tag">Brouillon</span>' : ''}
        ${flagsHTML(m)}
        <button class="orca-btn" type="button" data-claude="mr" data-url="${esc(m.url)}" data-ref="${esc(m.ref)}" data-branch="${esc(m.branch)}" data-ticket="${esc(m.ticket ?? '')}" data-title="${esc(m.title)}" title="Travailler sur cette MR avec Claude" aria-label="Travailler sur ${esc(m.ref)} avec Claude">${icons.bot}</button>
      </div>
      ${ext(m.url, 'mr-title', esc(m.title))}
      <div class="mr-state">${stagesHTML(m)}${approvalHTML(m)}</div>
    </div>
  </div>`
}
const frDate = (d) => d ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : ''
function closedHTML(list) {
  if (!list?.length) return ''
  return `<div class="closed"><div class="closed-h">Mergées ou fermées<span class="n">${list.length}</span></div>${list.map((m) => {
    const merged = m.state === 'merged'
    const label = merged ? `Mergée le ${frDate(m.at)}` : `Fermée le ${frDate(m.at)}`
    return `<div class="cmr">
      <span class="sq ${merged ? 'merged' : 'grey'}" title="${label}" role="img" aria-label="${label}">${merged ? icons.merged : icons.closed}</span>
      <div class="cmr-body">${ext(m.url, 'mr-ref', `<span class="repo">${esc(m.repo)}</span>${sigil(m)}${m.id}`, openMr(m))}
        ${who(m.author)}<span class="cmr-date">${label}</span>
        ${ext(m.url, 'mr-title', esc(m.title))}</div>
    </div>`
  }).join('')}</div>`
}

function ticketHTML(t) {
  const open = state.openKey === t.key
  const loose = t.key === LOOSE
  const rail = loose ? 'var(--faint)' : `var(--st-${statusColor(t)})`
  const closed = t.closed ?? []
  const expandable = t.mrs.length > 0 || closed.length > 0
  const problem = loose ? null : problemLabel(t)
  const more = closed.length ? `<span class="pill">${closed.length} ${closed.some((m) => m.state === 'merged') ? 'mergée' : 'fermée'}${closed.length > 1 ? 's' : ''}</span>` : ''
  const sum = t.mrs.length
    ? t.mrs.map((m) => { const st = mrState(m); return ext(m.url, 'chipref', `<span class="sq ${st.k}">${icons.mr}</span>${sigil(m)}${m.id}`, st.label) }).join('') + more
    : `<span class="pill">${closed.length ? 'Pas de MR ouverte' : 'Pas de MR'}</span>${more}`
  // Bouton agent sur mes tickets seulement, pas sur ceux de l'équipe.
  const agentBtn = state.tab === 'mine' && !loose
    ? `<button class="orca-btn" type="button" data-claude="ticket" data-key="${esc(t.key)}" data-title="${esc(t.title)}" title="Travailler sur ${esc(t.key)} avec Claude" aria-label="Travailler sur ${esc(t.key)} avec Claude">${icons.bot}</button>` : ''
  const src = state.brief?.sources.find((x) => x.id === t.source)?.name
  const keyTitle = src ? `Ouvrir ${t.key} dans ${src}` : `Ouvrir ${t.key}`
  const keyEl = t.url ? ext(t.url, 'key', esc(t.key), keyTitle) : `<span class="key">${esc(t.key)}</span>`
  const epicInner = t.epic ? `${icons.epic}<span>${esc(t.epic.name)}</span>` : ''
  const epicTitle = t.epic ? `Epic ${t.epic.key} : ${t.epic.name}` : ''
  const epicEl = !t.epic ? '' : t.epic.url ? ext(t.epic.url, 'epic', epicInner, epicTitle) : `<span class="epic" title="${esc(epicTitle)}">${epicInner}</span>`
  return `
  <article class="ticket" data-key="${esc(t.key)}" data-open="${open}"${problem ? ' data-urgent="true"' : ''} style="--rail:${rail}">
    <div class="t-head" role="button" tabindex="0" aria-expanded="${open}">
      <div class="t-meta">
        ${loose ? '<span class="key">Sans ticket</span>' : keyEl}
        ${loose ? '' : `<span class="status">${esc(titleCase(t.status))}</span>`}
        ${problem ? '<span class="badge-urgent">À débloquer</span>' : ''}
        ${epicEl}
        ${expandable ? icons.chev : ''}
      </div>
      <p class="t-title">${esc(loose ? 'MR sans ticket' : t.title)}</p>
      <div class="t-sum">${problem ? `<span class="problem">${esc(problem)}</span>` : ''}${sum}${agentBtn}</div>
    </div>
    ${expandable ? `<div class="mrs">${t.mrs.map(mrHTML).join('')}${closedHTML(closed)}</div>` : ''}
  </article>`
}

function render() {
  const b = state.brief
  const { tickets, loose } = tree()
  // Compteurs = lignes comptées comme à l'écran : un ticket, ou une MR sans ticket.
  const size = (t) => t.tickets.length + t.loose.length
  $('n-mine').textContent = b ? size(b.mine) : ''
  $('n-team').textContent = b ? size(b.team) : ''
  document.querySelectorAll('.tab').forEach((el) => el.setAttribute('aria-selected', String(el.dataset.tab === state.tab)))
  $('subtitle').textContent = !b ? '' : b.sources.length ? b.sources.map((s) => s.name).join(', ') : 'Aucune source'

  const labels = { all: 'En cours', urgent: 'À débloquer', nomr: 'Sans MR', done: 'Terminés' }
  $('filters').innerHTML = b ? Object.keys(labels).map((k) => {
    // Les MR sans ticket ne sont listées que sous « En cours » (voir plus bas).
    const n = tickets.filter(FILTERS[k]).length + (k === 'all' ? loose.length : 0)
    return `<button class="chip" type="button" data-filter="${k}" aria-pressed="${state.filter === k}">${labels[k]}<span class="n">${n}</span></button>`
  }).join('') : ''

  const nf = state.authors.length + state.kinds.length
  $('fcount').textContent = nf ? String(nf) : ''
  $('filter-btn').classList.toggle('on', nf > 0)

  const shown = visible(tickets, state.filter)
  const cards = shown.map(ticketHTML)
  if (state.filter === 'all' && loose.length) cards.push(ticketHTML({ key: LOOSE, mrs: loose }))
  $('list').innerHTML = !b ? `<div class="empty">${state.loading ? 'Collecte…' : 'Pas encore de données.'}</div>`
    : !b.sources.length ? '<div class="empty"><p>Aucune source</p><button class="btn" type="button" data-config>Configurer une source</button></div>'
    : cards.length ? cards.join('') : '<div class="empty">Rien dans cette vue.</div>'
  const open = [...shown.flatMap((t) => t.mrs), ...(state.filter === 'all' ? loose : [])]
  const nMr = open.length
  $('foot-count').textContent = !b ? '' : state.authors.length || state.kinds.length
    ? `${nMr} MR dans ${shown.length} ticket${shown.length > 1 ? 's' : ''}` : `${shown.length} sur ${tickets.length} tickets affichés`
  stageBar(stageSummary(open))
  status()
}

// Barre segmentée du pied : étapes de pipeline des MR ouvertes affichées (rouge | ambre | vert).
function stageBar({ s, w, f }) {
  const el = $('stagebar')
  const total = s + w + f
  el.hidden = !total
  if (!total) return
  const label = `${s} réussie${s > 1 ? 's' : ''}, ${w} en cours, ${f} en échec`
  el.setAttribute('role', 'img'); el.setAttribute('aria-label', label); el.title = label
  el.innerHTML = [['f', f], ['w', w], ['s', s]].filter(([, n]) => n).map(([k, n]) => `<i class="${k}" style="flex-grow:${n}"></i>`).join('')
}

// Ligne d'état sous l'en-tête : actualisation, échec, sources en échec.
function status() {
  const b = state.brief
  const el = $('status-line')
  const bad = b ? b.sources.filter((x) => !x.ok) : []
  el.hidden = !b && !state.loading && !state.error
  if (el.hidden) return
  const badge = bad.length ? `<span class="src-fail" title="${esc(bad.map((x) => `${x.name} : ${x.error ?? 'échec'}`).join('\n'))}">${bad.length} source${bad.length > 1 ? 's' : ''} en échec</span>` : ''
  let kind, left, right = ''
  if (state.loading) { kind = 'loading'; left = `${icons.sync}<span class="label">Actualisation…</span>` }
  else if (state.error) {
    kind = 'error'
    left = `${icons.alert}<span class="label" title="${esc(state.error)}">Échec de l'actualisation</span>`
    right = '<button class="ghost" type="button" data-retry>Réessayer</button>'
  } else {
    kind = 'ok'
    left = `${icons.check}<span class="label">Actualisé</span>`
    right = `<span class="rel">${esc(relativeLabel(Date.now() - b.generatedAt))}</span>`
  }
  el.dataset.kind = kind
  el.innerHTML = `<span class="st-main">${left}${badge}</span>${right}`
}

// --- données -------------------------------------------------------------
function setBrief(b, keepOpen) {
  state.brief = b
  const { tickets, loose } = tree()
  const still = state.openKey === LOOSE ? loose.length > 0 : tickets.some((t) => t.key === state.openKey)
  if (!keepOpen || !still) state.openKey = null // tout replié par défaut
  render()
  if (!b.sources.length && !state.configDismissed && $('config-view').hidden) openConfig() // première connexion : on ouvre la configuration
}
let every = 5 * 60 * 1000 // réglage refresh.minutes
let nextAt = Date.now() + every
async function refresh() {
  every = Number((await orca.settings.get('refresh.minutes')) ?? 5) * 60 * 1000
  nextAt = Date.now() + every
  const btn = $('refresh')
  btn.classList.remove('spin'); void btn.offsetWidth; btn.classList.add('spin')
  state.loading = true; state.error = null; btn.disabled = true; render()
  try {
    setBrief(await orca.plugin.request('brief.refresh', undefined, { timeoutMs: 90000 }), true)
  } catch (e) {
    state.error = e?.message ?? String(e)
  } finally {
    state.loading = false; btn.disabled = false; render()
  }
}

// --- configuration (écran écrit dans config.js) ----------------------------
function openConfig() {
  closePop()
  $('main').hidden = true
  $('config-view').hidden = false
  mountConfig($('config-view'), { onClose: closeConfig })
}
function closeConfig() {
  state.configDismissed = true
  $('config-view').hidden = true
  $('config-view').replaceChildren()
  $('main').hidden = false
  void refresh()
}

let toastTimer
function toast(msg) {
  const el = $('toast'); el.textContent = msg; el.classList.add('on')
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('on'), 4000)
}

// --- interactions --------------------------------------------------------
function toggle(head) {
  const art = head.closest('.ticket')
  if (!art.querySelector('.mrs')) return
  state.openKey = state.openKey === art.dataset.key ? null : art.dataset.key
  document.querySelectorAll('.ticket').forEach((a) => {
    const o = a.dataset.key === state.openKey
    a.dataset.open = String(o)
    a.querySelector('.t-head').setAttribute('aria-expanded', String(o))
  })
}

document.addEventListener('click', async (e) => {
  // Clic hors du menu (et hors de l'entonnoir) : on le ferme, puis le clic suit son cours.
  if (state.showFilters && !e.target.closest('#fpop, #filter-btn')) closePop()
  const link = e.target.closest('a[data-ext]')
  if (link) { e.preventDefault(); void orca.shell?.openExternal(link.href); return }
  const ob = e.target.closest('[data-claude]')
  if (ob) {
    ob.disabled = true
    const d = ob.dataset
    const input = d.claude === 'mr'
      ? { kind: 'mr', url: d.url, ref: d.ref, branch: d.branch, ticket: d.ticket || null, title: d.title }
      : { kind: 'ticket', key: d.key, title: d.title }
    try { toast((await orca.plugin.request('claude.open', input, { timeoutMs: 45000 })).message) }
    catch (err) { toast(`Claude : ${err?.message ?? err}`) }
    finally { ob.disabled = false }
    return
  }
  if (e.target.closest('#settings, [data-config]')) { openConfig(); return }
  if (e.target.closest('[data-retry]')) { void refresh(); return }
  const tab = e.target.closest('[data-tab]')
  if (tab) { state.tab = tab.dataset.tab; state.filter = 'all'; state.authors = []; state.kinds = []; closePop(); setBrief(state.brief, false); return }
  if (e.target.closest('#filter-btn')) { state.showFilters ? closePop() : openPop(); return }
  const item = e.target.closest('[data-f-clear], [data-f]')
  if (item) {
    if (item.dataset.fClear !== undefined) { state.authors = []; state.kinds = [] }
    else {
      const list = state[item.dataset.f]
      state[item.dataset.f] = list.includes(item.dataset.v) ? list.filter((v) => v !== item.dataset.v) : [...list, item.dataset.v]
    }
    if (!tree().tickets.some((t) => t.key === state.openKey)) state.openKey = null
    const at = [...$('fpop').querySelectorAll('[role^=menuitem]')].indexOf(item)
    render(); openPop(at) // le menu reste ouvert (choix multiples) et garde le focus
    return
  }
  const chip = e.target.closest('[data-filter]')
  if (chip) { state.filter = chip.dataset.filter; render(); return }
  const head = e.target.closest('.t-head')
  if (head) toggle(head)
})
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.classList?.contains('t-head')) { e.preventDefault(); toggle(e.target) }
  if (e.key === 'Escape' && state.showFilters) { closePop(); $('filter-btn').focus(); return }
  // Navigation au clavier du menu de filtre.
  if (state.showFilters && e.target.closest?.('#fpop')) {
    const items = [...$('fpop').querySelectorAll('[role^=menuitem]:not(:disabled)')]
    const at = items.indexOf(document.activeElement)
    const go = { ArrowDown: (at + 1) % items.length, ArrowUp: (at - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[e.key]
    if (go !== undefined) { e.preventDefault(); items[go]?.focus() }
    else if (e.key === 'Tab') closePop()
  } else if (e.key === 'ArrowDown' && e.target === $('filter-btn') && !state.showFilters) { e.preventDefault(); openPop() }
})
$('refresh').addEventListener('click', refresh)

// --- menu de filtre MR -----------------------------------------------------
// `focusAt` : index de la ligne à focaliser (défaut : la première).
function openPop(focusAt = 0) {
  const b = state.brief
  if (!b) return
  const raw = rawTree()
  const all = [...raw.tickets.flatMap((t) => t.mrs), ...raw.loose]
  const count = (f) => all.filter(f).length
  const mine = me()
  const authors = [...new Set(all.map((m) => m.author))].sort((x, y) => mine.includes(x) ? (mine.includes(y) ? x.localeCompare(y) : -1) : mine.includes(y) ? 1 : x.localeCompare(y))
  const row = (f, v, label, n) => `<button type="button" class="fopt" role="menuitemcheckbox" aria-checked="${state[f].includes(v)}" tabindex="-1" data-f="${f}" data-v="${esc(v)}"><span class="chk">${icons.check}</span><span class="lbl">${esc(label)}</span><span class="n">${n}</span></button>`
  // Une seule personne (souvent moi, onglet Moi) : la section auteurs n'apporte rien.
  const authorSec = authors.length > 1 ? `<div class="fsec" role="group" aria-label="Auteurs"><div class="fh" aria-hidden="true">Auteurs</div>${authors.map((a) => row('authors', a, mine.includes(a) ? 'moi' : a, count((m) => m.author === a))).join('')}</div>` : ''
  const none = !state.authors.length && !state.kinds.length
  $('fpop').innerHTML = `${authorSec}
    <div class="fsec" role="group" aria-label="État de la MR"><div class="fh" aria-hidden="true">État de la MR</div>${Object.entries(KINDS).map(([k, l]) => row('kinds', k, l, count((m) => mrKind(m) === k))).join('')}</div>
    <div class="fsep" role="separator"></div>
    <button type="button" class="ghost" role="menuitem" tabindex="-1" data-f-clear${none ? ' disabled' : ''}>Effacer</button>`
  $('fpop').hidden = false
  state.showFilters = true
  $('filter-btn').setAttribute('aria-expanded', 'true')
  const items = $('fpop').querySelectorAll('[role^=menuitem]:not(:disabled)')
  ;(items[focusAt] ?? items[0])?.focus()
}
function closePop() {
  state.showFilters = false
  $('fpop').hidden = true
  $('filter-btn').setAttribute('aria-expanded', 'false')
}

orca.plugin.on('brief.updated', (b) => setBrief(b, true))
// Actualisation auto toutes les 5 min tant que le panneau est ouvert ; la durée relative se met à jour toutes les 30 s.
setInterval(() => { if (!state.loading && Date.now() >= nextAt) void refresh(); else status() }, 30000)
orca.plugin.request('brief.get').then((b) => { if (b) setBrief(b, false) }).finally(refresh)
