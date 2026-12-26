// Écran de configuration des connexions (R4) : liste + assistant en 3 étapes (Instance, Périmètre, Personnes).
// Rien de codé en dur par plateforme : tout vient de PLATFORMS. Le token vit dans `wz.token` (mémoire du panneau)
// jusqu'à « Enregistrer » ; il n'est jamais relu dans le DOM (champ vidé et démonté en quittant l'étape 1).
import { PLATFORMS, validateConnection } from '../platforms.js'

const ROLE_LABEL = { tickets: 'Tickets', mrs: 'MR' }
const STEP_NAMES = ['Instance', 'Périmètre', 'Personnes']
const SCOPE_HELP = {
  gitlab: 'Cherche un groupe ou un projet par son nom ou son chemin.',
  github: 'Cherche une organisation ou un dépôt, par exemple acme ou acme/api.',
  jira: 'Cherche un projet par sa clé ou son nom, par exemple PROJ.'
}
// Formats acceptés pour « Ajouter sans vérifier » (design 4.7).
const FORMAT = {
  gitlab: { scope: /^[\w.-]+(\/[\w.-]+)*$/, person: /^[\w.-]+$/ },
  github: { scope: /^[A-Za-z0-9-]+(\/[\w.-]+)?$/, person: /^[A-Za-z0-9-]+$/ },
  jira: { scope: /^[A-Za-z][A-Za-z0-9_]*$/ }
}
const MAX_ITEMS = 20
const MAX_SUGGESTIONS = 8
const req = (name, input) => orca.plugin.request(name, input, { timeoutMs: 30000 })

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue
    if (k === 'class') el.className = v
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (v === true) el.setAttribute(k, '')
    else el.setAttribute(k, v)
  }
  el.append(...kids.flat().filter((x) => x != null && x !== false))
  return el
}
const msgOf = (e) => (e && e.message) || 'Échec de la requête.'

// Icônes SVG inline (tracé Lucide 24×24).
const NS = 'http://www.w3.org/2000/svg'
const ICONS = {
  search: [['circle', { cx: 11, cy: 11, r: 8 }], ['path', { d: 'm21 21-4.3-4.3' }]],
  x: [['path', { d: 'M18 6 6 18' }], ['path', { d: 'm6 6 12 12' }]],
  check: [['path', { d: 'M20 6 9 17l-5-5' }]]
}
function icon(name, size = 14) {
  const s = document.createElementNS(NS, 'svg')
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: 'wz-ico' })) s.setAttribute(k, v)
  for (const [t, a] of ICONS[name]) {
    const e = document.createElementNS(NS, t)
    for (const [k, v] of Object.entries(a)) e.setAttribute(k, v)
    s.append(e)
  }
  return s
}

const hostOf = (u) => { try { return new URL(u).host } catch { return '' } }
const sameKey = (platform, v) => (platform === 'jira' ? v.toUpperCase() : v.toLowerCase())

// Normalise une saisie ou un collage : espaces, URL de l'instance -> chemin, /-/…, .git, / final, @ initial.
export function normalizeInput(raw, kind, platform, baseUrl) {
  let s = String(raw).trim()
  let fromUrl = false
  try {
    const u = new URL(s)
    if (u.host === new URL(baseUrl || PLATFORMS[platform].defaultBaseUrl).host) { s = u.pathname; fromUrl = true }
  } catch { /* pas une URL */ }
  s = s.replace(/^\/+/, '')
  if (platform === 'gitlab') s = s.replace(/\/-\/.*$/, '')
  s = s.replace(/\.git$/, '').replace(/\/+$/, '')
  if (kind === 'person') s = s.replace(/^@/, '')
  if (platform === 'github' && fromUrl) s = s.split('/').slice(0, kind === 'person' ? 1 : 2).join('/')
  return s
}

