// Worker de Tasker : collecte les runs d'orchestration via la CLI Orca et exécute les actions des panneaux.
import type { OrcaWorkerApi } from 'orca/worker'
import { execFile } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync, readFileSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { gzipSync, gunzipSync } from 'node:zlib'
import { join, dirname } from 'node:path'
import type { Data, Run, Task, Worker, Message, Local, Action } from './protocol'

const ORCA = process.env.ORCA_CLI_COMMAND || '/Applications/Orca.app/Contents/Resources/bin/orca'
const KEY = 'data.v1', LOCAL = 'local.v1', WCACHE = 'workers.v3', FOCUS = 'focus.v1'
const SELF = 'local.runs'          // ce plugin (ouvrir un de ses panneaux)
const RUNS = 'local.runs'      // plugin qui affiche la page d'un run (.orca-runs)
// La page est un fichier temporaire : le dump JSON des données, compressé en gzip ; l'éditeur du plugin le décompresse et l'affiche.
// Orca ouvre son dossier comme workspace la première fois.
// Un fichier par run (<run_id>.orca-runs) avec le dump complet de ce seul run, réécrit à chaque collecte s'il a été ouvert.
const DIR = join(tmpdir(), 'orca-runs')   // repli, et fichiers de commande des réponses
// Le fichier de page vit dans le workspace courant (le dossier temporaire si Orca ne le donne pas) et est retiré à la fin :
// à l'arrêt du plugin, et au démarrage pour ceux qu'un arrêt brutal aurait laissés (liste gardée en storage).
const PAGES = 'pages.v1'
const written = new Map<string, string>()   // run_id -> fichier écrit
let where: () => Promise<string> = async () => DIR
const slice = (data: Data, runId: string): Data => ({
  runs: data.runs.filter((r) => r.id === runId), tasks: data.tasks.filter((t) => t.run_id === runId),
  messages: data.messages.filter((m) => m.run_id === runId), updatedAt: data.updatedAt
})
const dump = (data: Data, runId: string, focus?: unknown) => gzipSync(JSON.stringify({ ...slice(data, runId), ...(focus ? { focus } : {}) }))
async function writeDump(data: Data, runId: string, focus?: unknown): Promise<string> {
  const dir = await where(); mkdirSync(dir, { recursive: true })
  const file = join(dir, `${runId}.orca-runs`)
  writeFileSync(file, dump(data, runId, focus)); written.set(runId, file)
  return file
}
function refreshDumps(data: Data) { for (const [id, f] of written) if (existsSync(f) && data.runs.some((r) => r.id === id)) writeFileSync(f, dump(data, id)) }
function removePages(files: Iterable<string>) { for (const f of files) rmSync(f, { force: true }); written.clear() }

