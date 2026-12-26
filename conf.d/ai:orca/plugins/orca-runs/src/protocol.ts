// Contrat frames (inbox, tasks, page) <-> worker. Forme calquée sur la maquette (DATA).
export type Run = { id: string; objective: string; special?: 'unbound' | 'legacy'; legacy?: boolean; archived?: boolean }
export type Worker = {
  dispatchId: string; taskId: string; state: string; liveness: string; terminalState: string
  terminal: string | null; worktreeId: string | null; workspace: string; host: string; attention: string[]
  dispatchedAt: string | null; completedAt: string | null; lastHeartbeatAt: string | null
  failureCount: number; lastFailure: string | null; retryOfDispatchId: string | null; model: string | null
  agent?: string | null; effort?: string | null; launchedFrom?: string | null; creatorDispatchId?: string | null
  followUpOf?: string | null; path?: string | null; terminationReason?: string | null; mode?: string | null
  tokens?: { model: string; input: number; cacheWrite: number; cacheRead: number; output: number } | null
}
export type Task = {
  id: string; run_id: string; parent_id: string | null; deps: string[]; task_title: string; spec: string
  status: 'pending' | 'ready' | 'dispatched' | 'completed' | 'failed' | 'blocked'
  created_at: string | null; completed_at: string | null
  result: { outcome: string; subject: string; body: string } | null; workers: Worker[]
  lite?: boolean  // allégé pour le storage/les panneaux : spec et result.body se chargent via task.detail
}
export type Message = {
  id: string; run_id: string; type: string; subject: string; body: string; created_at: string
  thread_id: string; read: 0 | 1; sequence: number; from_handle: string | null; to_handle: string | null
  payload: Record<string, any>; closed: boolean; deleted: boolean; snoozeUntil: number
}
export type Data = { runs: Run[]; tasks: Task[]; messages: Message[]; updatedAt: number }
/** État propre au plugin (traité, reporté, supprimé) : la CLI n'a pas d'équivalent. */
export type Local = { closed: Record<string, true>; snooze: Record<string, number>; deleted: Record<string, true>; archive: Record<string, boolean> }
export type Focus = { runId?: string; taskId?: string; tab?: string } | null
export type Action =
  | { kind: 'reply'; id: string; text: string }
  | { kind: 'close' | 'reopen' | 'snooze' | 'delete'; id: string }
  | { kind: 'stop' | 'retry'; id: string }
  | { kind: 'output'; id: string }
  | { kind: 'archive'; id: string; value: boolean }
  | { kind: 'page'; focus?: Focus }
  | { kind: 'panel'; panel: 'inbox' | 'tasks'; item?: string; task?: string; reply?: boolean; detail?: boolean; tab?: string }

declare module 'orca' {
  interface PluginRequests {
    'data.get': { output: Data | null }
    'data.refresh': { output: Data }
    'focus.get': { output: Focus }
    'task.detail': { input: { id: string }; output: { spec: string; result: Task['result'] } | null }
    action: { input: Action; output: { message: string; output?: { role: string; text: string; ts?: number }[] } }
  }
  interface PluginPanelEvents {
    'data.updated': null
    focus: Focus
    'panel.focus': { panel: 'inbox' | 'tasks'; item?: string; task?: string; reply?: boolean; detail?: boolean; tab?: string }
  }
}