// --- composant d'autocomplétion (étapes 2 et 3) ----------------------------------------------
// o : { id, kind, label, help, placeholder, platform, platformLabel, values, meta, normalize, search, onChange, onAuth }
function combo(o) {
  const id = o.id
  const min = o.kind === 'scope' && o.platform === 'jira' ? 1 : 2
  const fmt = FORMAT[o.platform]?.[o.kind]
  const valid = (q) => !!fmt && fmt.test(q)
  const finalValue = (q) => (o.platform === 'jira' ? q.toUpperCase() : q)
  const chosen = (v) => o.values.some((x) => sameKey(o.platform, x) === sameKey(o.platform, v))

  const input = h('input', { id, class: 'cfg-input wz-in', type: 'text', role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': id + '-list', 'aria-describedby': id + '-help', autocomplete: 'off', spellcheck: 'false', placeholder: o.placeholder })
  const list = h('ul', { id: id + '-list', class: 'wz-list', role: 'listbox', 'aria-label': 'Suggestions', 'aria-busy': 'false', hidden: true, onmousedown: (e) => e.preventDefault() })
  const state = h('div', { class: 'wz-note', role: 'status', 'aria-live': 'polite' })
  const live = h('p', { class: 'wz-sr', role: 'status', 'aria-live': 'polite' })
  const chips = h('ul', { class: 'wz-chips', 'aria-label': 'Éléments choisis', hidden: true })
  let opts = []
  let active = -1
  let seq = 0
  let timer = 0

  const announce = (t) => { live.textContent = ''; setTimeout(() => { live.textContent = t }, 30) }
  const setState = (text, btn) => state.replaceChildren(...(text ? [h('span', {}, text)] : []), ...(btn ? [h('button', { class: 'cfg-btn', type: 'button', onclick: btn[1] }, btn[0])] : []))
  const setActive = (i) => {
    active = i
    ;[...list.children].forEach((li, k) => li.setAttribute('aria-selected', String(k === i)))
    if (i >= 0 && list.children[i]) { input.setAttribute('aria-activedescendant', `${id}-opt-${i}`); list.children[i].scrollIntoView?.({ block: 'nearest' }) } else input.removeAttribute('aria-activedescendant')
  }
  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); setActive(-1) }
  const showOpts = (items) => {
    opts = items
    list.replaceChildren(...items.map((it, i) => h('li', { id: `${id}-opt-${i}`, role: 'option', 'aria-selected': 'false', class: 'wz-opt' + (it.free ? ' free' : ''), onclick: () => pick(it) },
      it.free ? h('div', { class: 'wz-opt-label' }, `Ajouter « ${it.label} » sans vérifier`)
        : [h('div', { class: 'wz-opt-label' }, it.label), it.hint && h('div', { class: 'wz-opt-hint', title: it.hint }, it.hint)])))
    list.hidden = !items.length
    input.setAttribute('aria-expanded', String(!!items.length))
    setActive(-1)
  }

  function renderChips() {
    chips.hidden = !o.values.length
    chips.replaceChildren(...o.values.map((v) => {
      const m = o.meta[v] || {}
      return h('li', { class: 'wz-chip', 'data-v': v, title: m.hint || false },
        h('span', { class: 'wz-chip-t' }, v),
        m.unverified && h('span', { class: 'wz-unv' }, 'non vérifié'),
        h('button', { type: 'button', class: 'wz-x', 'aria-label': `Retirer ${v}`, onclick: () => remove(v) }, icon('x', 12)))
    }))
  }
  function remove(v) {
    o.values.splice(o.values.indexOf(v), 1)
    delete o.meta[v]
    renderChips(); announce(`${v} retiré.`); input.focus(); o.onChange()
  }
  function flash(v) {
    const li = [...chips.children].find((c) => c.dataset.v === v)
    if (!li) return
    li.classList.add('flash')
    setTimeout(() => li.classList.remove('flash'), 1000)
  }
  function pick(it) {
    const dup = o.values.find((x) => sameKey(o.platform, x) === sameKey(o.platform, it.value))
    if (dup) { setState('Déjà dans la liste.'); flash(dup); return }
    if (o.values.length >= MAX_ITEMS) { setState(`${MAX_ITEMS} éléments au maximum.`); return }
    o.values.push(it.value)
    o.meta[it.value] = { hint: it.hint, unverified: !!it.unverified }
    seq++; clearTimeout(timer)
    input.value = ''
    list.setAttribute('aria-busy', 'false'); setState('')
    close(); showOpts([]); renderChips(); announce(`${it.value} ajouté.`); o.onChange()
  }

  async function run(q) {
    const my = ++seq
    list.setAttribute('aria-busy', 'true')
    setState('Recherche…')
    let res
    try {
      res = await Promise.race([o.search(q), new Promise((r) => setTimeout(() => r({ ok: false, reason: 'timeout', message: 'La recherche a mis trop de temps.' }), 15000))])
    } catch (e) { res = { ok: false, reason: 'other', message: msgOf(e) } }
    if (my !== seq) return // réponse obsolète
    list.setAttribute('aria-busy', 'false')
    const free = () => (valid(q) && !chosen(finalValue(q)) ? [{ value: finalValue(q), label: finalValue(q), free: true, unverified: true }] : [])
    if (res.ok) {
      const items = res.items.filter((i) => !chosen(i.value)).slice(0, MAX_SUGGESTIONS)
      if (!items.length) { setState(`Aucun résultat pour « ${q} ».`); showOpts(free()); return }
      setState(res.truncated ? 'Plus de résultats : affine ta recherche.' : '')
      showOpts(items)
      announce(`${items.length} résultat${items.length > 1 ? 's' : ''}.`)
      const exact = items.findIndex((i) => i.value.toLowerCase() === q.toLowerCase())
      if (exact >= 0) setActive(exact)
      return
    }
    const retry = ['Réessayer', () => { input.focus(); void run(q) }]
    const token = ['Modifier le token', () => o.onAuth()]
    const text = { auth: `Token refusé par ${o.platformLabel()} (401).`, forbidden: 'Accès refusé (403) : le token n\'a pas le droit de lister.', network: 'Recherche impossible : réseau indisponible.' }[res.reason] ?? res.message
    setState(text, res.reason === 'auth' || res.reason === 'forbidden' ? token : retry)
    showOpts(res.reason === 'auth' ? [] : free())
  }

  input.addEventListener('input', (e) => {
    clearTimeout(timer)
    const q = o.normalize(input.value)
    if (q.length < min) { seq++; list.setAttribute('aria-busy', 'false'); setState(''); showOpts([]); return }
    if (e.inputType === 'insertFromPaste') void run(q)
    else timer = setTimeout(() => void run(q), 250)
  })
  input.addEventListener('blur', close)
  input.addEventListener('keydown', (e) => {
    const n = opts.length
    const open = !list.hidden
    switch (e.key) {
      case 'ArrowDown': case 'ArrowUp': {
        e.preventDefault()
        if (!open) {
          if (n) { list.hidden = false; input.setAttribute('aria-expanded', 'true'); setActive(e.key === 'ArrowDown' ? 0 : n - 1) } else { const q = o.normalize(input.value); if (q.length >= min) void run(q) }
          return
        }
        const d = e.key === 'ArrowDown' ? 1 : -1
        setActive(active < 0 ? (d > 0 ? 0 : n - 1) : (active + d + n) % n)
        return
      }
      case 'Home': case 'End':
        if (open && n) { e.preventDefault(); setActive(e.key === 'Home' ? 0 : n - 1) }
        return
      case 'Enter': {
        e.preventDefault()
        if (open && active >= 0) { pick(opts[active]); return }
        const q = o.normalize(input.value).toLowerCase()
        const m = open && q && opts.find((x) => !x.free && x.value.toLowerCase() === q)
        if (m) pick(m)
        return
      }
      case 'Escape':
        if (open) { e.preventDefault(); close() } else if (input.value) { e.preventDefault(); seq++; input.value = ''; setState('') }
        return
      case 'Tab': close()
    }
  })

  renderChips()
  const el = h('div', { class: 'wz-combo' },
    h('label', { for: id }, o.label),
    h('p', { class: 'cfg-hint', id: id + '-help' }, o.help),
    chips,
    h('div', { class: 'wz-inputwrap' }, input, icon('search')),
    list, state, live)
  return { el, input }
}

