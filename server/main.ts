import {fileURLToPath} from 'node:url'
import {access} from 'node:fs/promises'
import {database,migrate} from './db.ts'
import {createApi} from './api.ts'
import {initialize} from './seed.ts'
import {initializeLocalTeam} from './team.ts'
import {dbConfig,localDatabase,teamDatabase} from '../scripts/database.mjs'
const production=process.env.NODE_ENV==='production'
const review=process.argv.includes('--review')
const team=process.argv.includes('--team')
if(team&&(review||production||process.env.DEVFLOW_DATABASE_URL))throw Error('本机团队工作区只使用独立本机数据库')
if(review&&(production||process.env.DEVFLOW_DATABASE_URL))throw Error('样例核对仅在本机专用数据库中可用')
const localDemo=!team&&!production&&!process.env.DEVFLOW_DATABASE_URL&&(review||process.env.DEVFLOW_DEMO==='1')
if(production&&!process.env.DEVFLOW_DATABASE_URL)throw Error('正式模式需要独立 DEVFLOW_DATABASE_URL')
const origins=process.env.DEVFLOW_ORIGIN?.split(',').map(s=>new URL(s.trim()).origin)??[]
if(production&&(!origins.length||origins.some(origin=>!origin.startsWith('https://'))))throw Error('正式模式需要 HTTPS 的 DEVFLOW_ORIGIN')
const rawBasePath=(process.env.DEVFLOW_BASE_PATH??'').trim().replace(/\/+$/,'')
const basePath=rawBasePath&&rawBasePath!=='/'?rawBasePath:''
if(basePath&&!/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(basePath))throw Error('DEVFLOW_BASE_PATH 必须是以 / 开头的合法路径前缀')
const host=process.env.DEVFLOW_HOST?.trim()||'127.0.0.1'
const client=process.argv.includes('--web')?fileURLToPath(new URL('../dist/client/',import.meta.url)):undefined
if(client)await access(client+'index.html')
localDatabase()
// Keep the versioned review workspace separate from every existing project.
// No fallback to public if the review schema is not present yet.
const db=database(team?teamDatabase():{...dbConfig(),...(review?{options:'-c search_path=devflow_review_020'}:{})})
db.on('error',err=>console.error('PostgreSQL connection interrupted',err.name))
if(review)await db.query('CREATE SCHEMA IF NOT EXISTS devflow_review_020')
await migrate(db)
const port=Number(team?process.env.DEVFLOW_TEAM_PORT??5200:review?process.env.DEVFLOW_REVIEW_PORT??5198:process.env.DEVFLOW_API_PORT??5197)
if(team)await initializeLocalTeam(db,port)
else await initialize(db,localDemo)
const api=createApi(db,{localDemo,secure:production,allowedOrigins:origins,client,team,basePath,
  deliveryFile:localDemo||review?undefined:process.env.DEVFLOW_DELIVERY_CONFIG,
  sourceFile:localDemo||review?undefined:process.env.DEVFLOW_SOURCE_CONFIG})
const endpoint=await api.listen({host,port})
// Use a different hostname from the dev server so their cookies stay independent.
console.log((client?'DevFlow Web + API ':'DevFlow API ')+(review?endpoint.replace('127.0.0.1','localhost'):endpoint)+(localDemo?' · 本机样例工作区':''))
for(const signal of ['SIGTERM','SIGINT'] as const)process.once(signal,async()=>{await api.close();await db.end()})
