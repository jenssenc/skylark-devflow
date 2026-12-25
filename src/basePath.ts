// Normalize an optional mount prefix (e.g. '/skylark') for subpath reverse-proxy deployments.
// Empty string means root mount ('/'). Stored DB attachment URLs always stay canonical '/api/...'.
function normalizeBasePath(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '')
  if (!trimmed || trimmed === '/' || trimmed === '.') return ''
  return trimmed.startsWith('/') ? trimmed : '/' + trimmed
}

const metaBase = typeof document !== 'undefined'
  ? document.querySelector('meta[name="df-base"]')?.getAttribute('content')
  : ''

const envBase = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL

export const BASE_PATH = normalizeBasePath(metaBase || envBase)

export function appUrl(path: string): string {
  if (!path.startsWith('/')) return path
  if (!BASE_PATH) return path
  if (path === BASE_PATH || path.startsWith(BASE_PATH + '/')) return path
  return BASE_PATH + path
}