export function mountConfig(root, { onClose }) {
  let cfg = null // { connections, protection }
  let wz = null // assistant en cours : null = liste
  let flash = '' // message d'erreur de la liste

  const load = async () => {
    try { cfg = await req('config.get'); flash = '' } catch (e) { cfg = cfg ?? { connections: [], protection: 'os-keyring' }; flash = msgOf(e) }
    if (!wz) render()
  }
  function render() { root.replaceChildren(wz ? wizardView() : list()) }

  // --- liste -------------------------------------------------------------
  function list() {
    const conns = cfg?.connections ?? []
    return h('div', { class: 'cfg' },
      head('Sources', null),
      protectionNote(),
      flash && h('p', { class: 'cfg-msg ko', role: 'alert' }, flash),
      !conns.length && h('p', { class: 'cfg-hint' }, 'Bienvenue. Ajoute une connexion (GitLab, GitHub ou Jira) pour afficher tes tickets et tes MR. Les tokens restent dans le stockage sécurisé du système et ne sont jamais réaffichés.'),
      h('ul', { class: 'cfg-list' }, conns.map(row)),
      h('div', { class: 'cfg-actions' },
        h('button', { class: 'cfg-btn primary', type: 'button', onclick: () => startWizard(null) }, 'Ajouter une connexion'))
    )
  }

  function row(c) {
    const p = PLATFORMS[c.platform]
    return h('li', { class: 'cfg-row' },
      h('div', { class: 'cfg-row-main' },
        h('div', { class: 'cfg-row-title' }, c.name, h('span', { class: 'cfg-tag' }, p ? p.label : c.platform)),
        h('div', { class: 'cfg-row-sub' }, c.baseUrl),
        h('div', { class: 'cfg-row-sub' }, c.roles.map((r) => ROLE_LABEL[r] ?? r).join(' · '), ' · ',
          h('span', { class: c.hasToken ? 'ok' : 'ko' }, c.hasToken ? 'token enregistré' : 'token manquant'))),
      h('div', { class: 'cfg-row-btns' },
        h('button', { class: 'cfg-btn', type: 'button', onclick: () => startWizard(c) }, 'Modifier'),
        h('button', { class: 'cfg-btn danger', type: 'button', onclick: (ev) => remove(c, ev.currentTarget) }, 'Supprimer')))
  }

  async function remove(c, btn) {
    if (btn.dataset.armed !== '1') { // confirmation en deux clics, sans boîte de dialogue
      btn.dataset.armed = '1'; btn.textContent = 'Confirmer ?'
      setTimeout(() => { btn.dataset.armed = ''; btn.textContent = 'Supprimer' }, 4000)
      return
    }
    try { cfg = await req('config.remove', { id: c.id }); flash = '' } catch (e) { flash = msgOf(e) }
    render()
  }

  function head(title, back) {
    return h('div', { class: 'cfg-head' },
      h('h2', {}, title),
      h('button', { class: 'cfg-btn', type: 'button', onclick: back ?? onClose }, back ? 'Annuler' : 'Fermer'))
  }

  function protectionNote(creating) {
    return cfg?.protection === 'unavailable' && h('p', { class: 'cfg-msg warn', role: 'alert' },
      'Stockage sécurisé indisponible sur ce système : aucun token ne peut être enregistré (pas de repli en clair). Les connexions existantes ne fonctionneront pas.',
      creating && ' Impossible d\'ajouter une connexion.')
  }

  // --- assistant ---------------------------------------------------------
  // wz = { prev, step, touched, nameTouched, token, tested, d, meta: { scope, team } }
  function startWizard(prev) {
    const first = Object.keys(PLATFORMS)[0]
    const d = prev
      ? { platform: prev.platform, name: prev.name, baseUrl: prev.baseUrl, email: prev.email ?? '', roles: [...prev.roles], scope: [...prev.scope], team: [...prev.team] }
      : { platform: first, name: '', baseUrl: PLATFORMS[first].defaultBaseUrl, email: '', roles: ['tickets'], scope: [], team: [] }
    wz = { prev, step: 0, touched: false, nameTouched: !!prev, token: '', tested: prev ? `${prev.baseUrl}|${prev.email ?? ''}|` : '', d, meta: { scope: {}, team: {} } }
    if (!prev) d.name = autoName()
    render()
  }
  const autoName = () => {
    const d = wz.d
    return `${PLATFORMS[d.platform].label} ${hostOf(d.baseUrl.trim() || PLATFORMS[d.platform].defaultBaseUrl)}`.trim()
  }
  const needsPeople = () => wz.d.platform !== 'jira' && wz.d.roles.includes('mrs')
  const totalSteps = () => (needsPeople() ? 3 : 2)
  const testKey = (token) => `${wz.d.baseUrl.trim() || PLATFORMS[wz.d.platform].defaultBaseUrl}|${wz.d.email.trim()}|${token}`
  const connIn = () => {
    const d = wz.d
    const c = { platform: d.platform, name: d.name, baseUrl: d.baseUrl, roles: [...d.roles], scope: [...d.scope], team: d.roles.includes('mrs') ? [...d.team] : [] }
    if (PLATFORMS[d.platform].needsEmail) c.email = d.email
    if (wz.prev) c.id = wz.prev.id
    return c
  }
  // Messages de token reformulés côté panneau (tutoiement) ; platforms.js garde les siens.
  const fixErr = (e) => (e.field === 'token' ? { ...e, message: e.message.includes('hôte') ? 'L\'hôte a changé : ressaisis le token.' : 'Saisis un token pour continuer.' } : e)
  const abandon = () => { wz.token = ''; wz = null; render() }
  function goStep(n, focus) {
    wz.step = n
    render()
    const t = focus ? root.querySelector(focus) : root.querySelector('.wz-step')
    t?.focus()
  }

  function wizardView() {
    const conns = cfg?.connections ?? []
    const locked = cfg?.protection === 'unavailable'
    const creating = !wz.prev
    const fe = {} // erreurs de champ
    const okMsg = h('p', { class: 'cfg-msg ok', role: 'status', 'aria-live': 'polite', hidden: true })
    const koMsg = h('p', { class: 'cfg-msg ko', role: 'alert', hidden: true })
    const say = (text, cls) => {
      okMsg.hidden = koMsg.hidden = true
      const m = cls === 'ko' ? koMsg : okMsg
      m.className = 'cfg-msg' + (cls === 'ok' ? ' ok' : cls === 'ko' ? ' ko' : '')
      m.replaceChildren(...(cls === 'ok' ? [icon('check'), ' '] : []), text)
      m.hidden = !text
    }
    const showErrors = (errors) => {
      for (const k of Object.keys(fe)) { fe[k].hidden = true; fe[k].textContent = '' }
      const rest = []
      for (const { field, message } of errors) { if (fe[field]) { fe[field].textContent = message; fe[field].hidden = false } else rest.push(message) }
      say(rest.join(' '), 'ko')
    }
    const field = (key, label, input, ...extra) => {
      fe[key] = h('p', { class: 'cfg-err', hidden: true })
      return h('div', { class: 'cfg-field', 'data-f': key }, h('label', { for: input.id }, label), input, ...extra, fe[key])
    }
    let busy = false
    const buttons = []
    const btn = (label, cls, on) => { const b = h('button', { class: 'cfg-btn ' + cls, type: 'button', onclick: on }, label); buttons.push(b); return b }
    const setBusy = (b) => { busy = b; buttons.forEach((x) => { x.disabled = b }) }

    // --- en-tête, indicateur, abandon
    const stepEl = h('div', { class: 'wz-step', tabindex: '-1', 'aria-current': 'step' })
    const bar = h('div', { class: 'wz-bar', 'aria-hidden': 'true' })
    const fillIndicator = () => {
      const total = totalSteps()
      stepEl.textContent = `${wz.step + 1} / ${total} · ${STEP_NAMES[wz.step]}`
      bar.replaceChildren(...Array.from({ length: total }, (_, i) => h('span', { class: i <= wz.step ? 'on' : '' })))
    }
    let armed = 0
    const cancel = h('button', { class: 'cfg-btn', type: 'button', onclick: () => {
      if (!(wz.touched || wz.step > 0) || armed) { abandon(); return }
      cancel.textContent = 'Abandonner ?'
      armed = setTimeout(() => { armed = 0; cancel.textContent = 'Annuler' }, 4000)
    } }, 'Annuler')
    const header = [
      h('div', { class: 'cfg-head' }, h('h2', {}, creating ? 'Nouvelle connexion' : `Modifier ${wz.prev.name}`), cancel),
      stepEl, bar
    ]

    // --- récapitulatif (dernière étape)
    const recap = h('div', { class: 'wz-recap' })
    const fillRecap = () => {
      const d = wz.d
      const roles = d.roles.map((r) => ROLE_LABEL[r]).join(' · ')
      recap.replaceChildren(
        h('h3', {}, 'Résumé'),
        h('p', {}, `${PLATFORMS[d.platform].label} · ${hostOf(d.baseUrl.trim() || PLATFORMS[d.platform].defaultBaseUrl)}`),
        h('p', {}, `Rôles : ${roles}`),
        h('p', {}, `Périmètre : ${d.scope.length}`, needsPeople() ? ` · Équipe : ${d.team.length}` : ''),
        h('p', {}, `Token : ${wz.token ? 'à enregistrer' : 'inchangé'}`),
        d.platform === 'gitlab' && needsPeople() && d.team.length && !d.scope.length && h('p', { class: 'cfg-err' }, 'Il faut un groupe ou un projet quand tu suis des personnes.'))
    }
    const blockedSave = () => wz.d.platform === 'gitlab' && needsPeople() && wz.d.team.length > 0 && !wz.d.scope.length

    // --- enregistrement (un seul config.save, token compris)
    async function save(b) {
      if (busy) return
      const conn = connIn()
      let errors = validateConnection(conn, conns, !!wz.token).errors.map(fixErr)
      if (!wz.token && wz.prev && !wz.prev.hasToken && !errors.some((e) => e.field === 'token')) errors.push({ field: 'token', message: 'Saisis un token pour continuer. Aucun token enregistré pour cette connexion.' })
      if (wz.token && locked) errors.push({ field: 'token', message: 'Stockage sécurisé indisponible : le token ne peut pas être enregistré.' })
      if (errors.length) { showErrors(errors); return }
      showErrors([]); setBusy(true)
      const old = b.textContent
      b.textContent = 'Enregistrement…'
      try {
        const body = { connection: conn }
        if (wz.token) body.token = wz.token
        cfg = await req('config.save', body)
        wz.token = ''; wz = null; flash = ''
        render()
      } catch (e) { b.textContent = old; say(msgOf(e), 'ko'); setBusy(false) }
    }
    const saveBtn = (cls) => { const b = btn('Enregistrer', cls, () => save(b)); return b }
    const nav = (left, ...right) => h('div', { class: 'wz-nav' }, left ?? h('span'), h('div', { class: 'wz-nav-r' }, ...right))
    const back = () => btn('Retour', '', () => goStep(wz.step - 1))

    // --- combos
    const mkCombo = (kind) => {
      const d = wz.d
      const p = PLATFORMS[d.platform]
      const isScope = kind === 'scope'
      const must = isScope && d.platform === 'github' && d.roles.includes('mrs')
      return combo({
        id: isScope ? 'wz-scope' : 'wz-team', kind: isScope ? 'scope' : 'person', platform: d.platform,
        label: isScope ? p.scopeLabel + (must ? '' : ' (facultatif)') : 'Personnes à suivre',
        help: isScope ? SCOPE_HELP[d.platform] + (must ? '' : ' Vide : tout ce qui t\'est assigné.') : 'Leurs MR ouvertes apparaissent dans l\'onglet Équipe. Facultatif : tu peux n\'ajouter personne.',
        placeholder: isScope ? 'Rechercher…' : 'Rechercher une personne…',
        values: isScope ? d.scope : d.team, meta: isScope ? wz.meta.scope : wz.meta.team,
        platformLabel: () => p.label,
        normalize: (raw) => normalizeInput(raw, isScope ? 'scope' : 'person', d.platform, d.baseUrl),
        search: async (query) => {
          if (!wz) return { ok: false, reason: 'other', message: '' }
          const body = { kind: isScope ? 'scope' : 'person', connection: connIn(), query }
          if (wz.token) body.token = wz.token
          try { return await req('config.search', body) } catch (e) { return { ok: false, reason: 'other', message: msgOf(e) } }
        },
        onAuth: () => { wz.token = ''; wz.tested = ''; goStep(0, '#wz-token') },
        onChange: () => { wz.touched = true; refresh() }
      })
    }
    let refresh = () => {}

    // --- étape 1 : instance
    function step1() {
      const d = wz.d
      const p0 = () => PLATFORMS[d.platform]
      const seg = (name, items, current, disabled, on) => {
        const gid = `wz-${name}-lbl`
        return h('div', { class: 'wz-seg', role: 'radiogroup', 'aria-labelledby': gid },
          ...items.map(([v, t]) => h('label', {}, h('input', { type: 'radio', name: 'wz-' + name, value: v, checked: v === current, disabled, onchange: () => on(v) }), h('span', {}, t))))
      }
      const url = h('input', { id: 'wz-url', class: 'cfg-input', type: 'url', value: d.baseUrl, autocomplete: 'off' })
      const name = h('input', { id: 'wz-name', class: 'cfg-input', type: 'text', value: d.name, autocomplete: 'off' })
      const email = h('input', { id: 'wz-email', class: 'cfg-input', type: 'email', value: d.email, autocomplete: 'off' })
      const token = h('input', { id: 'wz-token', class: 'cfg-input', type: 'password', autocomplete: 'off', spellcheck: 'false', disabled: locked && creating }) // jamais prérempli
      const hints = { url: h('p', { class: 'cfg-hint' }), email: h('p', { class: 'cfg-hint' }), token: h('p', { class: 'cfg-hint' }) }
      const teamHint = h('p', { class: 'cfg-hint', role: 'status' }, 'Passer en « Tickets » efface l\'équipe de cette connexion.')
      const jiraNote = h('p', { class: 'cfg-hint' }, 'Jira : tickets uniquement.')
      const fUrl = field('baseUrl', 'URL de l\'instance', url, hints.url)
      const fEmail = field('email', 'E-mail du compte', email, hints.email)
      const fTok = field('token', 'Token', token, hints.token)
      const tokBtn = h('a', { class: 'cfg-btn', href: '#', role: 'button' }, 'Créer un token')
      const tokNote = h('p', { class: 'cfg-hint' }, 'Orca peut demander confirmation avant d\'ouvrir un nouvel hôte.')
      const rolesGroup = seg('roles', [['tickets', 'Tickets'], ['mrs', 'MR'], ['both', 'Les deux']], d.roles.length === 2 ? 'both' : d.roles[0], false, (v) => {
        d.roles = v === 'both' ? ['tickets', 'mrs'] : [v]
        sync()
      })
      const rolesLbl = h('span', { class: 'wz-lbl', id: 'wz-roles-lbl' }, 'Rôles')
      const fRoles = h('div', { class: 'cfg-field' }, rolesLbl, rolesGroup, teamHint, jiraNote)
      const platGroup = seg('platform', Object.keys(PLATFORMS).map((k) => [k, PLATFORMS[k].label]), d.platform, !creating, (v) => {
        const oldDef = p0().defaultBaseUrl
        d.platform = v
        if (!d.baseUrl.trim() || d.baseUrl.trim() === oldDef) { d.baseUrl = p0().defaultBaseUrl; url.value = d.baseUrl }
        d.roles = ['tickets']; d.scope = []; d.team = []; wz.meta = { scope: {}, team: {} }
        wz.token = ''; token.value = ''; d.email = ''; email.value = ''
        for (const r of rolesGroup.querySelectorAll('input')) r.checked = r.value === 'tickets'
        if (!wz.nameTouched) { d.name = autoName(); name.value = d.name }
        sync()
      })
      const fPlat = h('div', { class: 'cfg-field' }, h('span', { class: 'wz-lbl', id: 'wz-platform-lbl' }, 'Plateforme'), platGroup, !creating && h('p', { class: 'cfg-hint' }, 'La plateforme ne se change pas.'))
      const fName = field('name', 'Nom', name, h('p', { class: 'cfg-hint' }, 'Nom affiché dans la liste des sources.'))
      const primary = btn('', 'primary', () => next())
      const needsTest = () => testKey(token.value.trim() || wz.token) !== wz.tested

      const sync = () => {
        const p = p0()
        url.placeholder = p.defaultBaseUrl || 'https://exemple.atlassian.net'
        fEmail.hidden = !p.needsEmail
        hints.url.textContent = p.defaultBaseUrl ? `Par défaut : ${p.defaultBaseUrl}` : 'Adresse de l\'instance, sans chemin.'
        hints.email.textContent = 'Utilisé avec le token (Basic).'
        hints.token.textContent = (wz.prev?.hasToken ? 'Enregistré, laisser vide pour le garder. ' : wz.token ? 'Token déjà saisi : laisse vide pour le garder. ' : '') + p.tokenHelp
        const multi = p.roles.length > 1
        rolesLbl.hidden = !multi
        rolesGroup.hidden = !multi
        jiraNote.hidden = multi
        teamHint.hidden = !(d.team.length && !d.roles.includes('mrs')) // visible quand l'équipe serait effacée
        fillIndicator()
        primary.textContent = needsTest() ? 'Tester et continuer' : 'Continuer'
        if (locked && creating) primary.disabled = true
      }
      url.addEventListener('input', () => { d.baseUrl = url.value; if (!wz.nameTouched) { d.name = autoName(); name.value = d.name } sync() })
      name.addEventListener('input', () => { d.name = name.value; wz.nameTouched = true })
      email.addEventListener('input', () => { d.email = email.value; sync() })
      token.addEventListener('input', sync)
      // openExternal directement dans le clic : aucun await avant (geste utilisateur exigé).
      tokBtn.addEventListener('click', (ev) => {
        const href = p0().tokenUrl(url.value.trim() || p0().defaultBaseUrl)
        tokBtn.href = href
        if (orca.shell?.openExternal) { ev.preventDefault(); orca.shell.openExternal(href) } // sinon : le lien s'ouvre normalement (repli)
      })

      // Lit le DOM de l'étape 1 ; le token passe en mémoire (jamais relu depuis le DOM ensuite).
      const read = () => { d.name = name.value; d.baseUrl = url.value; d.email = email.value; const t = token.value.trim(); if (t) wz.token = t }
      // Validation locale (hors périmètre : il se règle aux étapes suivantes). Renvoie les erreurs.
      const check = () => {
        const errors = validateConnection(connIn(), conns, !!wz.token).errors.filter((e) => e.field !== 'scope').map(fixErr)
        if (!wz.token && wz.prev && !wz.prev.hasToken && !errors.some((e) => e.field === 'token')) errors.push({ field: 'token', message: 'Saisis un token pour continuer. Aucun token enregistré pour cette connexion.' })
        if (wz.token && locked) errors.push({ field: 'token', message: 'Stockage sécurisé indisponible : le token ne peut pas être enregistré.' })
        return errors
      }
      async function next() {
        if (busy) return
        read()
        const errors = check()
        if (errors.length) { showErrors(errors); return }
        showErrors([])
        if (!needsTest()) { leave(); return }
        say('Test en cours…', 'info'); primary.textContent = 'Test en cours…'
        setBusy(true)
        const my = wz
        try {
          // ponytail: le test n'a besoin que de l'identité ; on l'envoie en « tickets » sans équipe pour que le worker n'exige pas le périmètre (GitHub + MR).
          const res = await req('config.test', { connection: { ...connIn(), roles: ['tickets'], team: [] }, ...(wz?.token ? { token: wz.token } : {}) })
          if (wz !== my) return
          if (res.ok) {
            wz.tested = testKey(wz.token)
            say(`Connecté en tant que ${res.user}.`, 'ok')
            setTimeout(() => { if (wz === my && wz.step === 0) leave() }, 600)
            return
          }
          say(res.message, 'ko')
        } catch (e) { if (wz !== my) return; say(msgOf(e), 'ko') }
        setBusy(false); sync()
      }
      const leave = () => {
        token.value = '' // le champ est vidé puis démonté : le token n'existe plus dans le DOM
        if (!d.roles.includes('mrs')) { d.team = []; wz.meta.team = {} }
        goStep(1)
      }

      sync()
      const form = h('form', { class: 'cfg-form', autocomplete: 'off', onsubmit: (e) => e.preventDefault(),
        oninput: () => { wz.touched = true },
        onkeydown: (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'radio' && !busy) { e.preventDefault(); primary.click() } } },
        fPlat, fName, fUrl, fEmail, fTok,
        h('div', { class: 'cfg-row-btns' }, tokBtn), tokNote,
        fRoles,
        nav(null, ...(creating ? [primary] : [saveBtnStep1(read), primary])))
      return form
    }
    const saveBtnStep1 = (read) => { const b = btn('Enregistrer', '', () => { read(); void save(b) }); return b }

    // --- étape 2 : périmètre
    function step2() {
      const d = wz.d
      const must = d.platform === 'github' && d.roles.includes('mrs')
      const c = mkCombo('scope')
      const need = h('p', { class: 'cfg-hint' }, 'Choisis au moins une organisation ou un dépôt.')
      const last = !needsPeople()
      const go = last ? saveBtn('primary') : btn('Continuer', 'primary', () => goStep(2))
      refresh = () => {
        need.hidden = !(must && !d.scope.length)
        if (must) go.disabled = !d.scope.length
        if (last) fillRecap()
      }
      refresh()
      return h('div', { class: 'cfg-form' }, c.el, need, last && recap,
        nav(back(), ...(!last && !creating ? [saveBtn('')] : []), go))
    }

    // --- étape 3 : personnes
    function step3() {
      const c = mkCombo('person')
      const save3 = saveBtn('primary')
      refresh = () => { fillRecap(); save3.disabled = blockedSave() }
      refresh()
      return h('div', { class: 'cfg-form' }, c.el, recap, nav(back(), save3))
    }

    fillIndicator()
    const body = [step1, step2, step3][wz.step]()
    return h('div', { class: 'cfg wz' },
      ...header,
      protectionNote(creating),
      body,
      okMsg, koMsg)
  }

  render()
  void load()
}
