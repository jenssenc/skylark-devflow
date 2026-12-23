import type { PoolConfig } from 'pg'
export function dbConfig():PoolConfig
export function teamDatabase():PoolConfig
export function localDatabase(mode?:'start'|'stop'):void