// data.v1 dépasse le quota de storage en clair (spec/body complets) : on le stocke compressé ; lit aussi l'ancien format (objet)
const pack = (d: Data) => gzipSync(JSON.stringify(d)).toString('base64')
const unpack = (v: unknown): Data | null => typeof v === 'string' ? JSON.parse(gunzipSync(Buffer.from(v, 'base64')).toString()) : (v as Data | null) ?? null
// Storage et panneaux reçoivent une version allégée (sans spec ni corps de rapport) ; le détail passe par task.detail
const slim = (d: Data): Data => ({ ...d, tasks: d.tasks.map((t) => ({ ...t, spec: '', lite: true, result: t.result && { ...t.result, body: '' } })) })
const fail = (msg: string) => Object.assign(new Error(msg), { code: 'action_failed' })
const sh = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`
/** Lance une commande `orca …` dans un terminal Orca éphémère (Orca exige un terminal appelant) et renvoie sa réponse JSON. */
export async function inTerminal(x: Exec, args: string[], wait = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<any> {
  mkdirSync(DIR, { recursive: true })
  const out = join(DIR, `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`)
  const cmd = `${[ORCA, ...args, '--json'].map(sh).join(' ')} > ${sh(out)} 2>&1; exit`
  // Orca connaît le dossier temporaire par son vrai chemin (/private/var/… et non /var/…) ;
  // à défaut de projet des runs (page jamais ouverte), le premier workspace d'Orca fait l'affaire
  const first = await cli(x, ['worktree', 'list']).then((r) => r.worktrees?.[0]?.id).catch(() => null)
  let term: any
  for (const sel of [`path:${realpathSync(DIR)}`, ...(first ? [`id:${first}`] : [])]) {
    term = await cli(x, ['terminal', 'create', '--worktree', sel, '--title', 'Réponse à un agent', '--command', cmd]).catch(() => null)
    if (term) break
  }
  if (!term) throw fail('impossible d’ouvrir un terminal pour envoyer la réponse')
  try {
    for (let i = 0; i < 60 && !(existsSync(out) && readFileSync(out, 'utf8').trim()); i++) await wait(250)
    const raw = existsSync(out) ? readFileSync(out, 'utf8').trim() : ''
    try { return JSON.parse(raw.split('\n')[0]) } catch { return { ok: false, error: { message: raw.split('\n').pop() || 'pas de réponse de la CLI' } } }
  } finally {
    rmSync(out, { force: true })
    const handle = term?.terminal?.handle
    if (handle) await cli(x, ['terminal', 'close', '--terminal', handle]).catch(() => {})
  }
}

/** Réponse à une question : directe si Orca l'accepte ; sinon (le run est lié à son coordinateur) on la transmet au
 *  coordinateur, qui répond lui-même. */
export async function answer(x: Exec, m: { id: string; run_id: string; subject: string }, text: string, wait?: (ms: number) => Promise<unknown>) {
  const r = await inTerminal(x, ['orchestration', 'reply', '--id', m.id, '--run', m.run_id, '--body', text], wait)
  if (r.ok) return { message: `Réponse envoyée : ${text}` }
  const coord = /bound to ([\w:.-]+?)\.\s/.exec(String(r.error?.message))?.[1]
  if (!coord) throw fail(r.error?.message ?? 'réponse refusée')
  const body = `Ton owner a répondu depuis l'Inbox à la question ${m.id} (« ${m.subject} ») : « ${text} ».\n` +
    `Transmets cette réponse telle quelle : orca orchestration reply --id ${m.id} --body ${sh(text)}`
  const s = await inTerminal(x, ['orchestration', 'send', '--to', coord, '--type', 'status', '--subject', `Réponse de ton owner à ${m.id}`, '--body', body], wait)
  if (!s.ok) throw fail(s.error?.message ?? 'transmission refusée')
  return { message: `Réponse transmise au coordinateur : ${text}` }
}

export type Exec = (args: string[], timeout?: number) => Promise<string>
const exec: Exec = (args, timeout = 20_000) => new Promise((resolve, reject) =>
  execFile(ORCA, args, { timeout, maxBuffer: 32 << 20 }, (err, out, stderr) =>
    err ? reject(fail((stderr || err.message).trim().split('\n').pop() ?? 'échec')) : resolve(out)))

async function cli<T = any>(x: Exec, args: string[]): Promise<T> {
  const out = await x([...args, '--json'])
  const j = JSON.parse(out)
  if (!j.ok) throw fail(j.error?.message ?? 'échec CLI')
  return j.result
}
const obj = (v: unknown) => { if (typeof v !== 'string') return v ?? null; try { return JSON.parse(v) } catch { return null } }
const arr = (v: unknown): string[] => { const o = obj(v); return Array.isArray(o) ? o : [] }

/** Parallélisme borné : la CLI répond vite mais on évite de lancer 50 process d'un coup. */
async function pool<T, R>(xs: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length); let i = 0
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => { while (i < xs.length) { const k = i++; out[k] = await f(xs[k]) } }))
  return out
}

const failureText = (v: unknown) => { const o: any = obj(v); return o && typeof o === 'object' ? o.subject ?? o.body ?? null : (v as string) ?? null }
// Un worker sur un serveur appairé n'a localement qu'un enregistrement vide (stage server_record) : on interroge son serveur
const env = (host?: string | null) => host && host !== 'local' ? ['--environment', host] : []
/* Tokens d'un worker. Orca ne les expose pas : on remonte à la session Claude du worker, sur sa machine
   (en local, ou par SSH sur le serveur appairé, avec l'alias de la cible SSH d'Orca). Échec, pas de SSH : pas de tokens. */
