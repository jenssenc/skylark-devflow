// Shared by the browser, project permissions and the automation queue. The
// caller still checks scheduling, ownership, active leases and authorizations.
export function singleScope(ends: readonly string[] = [], tasks: readonly unknown[] = []) {
  return tasks.length === 0 && ends.length <= 1
}
