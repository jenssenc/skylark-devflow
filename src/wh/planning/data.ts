import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useDevflow } from '../../client'
import { rememberReceipt } from '../../pendingReceipts'
import { qs, rawJson, WhError, whGetOperation, whMutate } from '../api'
import type { PlanData, PlanFields, PlanResult, PlanRow, PlanSettings } from '../plan'

const key = (userId: string, projectId: string) => ['wh', 'plan', userId, projectId]
export function usePlan() {
  const { project, user } = useDevflow()
  const [userId, projectId] = [user!.id, project!.id]
  const client = useQueryClient()
  const query = useQuery({
    queryKey: key(userId, projectId), staleTime: 0, gcTime: 0, networkMode: 'always',
    queryFn: ({ signal }) => rawJson<PlanData>('/wh/plan' + qs({ projectId }), undefined, signal),
  })
  // The project stream is shared by the workspace. A changed project revision also invalidates this table.
  const revision = client.getQueryData<{ revision: number }>(['project', userId, projectId])?.revision
  useEffect(() => {
    const current = client.getQueryData<PlanData>(key(userId, projectId))
    if (current && revision && current.revision < revision) void query.refetch()
  }, [client, userId, projectId, revision, query.refetch])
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

// Keep one operation number per edit through network recovery. A second edit can be typed
// immediately, while its precondition refers to the first edit in the queue.
export function usePlanWrites() {
  const { project, user } = useDevflow()
  const client = useQueryClient()
  const [userId, projectId] = [user!.id, project!.id]
  const [pending, setPending] = useState<Pending[]>([])
  const [failure, setFailure] = useState<Failure>()
  const [saved, setSaved] = useState<Command>()
  const current = pending[0]
  const sending = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    if (!current || sending.current || failure) return
    const { command, operationId, lookup } = current
    const queryKey = key(userId, projectId)
    const reload = () => client.invalidateQueries({ queryKey })
    const refreshWorkspace = () => client.invalidateQueries({ queryKey: ['project', userId, projectId] })
    async function save() {
      sending.current = true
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
        if (!mounted.current) return
        setSaved(command)
        setPending(list => list.slice(1))
        current.done?.(result)
      } catch (err) {
        const status = err instanceof WhError ? err.status : 0
        const missing = lookup && status === 404 && err instanceof WhError && err.code === 'NOT_FOUND'
        const unknown = lookup || err instanceof WhError && err.code === 'OUTCOME_UNKNOWN'
        if (!unknown) await reload()
        if (status === 401 || status === 403) await refreshWorkspace()
        if (!mounted.current) return
        setFailure({
          error: missing ? '暂未查到回执，可以按原内容重试。' : err instanceof WhError ? err.message : '未能核对保存结果，请检查连接。',
          recovery: missing ? 'retry' : unknown ? 'lookup' : 'resolve', conflict: status === 409,
        })
      } finally { sending.current = false }
    }
    void save()
  }, [current, failure, client, userId, projectId])
  function write(edit: Edit) {
    const operationId = crypto.randomUUID()
    setPending(list => [...list, { ...edit, operationId }])
  }
  function recover() {
    setPending(list => [{ ...list[0], lookup: failure?.recovery !== 'retry' }, ...list.slice(1)])
    setFailure(undefined)
  }
  function resolve(replacement?: Edit) {
    const next = replacement ? [{ ...replacement, operationId: crypto.randomUUID() }] : []
    setPending(list => [...next, ...list.slice(1)])
    setFailure(undefined)
  }
  return { pending, current, failure, write, saved, recover, resolve }
}
export type Writes = ReturnType<typeof usePlanWrites>