const TOKENS_SH = `# Tokens d'un worker Orca : session Orca -> sessions Claude (agent-session-domain.db) -> somme des usage des JSONL.
# Lu en octets bruts (pas de sqlite3 dans le conteneur) : on garde la version la plus récente (updatedAt) de l'enregistrement.
export LC_ALL=C
sid=$1; db=$2
rec=$(cat "$db" "$db-wal" 2>/dev/null | tr '\\000' '\\n' | grep -ao "\\"sessionId\\":\\"$sid\\",\\"location\\".*" | sed 's/{"schemaVersion".*//' \\
  | while IFS= read -r l; do printf '%s %s\\n' "$(printf %s "$l" | grep -ao '"updatedAt":[0-9]*' | head -1 | cut -d: -f2)" "$l"; done | sort -n | tail -1)
[ -n "$rec" ] || exit 3
home=$(printf %s "$rec" | grep -ao '"accountHome":{"variable":"[^"]*","path":"[^"]*"' | head -1 | sed 's/.*"path":"//; s/"$//')
model=$(printf %s "$rec" | grep -ao '"options":{[^}]*}' | head -1 | grep -o '"model":"[^"]*"' | sed 's/.*:"//; s/"$//')
files=$(printf %s "$rec" | grep -ao '"handle":{"provider":"claude","sessionId":"[^"]*"' | sed 's/.*"sessionId":"//; s/"$//' | sort -u \\
  | while read -r c; do find "\${home:-$HOME/.claude}/projects/" -maxdepth 2 -name "$c.jsonl"; done)
[ -n "$files" ] || exit 4
printf '%s\\n' "$files" | while IFS= read -r f; do cat "$f"; done | jq -Rnc --arg model "$model" '[inputs|fromjson?|select(.type=="assistant" and .message.usage)|{(.message.id):.message.usage}]|(add//{})|[.[]]
  |{model:$model, input:(map(.input_tokens//0)|add//0), cacheWrite:(map(.cache_creation_input_tokens//0)|add//0), cacheRead:(map(.cache_read_input_tokens//0)|add//0), output:(map(.output_tokens//0)|add//0)}'
`
const APP = join(homedir(), 'Library/Application Support/orca')
const run = (cmd: string, args: string[], input = '', timeout = 20_000) => new Promise<string>((resolve, reject) => {
  const p = execFile(cmd, args, { timeout, maxBuffer: 8 << 20 }, (err, out) => err ? reject(err) : resolve(out))
  p.stdin?.end(input)
})
/** Nom de l'environnement appairé -> alias SSH, depuis les cibles SSH enregistrées dans Orca */
async function sshHosts(): Promise<Record<string, string>> {
  try {
    const out = await run('sqlite3', ['-readonly', join(APP, 'profiles/local-default/profile-state.db'), "select payload from profile_state_documents where domain='sshTargets'"])
    return Object.fromEntries((JSON.parse(out) as any[]).map((t) => [t.label, t.configHost || t.host]))
  } catch { return {} }
}
async function tokensOf(session: string, host: string, ssh: Record<string, string>): Promise<Worker['tokens']> {
  try {
    const out = host === 'local'
      ? await run('sh', ['-s', '--', session, join(APP, 'agent-session-domain.db')], TOKENS_SH)
      : ssh[host] ? await run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', ssh[host], 'sh', '-s', '--', session, '.orca/agent-session-domain.db'], TOKENS_SH) : ''
    const t = out.trim() ? JSON.parse(out) : null
    return t && t.input + t.cacheWrite + t.cacheRead + t.output > 0 ? t : null
  } catch { return null }
}

