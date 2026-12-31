import { appUrl } from '../basePath'

export interface RequirementExportParams {
  source: 'board' | 'pool'
  ids?: string[]
  scopeLabel?: string
  filterSummary?: string
  testFrom?: string
  testTo?: string
  version?: string
  allVersions?: boolean
}

export async function downloadRequirementsExcel(projectId: string, params: RequirementExportParams): Promise<string> {
  const res = await fetch(appUrl(`/api/projects/${encodeURIComponent(projectId)}/requirements/export`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(params),
  })
  if (!res.ok) {
    const data = await res.json().catch(() => null)
    throw new Error(data?.error || '导出 Excel 失败，请稍后重试')
  }
  const blob = await res.blob()
  const disposition = res.headers.get('content-disposition') || ''
  const match = disposition.match(/filename\*=UTF-8''([^;]+)/i)
  const fallback = params.source === 'board' ? '需求看板.xlsx' : '需求池.xlsx'
  const filename = match ? decodeURIComponent(match[1]) : fallback
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1500)
  return filename
}
