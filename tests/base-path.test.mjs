import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { dbConfig, localDatabase } from '../scripts/database.mjs'
import { database, migrate } from '../server/db.ts'
import { initialize } from '../server/seed.ts'
import { createApi } from '../server/api.ts'

test('子路径挂载支持 /skylark 前缀重写、Cookie Path 隔离与 index.html 注入', async t => {
  localDatabase()
  const clientDir = mkdtempSync(join(tmpdir(), 'df-basepath-'))
  writeFileSync(
    join(clientDir, 'index.html'),
    '<!doctype html><html><head><link rel="icon" href="/brand/skylark-favicon.svg"/></head><body><script src="/assets/app.js"></script></body></html>',
  )
  const tenant = 't_' + randomUUID().replaceAll('-', '')
  const admin = database(dbConfig())
  const db = database({ ...dbConfig(), options: '-c search_path=' + tenant })
  const api = createApi(db, {
    localDemo: true,
    secure: true,
    allowedOrigins: ['https://rentaltest.rimo.pro'],
    client: clientDir,
    basePath: '/skylark',
  })
  t.after(async () => {
    await api.close()
    await db.end()
    await admin.query('DROP SCHEMA IF EXISTS ' + tenant + ' CASCADE')
    await admin.end()
    rmSync(clientDir, { recursive: true, force: true })
  })
  await admin.query('CREATE SCHEMA ' + tenant)
  await migrate(db)
  await initialize(db, true)

  const h1 = await api.inject({ method: 'GET', url: '/api/health', headers: { host: 'rentaltest.rimo.pro' } })
  assert.equal(h1.statusCode, 200)
  assert.deepEqual(h1.json(), { ok: true })

  const h2 = await api.inject({ method: 'GET', url: '/skylark/api/health', headers: { host: 'rentaltest.rimo.pro' } })
  assert.equal(h2.statusCode, 200)
  assert.deepEqual(h2.json(), { ok: true })

  const page = await api.inject({ method: 'GET', url: '/skylark/', headers: { host: 'rentaltest.rimo.pro' } })
  assert.equal(page.statusCode, 200)
  assert.match(page.body, /<meta name="df-base" content="\/skylark"\/>/)
  assert.match(page.body, /href="\/skylark\/brand\/skylark-favicon\.svg"/)
  assert.match(page.body, /src="\/skylark\/assets\/app\.js"/)

  const login = await api.inject({
    method: 'POST',
    url: '/skylark/api/login',
    headers: { host: 'rentaltest.rimo.pro', origin: 'https://rentaltest.rimo.pro', 'content-type': 'application/json' },
    payload: { username: 'demo', password: '' },
  })
  assert.equal(login.statusCode, 200)
  const setCookie = String(login.headers['set-cookie'])
  assert.match(setCookie, /Path=\/skylark\/api;/)
  assert.match(setCookie, /Secure/)
})