type WDetail = Pick<Worker, 'dispatchedAt' | 'completedAt' | 'lastHeartbeatAt' | 'failureCount' | 'lastFailure' | 'retryOfDispatchId' | 'model' | 'agent' | 'effort' | 'launchedFrom' | 'creatorDispatchId' | 'followUpOf' | 'path' | 'terminationReason' | 'mode' | 'tokens'>
async function workerDetail(x: Exec, id: string, host = 'local', ssh: Record<string, string> = {}, tokens = true): Promise<WDetail | null> {
  try {
    const r = await cli(x, ['orchestration', 'worker-show', '--dispatch', id, '--full', ...env(host)])
    const d = r.dispatch ?? {}
    return {
      dispatchedAt: d.dispatchedAt ?? d.createdAt ?? null, completedAt: d.completedAt ?? null,
      lastHeartbeatAt: d.lastHeartbeatAt ?? null, failureCount: d.failureCount ?? 0,
      // lastFailure est parfois le rapport du worker en JSON : on garde son sujet
      lastFailure: failureText(d.lastFailure),
      retryOfDispatchId: d.retryOfDispatchId ?? null,
      ...((o, l) => ({ agent: l?.agent ?? o?.agent ?? null, model: l?.model ?? null, effort: l?.effort ?? null, mode: o?.mode?.mode ?? null }))(r.worker?.startOptions, r.worker?.startOptions?.launch?.effective),
      // coordinatedFrom : la machine Orca qui a lancé le worker ; creatorDispatchId : le worker qui l'a lancé, s'il y en a un
      launchedFrom: r.coordinatedFrom ?? null, creatorDispatchId: d.creatorDispatchId ?? null, followUpOf: d.followUpOf ?? null,
      path: String(r.worker?.worktreeId ?? '').split('::')[1] ?? null, terminationReason: d.terminationReason ?? null,
      // undefined = pas lu (réglage coupé) : relu si on le réactive ; null = lu, rien à compter
      tokens: !tokens ? undefined : /^structured:/.test(d.processIncarnation ?? '') ? await tokensOf(d.processIncarnation.slice(11), host, ssh) : null
    }
  } catch { return null }
}

export async function collect(x: Exec, local: Local, wcache: Record<string, WDetail>, tokens = true): Promise<{ data: Data; wcache: Record<string, WDetail> }> {
  const runsRaw: any[] = (await cli(x, ['orchestration', 'run-list'])).runs
  const runs: Run[] = runsRaw.map((r) => ({
    id: r.id, objective: r.id === 'run_unbound' ? 'Courrier hors run' : r.legacy ? 'Tâches héritées (lecture seule)' : r.objective ?? r.id,
    ...(r.id === 'run_unbound' ? { special: 'unbound' as const } : {}),
    ...(r.legacy ? { special: 'legacy' as const, legacy: true } : {}),
    ...(local.archive && r.id in local.archive ? { archived: local.archive[r.id] } : {})
  }))
  const per = await pool(runs, 4, async (r) => {
    const [t, m, w] = await Promise.all([
      cli(x, ['orchestration', 'task-list', '--run', r.id, '--full']).catch(() => ({ tasks: [] })),
      cli(x, ['orchestration', 'inbox', '--run', r.id, '--full']).catch(() => ({ messages: [] })),
      // worker-list est paginé (10 par défaut) : un appel par run, 100 max
      cli(x, ['orchestration', 'worker-list', '--run', r.id, '--limit', '100']).catch(() => ({ workers: [] }))
    ])
    return { tasks: t.tasks ?? [], messages: m.messages ?? [], workers: w.workers ?? [] }
  })
  const wl: any[] = per.flatMap((p) => p.workers)
  // worker-show : une fois par worker ; le détail d'un worker fini ne bouge plus, on le garde en cache
  const next: Record<string, WDetail> = {}
  const ssh = tokens && wl.some((w) => w.host && w.host !== 'local' && !wcache[w.dispatchId]?.completedAt) ? await sshHosts() : {}
  await pool(wl, 6, async (w) => {
    const c = wcache[w.dispatchId]
    next[w.dispatchId] = (c && c.completedAt && (!tokens || c.tokens !== undefined)) ? c : (await workerDetail(x, w.dispatchId, w.host, ssh, tokens)) ?? c ?? ({} as WDetail)
  })
  const workers: Worker[] = wl.map((w) => {
    const [, path = w.workspace ?? ''] = String(w.workspace ?? '').split('::')
    return {
      dispatchId: w.dispatchId, taskId: w.taskId,
      // La CLI dit « ready »/« live » pour un worker au travail ; l'interface (maquette) attend running/alive, waiting s'il attend une réponse
      state: w.state === 'ready' || w.state === 'starting' ? ((w.attention ?? []).includes('input') ? 'waiting' : 'running') : w.state,
      liveness: (w.liveness === 'live' ? 'alive' : w.liveness) ?? null, terminalState: w.terminalState ?? null,
      terminal: w.terminal ?? null, worktreeId: w.workspace ?? null, workspace: path, host: w.host ?? 'local',
      attention: w.attention ?? [], failureCount: 0, lastFailure: null, lastHeartbeatAt: null, retryOfDispatchId: null,
      model: null, dispatchedAt: null, completedAt: null, ...next[w.dispatchId],
      lastFailure: failureText(next[w.dispatchId]?.lastFailure),   // aussi pour le cache écrit avant ce décodage
      ...(tokens ? {} : { tokens: null })
    }
  })
  const ts = (s: string | null) => s ? Date.parse(s.includes('T') ? s : s.replace(' ', 'T') + 'Z') : 0
  const tasks: Task[] = per.flatMap((p) => p.tasks).map((t: any) => ({
    id: t.id, run_id: t.run_id, parent_id: t.parent_id ?? null, deps: arr(t.deps), task_title: t.task_title ?? t.display_name ?? t.id,
    spec: t.spec ?? '', status: t.status, created_at: t.created_at ?? null, completed_at: t.completed_at ?? null,
    result: (() => { const r = obj(t.result); return r && typeof r === 'object' ? { outcome: r.outcome ?? '', subject: r.subject ?? '', body: r.body ?? '' } : null })(),
    workers: workers.filter((w) => w.taskId === t.id).sort((a, b) => ts(a.dispatchedAt) - ts(b.dispatchedAt))
  }))
  const now = Date.now()
  // Les questions d'un worker ont pour sujet « Question » : le vrai texte est dans payload.question
  const subjectOf = (m: any, p: any) => (!m.subject || m.subject === 'Question') && typeof p?.question === 'string'
    ? p.question.split('\n')[0].slice(0, 140) : m.subject ?? ''
  const messages: Message[] = per.flatMap((p) => p.messages).map((m: any) => ({
    id: m.id, run_id: m.run_id, type: m.type, subject: subjectOf(m, obj(m.payload)), body: m.body ?? '',
    created_at: m.created_at, thread_id: m.thread_id ?? m.id, read: m.read ? 1 : 0, sequence: m.sequence ?? 0,
    from_handle: m.from_handle ?? null, to_handle: m.to_handle ?? null, payload: (obj(m.payload) as any) ?? {},
    closed: !!local.closed[m.id], deleted: !!local.deleted?.[m.id], snoozeUntil: local.snooze[m.id] && local.snooze[m.id] > now ? local.snooze[m.id] : 0
  }))
  return { data: { runs, tasks, messages, updatedAt: now }, wcache: next }
}

