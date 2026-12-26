// Worker : collecte (src/collect.ts) et boutons Claude du panneau.
import type { OrcaWorkerApi } from 'orca/worker'
import { execFile } from 'node:child_process'
import type { Brief, OpenInput, Ticket } from './protocol'
import type { Adapters } from './sources/types'
import { registerConfig } from './config'
import { collect } from './collect'
import { adapters as realAdapters } from './sources'
import { urgent } from './logic.js'

// v3 : me[], sources[], Mr.platform, Ticket.source, Epic.url
const KEY = 'brief.v3'
const ORCA = process.env.ORCA_CLI_COMMAND || '/Applications/Orca.app/Contents/Resources/bin/orca'

const fail = (msg: string) => Object.assign(new Error(msg), { code: 'action_failed' })
function run(file: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(file, args, { timeout, maxBuffer: 8 << 20 }, (err, stdout, stderr) =>
      err ? reject(fail((stderr || err.message).trim().split('\n').pop() ?? 'échec')) : resolve(stdout)))
}

const mrLine = (m: { ref: string; url: string; title: string; author: string }) => `- ${m.ref} (${m.url}) : « ${m.title} », par ${m.author}`

/**
 * Consigne du Claude lancé dans le floating workspace.
 * Ticket : contexte seulement, aucune action ; Claude se fait d'abord sa vision de l'état du ticket, puis ouvre la discussion.
 * MR : le Claude du floating workspace ouvre ou crée lui-même le workspace, sans bot intermédiaire.
 */
export function promptFor(input: OpenInput, ticket?: Ticket): string {
  if (input.kind === 'ticket') {
    const t = ticket
    const ctx = [
      `Ticket ${input.key}${t?.url ? ` (${t.url})` : ''} : « ${input.title} ».`,
      t ? `Statut Jira : ${t.status}${t.epic ? ` ; Epic ${t.epic.key} « ${t.epic.name} »` : ''}.` : '',
      t?.mrs.length ? `MR ouvertes :\n${t.mrs.map(mrLine).join('\n')}` : 'Aucune MR ouverte connue.',
      t?.closed.length ? `MR mergées ou fermées (les plus récentes) :\n${t.closed.map((m) => `${mrLine(m)}, ${m.state} le ${m.at}`).join('\n')}` : ''
    ].filter(Boolean).join('\n')
    return [
      `Contexte, ouvert depuis le panneau « Tickets en cours » :\n${ctx}`,
      `Avant de me parler, fais-toi ta propre vision de l'état de ce ticket, en lecture seule : la description et la Definition of Done (\`orca jira issue ${input.key}\`), les commentaires (MCP Atlassian), l'état réel des MR (CI, discussions, ce qui reste), les workspaces Orca qui existent déjà pour ce ticket (\`orca reference find ${input.key}\`, \`orca worktree ps\` sur chaque environnement).`,
      `Ne fais aucune action : pas de workspace, pas de commit, pas de commentaire, pas de message à un autre bot. Ensuite, résume-moi en quelques lignes où en est le ticket (fait, en cours, reste à faire, ce qui bloque), et demande-moi ce que je veux faire.`
    ].join('\n\n')
  }
  return [
    `Je veux travailler sur la MR ${input.ref} (${input.url}) : « ${input.title} », branche ${input.branch}${input.ticket ? `, ticket ${input.ticket}` : ''}.`,
    `Ouvre toi-même le travail, sans passer par un autre bot : s'il existe déjà un workspace Orca sur cette branche (\`orca worktree ps\` sur chaque environnement), lances-y Claude ; sinon crée un worktree sur la branche${input.ticket ? `, rattaché au groupe du ticket ${input.ticket} (crée le groupe s'il manque)` : ''}, et lances-y Claude.`,
    `Dis-moi où Claude a été ouvert, puis relaie-moi ses questions.`
  ].join('\n\n')
}

const FLOATING = 'id:global-floating-terminal'
async function openClaude(orca: OrcaWorkerApi, input: OpenInput, launch: (prompt: string) => Promise<unknown>) {
  // Contexte du ticket repris du dernier brief en cache (statut, Epic, MR ouvertes et fermées).
  const brief = (await orca.storage.get(KEY)) as Brief | null
  const ticket = input.kind === 'ticket'
    ? [...(brief?.mine.tickets ?? []), ...(brief?.team.tickets ?? [])].find((t) => t.key === input.key) : undefined
  await launch(promptFor(input, ticket))
  return { message: `Claude ouvert dans le floating workspace pour ${input.kind === 'ticket' ? input.key : input.ref}.` }
}

export default function activate(
  orca: OrcaWorkerApi,
  collectFn?: () => Promise<Brief>,
  launch: (prompt: string) => Promise<unknown> = (prompt) =>
    run(ORCA, ['agent', 'launch', '--agent', 'claude', '--worktree', FLOATING, '--surface', 'chat', '--focus', '--prompt', prompt, '--json'], 30_000),
  adapters: Adapters = realAdapters
): void {
  registerConfig(orca, adapters)
  orca.commands.register('open', async () => { await run(ORCA, ['plugin', 'open', 'local.tickets-en-cours', '--panel', 'tickets-en-cours'], 20_000) })
  const badge = (b: Brief) => {
    const n = b.mine.tickets.filter(urgent).length
    return orca.host.call('statusBar.update', { id: 'count', text: n ? `Tickets · ${n} à débloquer` : 'Tickets', tone: n ? 'warning' : 'neutral' }).catch(() => {})
  }
  const gather = collectFn ?? (() => collect(orca, adapters, fetch))
  // ponytail: une seule collecte à la fois ; les clics en rafale reçoivent la même promesse
  let inflight: Promise<Brief> | null = null
  // ponytail: un cache d'un ancien format (sans sources, me en chaîne) est ignoré : le panneau repart à vide, sans planter
  orca.panels.handle('brief.get', async () => {
    const b = (await orca.storage.get(KEY)) as Brief | null
    return b && Array.isArray(b.me) && Array.isArray(b.sources) ? b : null
  })
  const refresh = async () => {
    inflight ??= gather().finally(() => { inflight = null })
    const brief = await inflight
    await orca.storage.set(KEY, brief)
    orca.panels.post('brief.updated', brief)
    void badge(brief)
    return brief
  }
  orca.panels.handle('brief.refresh', refresh)
  // compteur tenu à jour panneau fermé : même intervalle que le panneau (réglage refresh.minutes)
  let timer: ReturnType<typeof setInterval> | undefined
  const tick = () => { void refresh().catch(() => {}) }
  const schedule = async () => {
    const m = Number((await orca.settings.get('refresh.minutes')) ?? 5)
    clearInterval(timer)
    timer = setInterval(tick, m * 60_000)
    timer.unref()
  }
  orca.settings.onDidChange(() => { void schedule() })
  void schedule()
  setTimeout(tick, 5_000).unref()
  orca.panels.handle('claude.open', (input) => openClaude(orca, input, launch))
}
