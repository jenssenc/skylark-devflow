import { useEffect, useRef, useSyncExternalStore } from 'react'
import { type QueryClient, skipToken, useQuery, useQueryClient } from '@tanstack/react-query'
import { useDevflow } from '../../client'
import { rememberReceipt } from '../../pendingReceipts'
import { qs, rawJson, WhError, whGetOperation, whMutate } from '../api'
import type { PlanData, PlanFields, PlanResult, PlanRow, PlanSettings } from '../plan'

const key = (userId: string, projectId: string) => ['wh', 'plan', userId, projectId]
export function usePlan() {
  const { project, user, projectRevision } = useDevflow()
  const [userId, projectId] = [user!.id, project!.id]
  const client = useQueryClient()
  const query = useQuery({
    queryKey: key(userId, projectId), staleTime: 0, gcTime: 0, networkMode: 'always',
    queryFn: ({ signal }) => rawJson<PlanData>('/wh/plan' + qs({ projectId, expectedActorId: userId }), undefined, signal),
  })
  // The project stream is shared by the workspace. A changed project revision also invalidates this table.
  useEffect(() => {
    const current = client.getQueryData<PlanData>(key(userId, projectId))
    if (current && current.revision < projectRevision) void query.refetch()
  }, [client, userId, projectId, projectRevision, query.refetch, query.data?.revision])
  return query
}

export type Command =
  | ({ action: 'create'; id: string; entries: Array<number | null> } & PlanFields)
  | { action: 'cell'; id: string; axis: number; before: number | null; personDays: number | null }
  | { action: 'patch'; id: string; revision: number; patch: Partial<PlanFields> }
  | { action: 'remove'; id: string; revision: number }
  | { action: 'apply' | 'undo'; id: string; revision: number; reqRevision: number; before: string; after: string }
  | { action: 'settings'; settings: PlanSettings }

type Edit = { command: Command; row?: PlanRow; done?: (result: PlanResult) => void }
type Pending = Edit & { operationId: string; lookup?: boolean }
type Failure = { error: string; recovery: 'lookup' | 'retry' | 'resolve'; conflict: boolean }

type State = { pending: Pending[]; failure?: Failure; saved?: Command }

// The writer belongs to the signed-in project. Leaving the sheet between two
// acknowledgements must not drop later cells, or cause a second sender on return.
function planWriter(client: QueryClient, userId: string, projectId: string, notify: (text:string) => void) {
  let state: State = { pending: [] }
  const listeners = new Set<() => void>()
  let sending = false
  function update(next: State) {
    state = next
    listeners.forEach(listener => listener())
    if (!sending && !state.failure && state.pending.length) void drain()
  }
  async function drain() {
    sending = true
    try {
      while (state.pending.length && !state.failure) await send(state.pending[0])
    } finally { sending = false }
  }
  async function send(current: Pending) {
    const { command, operationId, lookup } = current
    const queryKey = key(userId, projectId)
    const reload = () => client.invalidateQueries({ queryKey })
    const refreshWorkspace = () => client.invalidateQueries({ queryKey: ['project', userId, projectId] })
    try {
      const { result, revision }: { result: PlanResult; revision: number } = lookup
        ? await whGetOperation(projectId, operationId)
        : await whMutate<PlanResult>('/wh/plan', { projectId, operationId, ...command }, userId)
      if (lookup) rememberReceipt(userId, projectId, operationId, false)
      // Never replace a newer snapshot with an old receipt. Only a contiguous row edit can
      // advance the local version without re-reading intervening changes by other members.
      const before = client.getQueryData<PlanData>(queryKey)
      if (before && before.revision + 1 === revision && result.row && ['create', 'patch', 'cell'].includes(command.action)) {
        const row = result.row
        const rows = command.action === 'create' ? [row, ...before.rows] : before.rows.map(r => r.id === row.id ? row : r)
        client.setQueryData(queryKey, { ...before, revision, rows })
      } else if (!before || before.revision < revision) await reload()
      if (command.action === 'apply' || command.action === 'undo' || command.action === 'settings') await refreshWorkspace()
      if (command.action !== 'cell') void client.invalidateQueries({ queryKey: ['wh'], type: 'inactive' })
      update({ saved: command, pending: state.pending.slice(1) })
      current.done?.(result)
    } catch (err) {
      const status = err instanceof WhError ? err.status : 0
      const missing = lookup && status === 404 && err instanceof WhError && err.code === 'NOT_FOUND'
      const unknown = lookup || err instanceof WhError && err.code === 'OUTCOME_UNKNOWN'
      if (!unknown) await reload()
      if (status === 401 || status === 403) await refreshWorkspace()
      update({pending: state.pending, failure: {
        error: missing ? '暂未查到回执，可以按原内容重试。' : err instanceof WhError ? err.message : '未能核对保存结果，请检查连接。',
        recovery: missing ? 'retry' : unknown ? 'lookup' : 'resolve', conflict: status === 409,
      }})
      if (!listeners.size && client.getQueryData(['project', userId, projectId])) notify('排期有修改未保存，请返回工时排期核对。')
    }
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    snapshot: () => state,
    write(edit: Edit) {
      update({ ...state, saved: undefined, pending: [...state.pending, { ...edit, operationId: crypto.randomUUID() }] })
    },
    recover() {
      const [head,...rest]=state.pending
      if (head && state.failure) update({pending:[{...head,lookup:state.failure.recovery!=='retry'},...rest]})
    },
    resolve(replacement?: Edit) {
      const next = replacement ? [{ ...replacement, operationId: crypto.randomUUID() }] : []
      update({ pending: [...next, ...state.pending.slice(1)] })
    },
  }
}

export function usePlanWrites() {
  const { project, user, notify, page, visit } = useDevflow()
  const client = useQueryClient()
  const [userId, projectId] = [user!.id, project!.id]
  // Like other WH data this cache is cleared at logout and on a project switch.
  const writer = useQuery({
    queryKey: ['wh','writer',userId,projectId,page==='wh-plan-settings'?'settings':'rows'],
    queryFn: skipToken, initialData: () => planWriter(client,userId,projectId,notify),
  }).data!
  const state = useSyncExternalStore(writer.subscribe,writer.snapshot)
  // A slow settings response must not navigate away from a different visit.
  const activeVisit = useRef<string | null>(visit.key)
  useEffect(() => {
    activeVisit.current = visit.key
    return () => { activeVisit.current = null }
  }, [visit.key])
  const write = (edit: Edit) => writer.write({ ...edit, done: edit.done ? result => {
    if (activeVisit.current === visit.key) edit.done?.(result)
  } : undefined })
  return {...state,current:state.pending[0],write,recover:writer.recover,resolve:writer.resolve}
}
export type Writes = ReturnType<typeof usePlanWrites>