/** Ce que fait chaque bouton. Les commandes qui agissent sur un agent passent par la CLI, comme à la main. */
type Out = { role: string; text: string; ts?: number }
export async function act(x: Exec, a: Action, data: Data | null, local: Local): Promise<{ message: string; local?: Local; refresh?: boolean; output?: Out[] }> {
  // Le plugin appelle la CLI sans identité : Orca le rattache au dernier run choisi par run-use. On choisit le bon avant d'agir.
  // run-use peut lui-même être refusé (pas de terminal appelant) : on tente, sans bloquer l'action
  const bind = (run: string) => cli(x, ['orchestration', 'run-use', '--id', run]).catch(() => {})
  const msg = (id: string) => data?.messages.find((m) => m.id === id)
  const task = (id: string) => data?.tasks.find((t) => t.id === id)
  const lastW = (id: string) => { const t = task(id); return t?.workers[t.workers.length - 1] }
  switch (a.kind) {
    case 'reply': {
      const m = msg(a.id); if (!m) throw fail('message introuvable')
      return { ...(await answer(x, m, a.text)), refresh: true }
    }
    case 'archive': {
      // archivé à la main (true), sorti des archives (false) ; sans choix, le panneau archive les runs terminés
      return { message: a.value ? 'Run archivé' : 'Run sorti des archives', local: { ...local, archive: { ...local.archive, [a.id]: a.value } }, refresh: true }
    }
    case 'close': case 'reopen': case 'snooze': case 'delete': {
      const l: Local = { ...local, closed: { ...local.closed }, snooze: { ...local.snooze }, deleted: { ...local.deleted } }
      delete l.snooze[a.id]
      // ponytail: la CLI ne supprime pas de message ; « supprimer » le masque dans le plugin
      if (a.kind === 'delete') { l.deleted[a.id] = true; return { message: 'Supprimé de l’Inbox', local: l, refresh: true } }
      if (a.kind === 'close') l.closed[a.id] = true
      else { delete l.closed[a.id]; if (a.kind === 'snooze') l.snooze[a.id] = Date.now() + 3_600_000 }
      return { message: a.kind === 'close' ? 'Marqué comme traité' : a.kind === 'snooze' ? 'Reporté d’une heure' : 'Rouvert', local: l, refresh: true }
    }
    case 'output': {
      // Les workers sont souvent des chats sans terminal : worker-read lit ce qu'ils ont fait, pour tous
      const host = data?.tasks.flatMap((t) => t.workers).find((w) => w.dispatchId === a.id)?.host
      const r = await cli(x, ['orchestration', 'worker-read', '--dispatch', a.id, '--limit', '200', ...env(host)])
      const output: Out[] = (r.transcript?.messages ?? []).flatMap((m: any) => (m.blocks ?? []).map((b: any) => ({
        role: b.type === 'text' ? (m.role === 'user' ? 'user' : 'assistant') : 'tool', ts: m.timestamp,
        text: b.type === 'text' ? String(b.text ?? '') : `${b.name ?? b.type}${b.input ? ' ' + JSON.stringify(b.input).slice(0, 300) : ''}`
      }))).filter((o: Out) => o.text.trim())
      if (!output.length && r.terminal?.text) output.push({ role: 'tool', text: String(r.terminal.text) })
      return { message: '', output }
    }
    case 'stop': {
      const w = lastW(a.id); if (!w) throw fail('aucun worker')
      await bind(task(a.id)!.run_id)
      await cli(x, ['orchestration', 'worker-stop', '--dispatch', w.dispatchId])
      return { message: 'Worker arrêté : la tâche peut être relancée', refresh: true }
    }
    case 'retry': {
      const t = task(a.id), w = lastW(a.id); if (!t) throw fail('tâche introuvable')
      // ponytail: relance avec claude dans le même worktree ; le choix de l'agent et du modèle viendra si besoin
      await bind(t.run_id)
      await cli(x, ['orchestration', 'worker-start', '--task', t.id, '--run', t.run_id, '--agent', 'claude',
        ...(w ? ['--retry-of', w.dispatchId] : []), ...(w?.worktreeId ? ['--worktree', `id:${w.worktreeId}`] : [])])
      return { message: 'Tâche relancée', refresh: true }
    }
    case 'panel': {
      await cli(x, ['plugin', 'open', SELF, '--panel', a.panel])
      return { message: '' }
    }
    case 'page': {
      const runId = a.focus?.runId ?? data?.runs.find((r) => !r.special)?.id
      if (!runId || !data) throw fail('aucun run à ouvrir')
      const file = await writeDump(data, runId, a.focus)
      await cli(x, ['plugin', 'open', RUNS, '--editor', file])
      // Repli dans le dossier temporaire : Orca l'ouvre dans un projet créé pour lui, on le masque de la barre latérale
      if (dirname(file) === DIR) await cli(x, ['repo', 'hide', '--repo', `path:${DIR}`]).catch(() => {})
      return { message: 'Page ouverte' }
    }
  }
}

