import {fileURLToPath} from 'node:url'
import {access} from 'node:fs/promises'
import {database,migrate} from './db.ts'
import {createApi} from './api.ts'
import {initialize} from './seed.ts'
import {dbConfig,localDatabase} from '../scripts/database.mjs'
const production=process.env.NODE_ENV==='production'
const review=process.argv.includes('--review')
if(review&&(production||process.env.DEVFLOW_DATABASE_URL))throw Error('样例核对仅在本机专用数据库中可用')
const localDemo=!production&&!process.env.DEVFLOW_DATABASE_URL&&(review||process.env.DEVFLOW_DEMO==='1')
if(production&&!process.env.DEVFLOW_DATABASE_URL)throw Error('正式模式需要独立 DEVFLOW_DATABASE_URL')
const origins=process.env.DEVFLOW_ORIGIN?.split(',').map(s=>new URL(s.trim()).origin)??[]
if(production&&(!origins.length||origins.some(origin=>!origin.startsWith('https://'))))throw Error('正式模式需要 HTTPS 的 DEVFLOW_ORIGIN')
const client=process.argv.includes('--web')?fileURLToPath(new URL('../dist/client/',import.meta.url)):undefined
if(client)await access(client+'index.html')
localDatabase()
// Keep the versioned review workspace separate from every existing project.
// No fallback to public if the review schema is not present yet.
const db=database({...dbConfig(),...(review?{options:'-c search_path=devflow_review_020'}:{})})
db.on('error',err=>console.error('PostgreSQL connection interrupted',err.name))
if(review)await db.query('CREATE SCHEMA IF NOT EXISTS devflow_review_020')
await migrate(db)
await initialize(db,localDemo)
const api=createApi(db,{localDemo,secure:production,allowedOrigins:origins,client})
const endpoint=await api.listen({host:'127.0.0.1',port:Number(review?process.env.DEVFLOW_REVIEW_PORT??5198:process.env.DEVFLOW_API_PORT??5197)})
// Use a different hostname from the dev server so their cookies stay independent.
console.log((client?'DevFlow Web + API ':'DevFlow API ')+(review?endpoint.replace('127.0.0.1','localhost'):endpoint)+(localDemo?' · 本机样例工作区':''))
for(const signal of ['SIGTERM','SIGINT'] as const)process.once(signal,async()=>{await api.close();await db.end()})
