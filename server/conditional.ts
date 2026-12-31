import type {Connection} from './db.ts'
import type {FastifyReply,FastifyRequest} from 'fastify'

// Only GET/HEAD, after checking live access. All validators here are opaque
// digests. If-None-Match allows weak comparison across content encodings.
export function unchanged(req:FastifyRequest,reply:FastifyReply,tag:string){
  reply.header('ETag',tag)
  const header=req.headers['if-none-match']
  if(!header)return false
  const value=tag.replace(/^W\//,'')
  return header.trim()==='*'||header.split(',').some(entry=>entry.trim().replace(/^W\//,'')===value)
}

function byteRange(header: string, total: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header)
  if (!match) return null
  if (!match[1]) {
    const suffix = Number(match[2])
    return Number.isSafeInteger(suffix) && suffix > 0 ? { start: Math.max(0, total - suffix), end: total - 1 } : null
  }
  const start = Number(match[1])
  const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1
  return Number.isSafeInteger(start) && start < total && end >= start ? { start, end } : null
}

// Uploads are immutable. Revalidations and HEAD only ask PostgreSQL for
// metadata. A conditional miss fetches bytes for the exact digest checked.
export async function fileResponse(conn:Connection,req:FastifyRequest,reply:FastifyReply,
  table:'df_media'|'df_attachment',id:string,project:string){
  let header=table==='df_media'?req.headers.range?.trim():undefined
  const head=req.method==='HEAD'
  const {rows:[row]}=await conn.query(
    `SELECT name,mime,sha256,octet_length(bytes) AS total,CASE WHEN $3 THEN bytes END AS bytes
       FROM ${table} WHERE id=$1 AND project_id=$2`,[id,project,!head&&!header&&!req.headers['if-none-match']])
  if(!row)return null
  const tag='"'+row.sha256+'"'
  reply.header('Cache-Control','private, no-cache').header('Vary','Cookie, Authorization')
  if(unchanged(req,reply,tag))return {...row,status:304}
  if(req.headers['if-range']&&req.headers['if-range']!==tag)header=undefined
  const range=header?byteRange(header,row.total):undefined
  if(header&&!range)return {...row,status:416}
  const length=range?range.end-range.start+1:row.total
  if(!head&&!row.bytes){
    const {rows:[part]}=await conn.query(
      `SELECT substring(bytes FROM $3::int FOR $4::int) AS bytes FROM ${table}
         WHERE id=$1 AND project_id=$2 AND sha256=$5`,[id,project,(range?.start??0)+1,length,row.sha256])
    if(!part)return null
    row.bytes=part.bytes
  }
  return {...row,length,range,status:range?206:200}
}