/** Texte de la barre de statut : tâches en cours, et ce qui attend l'owner (mêmes règles que « à traiter » dans ui.js). */
export function statusOf(d: Data): { text: string; tone: 'neutral' | 'warning' } {
  const running = d.tasks.filter((t) => t.status === 'dispatched').length
  const answered = (m: Message) => d.messages.some((r) => r.id !== m.id && r.thread_id === m.thread_id)
  const todo = d.messages.filter((m) => !m.closed && !m.deleted && !m.snoozeUntil &&
    (((m.type === 'question' || m.type === 'decision_gate') && !answered(m)) || (m.type === 'escalation' && !m.read))).length
  return { text: `Runs ${running}${todo ? ` · ${todo} à traiter` : ''}`, tone: todo ? 'warning' : 'neutral' }
}

export default function activate(orca: OrcaWorkerApi, x: Exec = exec): void {
  let inflight: Promise<Data> | null = null
  let full: Data | null = null   // dernière collecte complète, en mémoire seulement
  // workspace courant : son id (workspace.readContext) puis son chemin (workspace.list) ; sans la capacité, le repli reste le dossier temporaire
  where = async () => {
    try {
      const ctx = (await orca.host.call('workspace.readContext')) as any
      const list = ((await orca.host.call('workspace.list')) as any).workspaces as any[]
      const ws = list.find((w) => w.id === ctx?.workspaceId) ?? list.find((w) => w.hostId === 'local' && w.branch === ctx?.branch && w.name === ctx?.displayName)
      orca.log(`page: contexte ${JSON.stringify(ctx)} -> ${ws?.path ?? 'aucun workspace'} (${list.length} workspaces)`)
      if (ws?.path) return ws.path as string
    } catch (e) { orca.log(`page: workspace illisible (${(e as Error).message})`) /* ponytail: dossier temporaire */ }
    return DIR
  }
  void (async () => { removePages(((await orca.storage.get(PAGES)) as string[] | null) ?? []); await orca.storage.set(PAGES, []) })()
  const getLocal = async (): Promise<Local> => ({ closed: {}, snooze: {}, deleted: {}, archive: {}, ...((await orca.storage.get(LOCAL)) as Local | null) })
  // ponytail: une seule collecte à la fois ; les demandes en rafale reçoivent la même promesse
  const refresh = () => inflight ??= (async () => {
    const { data, wcache } = await collect(x, await getLocal(), ((await orca.storage.get(WCACHE)) as any) ?? {},
      (await orca.settings.get('tokens.enabled')) !== false)
    await orca.storage.set(WCACHE, wcache)
    full = data
    const lite = slim(data)
    await orca.storage.set(KEY, pack(lite))
    refreshDumps(data)
    // signal seul : les données dépassent la limite de 256 Kio d'un événement
    orca.panels.post('data.updated', null)
    void orca.host.call('statusBar.update', { id: 'count', ...statusOf(data) }).catch(() => {})
    return lite
  })().finally(() => { inflight = null })

  orca.commands.register('open', async () => { await x(['plugin', 'open', SELF, '--panel', 'tasks']) })
  orca.panels.handle('data.get', async () => unpack(await orca.storage.get(KEY)))
  orca.panels.handle('task.detail', async ({ id }: { id: string }) => {
    const t = (full ?? await refresh()).tasks.find((x) => x.id === id)
    return t ? { spec: t.spec, result: t.result } : null
  })
  orca.panels.handle('data.refresh', () => refresh())
  orca.panels.handle('focus.get', async () => ((await orca.storage.get(FOCUS)) as any) ?? null)
  orca.panels.handle('action', async (a: Action) => {
    if (a.kind === 'page') { await orca.storage.set(FOCUS, a.focus ?? null); orca.panels.post('focus', a.focus ?? null) }
    // le panneau visé reçoit sa consigne après s'être ouvert (il est peut-être en train de charger)
    if (a.kind === 'panel') setTimeout(() => orca.panels.post('panel.focus', a), 400)
    const r = await act(x, a, unpack(await orca.storage.get(KEY)), await getLocal())
    if (r.local) await orca.storage.set(LOCAL, r.local)
    if (a.kind === 'page') await orca.storage.set(PAGES, [...written.values()])
    if (r.refresh) void refresh().catch(() => {})
    // Orca refuse une réponse qui contient undefined : output seulement s'il existe
    return r.output ? { message: r.message, output: r.output } : { message: r.message }
  })
  // ponytail: sondage périodique (réglage refresh.seconds) (dumps des pages et panneaux) ; un abonnement aux événements d'orchestration le remplacera s'il en existe un
  const schedule = async () => {
    const s = Number((await orca.settings.get('refresh.seconds')) ?? 15)
    clearInterval(timer)
    timer = setInterval(() => { void refresh().catch(() => {}) }, s * 1000)
    timer.unref()
  }
  orca.settings.onDidChange(() => { void schedule(); void refresh().catch(() => {}) })
  void schedule()
  // premier compteur sans attendre l'intervalle
  setTimeout(() => { void refresh().catch(() => {}) }, 2_000).unref()
}
let timer: ReturnType<typeof setInterval> | undefined
export function deactivate(): void { clearInterval(timer); removePages([...written.values()]) }
