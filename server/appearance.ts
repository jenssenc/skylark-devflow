import type { FastifyRequest } from 'fastify'
import { z } from 'zod'
import { fail, type Context } from './core.ts'
import { transaction, type Database } from './db.ts'
import { session } from './identity.ts'
import type { AccountAppearance } from '../src/types.ts'

const revision=z.int().nonnegative()
const color=z.strictObject({
  accountId:z.uuid(),expectedRevision:revision,
  themeColor:z.string().trim().regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i).nullable(),
})
const radius=z.int().min(4).max(20)
const groups=z.strictObject({container:radius,button:radius,input:radius,expectedRevision:revision})

export async function accountAppearance(db:Database,id:string):Promise<AccountAppearance>{
  const {rows:[profile]}=await db.query('SELECT theme_color AS "themeColor",theme_revision AS revision FROM df_principal WHERE id=$1',[id])
  return profile
}

export function saveAccountAppearance(db:Database,req:FastifyRequest):Promise<AccountAppearance>{
  return transaction(db,async conn=>{
    const actor=await session(conn,req)
    if(actor.kind!=='human')fail(403,'仅真人账号可以设置主题色','FORBIDDEN')
    const {accountId,expectedRevision,themeColor}=color.parse(req.body)
    // Another tab can replace the session cookie while this page has a draft.
    if(accountId!==actor.id)fail(403,'登录账号已变更，请刷新后再设置','ACCOUNT_CHANGED')
    await conn.query('SELECT id FROM df_principal WHERE id=$1 FOR UPDATE',[actor.id])
    await session(conn,req)
    const hex=themeColor?.length===4?'#'+[...themeColor.slice(1)].map(c=>c+c).join(''):themeColor
    const {rows:[profile]}=await conn.query(
      'UPDATE df_principal SET theme_color=$1,theme_revision=theme_revision+1 WHERE id=$2 AND theme_revision=$3 RETURNING theme_color AS "themeColor",theme_revision AS revision',
      [hex?.toUpperCase()??null,actor.id,expectedRevision])
    return profile??fail(409,'主题色已在其他页面更新，请重新读取后再保存','REVISION_CONFLICT')
  })
}

// Use the project transaction for receipt replay, event logging and SSE.
export function saveProjectRadii(ctx:Context,payload:unknown){
  if(ctx.actor.kind!=='human'||ctx.actor.role!=='admin')fail(403,'仅项目管理员可修改组件圆角','FORBIDDEN')
  const {expectedRevision,...values}=groups.parse(payload)
  if(expectedRevision!==(ctx.data.radii?.revision??0))fail(409,'圆角已在其他页面更新，请重新读取后再保存','REVISION_CONFLICT')
  ctx.data.radii={...values,revision:expectedRevision+1}
  return ctx.data.radii
}
