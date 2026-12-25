import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import send from '@fastify/send'
import {directory,administer} from './admin.ts'
import {accountAppearance,saveAccountAppearance} from './appearance.ts'
import Fastify, {type FastifyReply,type FastifyRequest} from 'fastify'
import {z} from 'zod'
import {transaction,type Database} from './db.ts'
import {fail} from './core.ts'
import {digest,session,secret,username,password,createProject,projectBody,projectList,matches,hashPassword,sessionDigest} from './identity.ts'
import {execute,operationResult,snapshot,scope,membership,accessChange} from './projects.ts'
import {uploadMedia,readMedia,deleteMedia,MAX_VIDEO_BYTES} from './media.ts'
import {uploadAttachment,readAttachment,deleteAttachment,MAX_ATTACHMENT_BYTES} from './attachments.ts'
import {getWhWeek,getWhEntries,getWhOperation,mutateWhEntry,getWhReport,getWhSettings,saveWhRule,mutateWhMonth,saveWhEstimate,exportWhExcel} from './wh/index.ts'

export function createApi(db:Database,{localDemo=false,secure=false,allowedOrigins=[],client,team=false,basePath=''}:{localDemo?:boolean;secure?:boolean;allowedOrigins?:string[];client?:string;team?:boolean;basePath?:string}={}){
  const prefix=basePath.trim().replace(/\/+$/,'')
  if(prefix&&!/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(prefix))throw Error('basePath 必须是以 / 开头的合法路径前缀')
  const api=Fastify({
    bodyLimit:2*1024*1024,logger:false,forceCloseConnections:true,
    // Support both prefix-stripped proxies (Nginx `proxy_pass http://host:port/;`) and direct prefixed paths.
    rewriteUrl:prefix?(req=>{
      const raw=req.url||'/'
      if(raw===prefix)return '/'
      if(raw.startsWith(prefix+'/'))return raw.slice(prefix.length)
      if(raw.startsWith(prefix+'?'))return '/'+raw.slice(prefix.length)
      return raw
    }):undefined,
  })
  const dummy=hashPassword(secret())
  const attempts=new Map<string,{reset:number;count:number}>()
  const cookieName=team?'df_team_session':'df_session'
  api.decorate('devflowCookie',cookieName)
  const cookie=(token:string,seconds:number)=>cookieName+'='+token+`; HttpOnly; SameSite=Strict; Path=${prefix}/api; Max-Age=`+seconds+(secure?'; Secure':'')
  const timers=new Set<ReturnType<typeof setInterval>>()
  api.addHook('onClose',async()=>{for(const timer of timers)clearInterval(timer);timers.clear()})
  api.addHook('onRequest',async (req,reply)=>{
    reply.header('cache-control','private, no-store').header('X-Content-Type-Options','nosniff')
    if(!['127.0.0.1','localhost','[::1]'].includes(req.hostname) && !allowedOrigins.some(s=>new URL(s).host===req.host))fail(403,'请求来源不受信任','ORIGIN')
    const origin=req.headers.origin
    if(origin&&!allowedOrigins.includes(origin)&&origin!==req.protocol+'://'+req.host)fail(403,'请求来源不受信任','ORIGIN')
    const isBinaryUpload=req.method==='POST'&&(req.routeOptions.url==='/api/projects/:id/media'||req.routeOptions.url==='/api/projects/:id/attachments')
    if(req.method==='POST'&&!isBinaryUpload&&!req.headers['content-type']?.startsWith('application/json'))fail(415,'需要 JSON 数据','CONTENT_TYPE')
  })
  for(const contentType of ['application/octet-stream',/^image\//,/^video\//] as const){
    api.addContentTypeParser(contentType,{parseAs:'buffer'},(_req,body,done)=>{done(null,body)})
  }
  api.setErrorHandler((e:any,req,reply)=>{
    if(e instanceof z.ZodError)return reply.code(400).send({code:'INVALID_INPUT',error:'请检查输入内容和格式 '+e.issues[0].path.join('.')})
    if(e.code==='23505')return reply.code(409).send({code:'DUPLICATE',error:'用户名或项目记录已存在'})
    if(e.code==='22P05'||e.code==='22021'||e.code==='22P02')return reply.code(400).send({code:'INVALID_INPUT',error:'输入格式不正确'})
    const status=e.statusCode??e.status
    if(status>=400&&status<500){
      const msg=e.code==='FST_ERR_CTP_BODY_TOO_LARGE'?'上传文件超过大小上限'
        :e.code==='FST_ERR_CTP_INVALID_MEDIA_TYPE'?'仅支持常见图片或视频文件'
        :e.code?.startsWith('FST_')?'请求数据不符合要求':e.message
      return reply.code(status).send({code:e.code??'INVALID_REQUEST',error:msg})
    }
    console.error('DevFlow request error',req.id,req.routeOptions?.url,e.code??e.name,e.stack?.split('\n').slice(1,3))
    return reply.code(500).send({code:'INTERNAL',error:'服务暂时不可用，请稍后再试',requestId:req.id})
  })
  if(client){
    // Only product assets are served by this process. The isolated design
    // gallery remains available in development and in the Sites build.
    const productFile=async(req:FastifyRequest,reply:FastifyReply,path:string)=>{
      const file=await send(req.raw,path,{root:client,cacheControl:false})
      if(file.type==='directory')return reply.callNotFound()
      return reply.code(file.statusCode).headers(file.headers).send(file.stream)
    }
    for(const path of ['/','/index.html'])api.get(path,async(req,reply)=>{
      reply.header('Referrer-Policy','no-referrer').header('X-Frame-Options','DENY')
      if(prefix){
        let html=await readFile(join(client,'index.html'),'utf8')
        const meta=`<meta name="df-base" content="${prefix}"/>`
        if(!html.includes('name="df-base"'))html=html.replace('</head>',`  ${meta}\n</head>`)
        html=html.replace(/(href|src)="\/(assets|brand)\//g,`$1="${prefix}/$2/`)
        return reply.type('text/html; charset=utf-8').send(html)
      }
      return productFile(req,reply,'index.html')
    })
    for(const folder of ['assets','brand'])api.get('/'+folder+'/:file',async(req,reply)=>{
      const {file}=z.object({file:z.string().regex(/^[a-zA-Z0-9_-]+[.](?:js|css|svg|woff2?)$/)}).parse(req.params)
      return productFile(req,reply,folder+'/'+file)
    })
  }
  api.get('/api/health',async()=>{await db.query('SELECT 1');return {ok:true}})
  api.get('/api/admin',req=>directory(db,req))
  api.post('/api/admin',req=>administer(db,req))
  api.get('/api/bootstrap',async()=>({localDemo:localDemo&&!!(await db.query('SELECT 1 FROM df_principal WHERE local_demo')).rowCount}))
  api.post('/api/login',async(req,reply)=>{
    const p=z.strictObject({username,password:z.string().max(128)}).parse(req.body)
    const key=req.ip+'/'+p.username
    if(attempts.size>5000)for(const [id,item] of attempts)if(item.reset<Date.now())attempts.delete(id)
    const a=attempts.get(key)
    const rate=a&&a.reset>Date.now()?a:{reset:Date.now()+60000,count:0}
    attempts.set(key,rate)
    if(++rate.count>12)fail(429,'尝试过于频繁，请稍后再试','RATE_LIMIT')
    const {rows:[user]}=await db.query('SELECT id,name,kind,password_hash,local_demo,account_revision FROM df_principal WHERE username=$1 AND disabled_at IS NULL',[p.username])
    const demo=localDemo && user?.local_demo && p.username==='demo' && !p.password
    const valid=demo||await matches(p.password,user?.password_hash??await dummy)
    if(!valid||!user)fail(401,'用户名或密码不正确','BAD_LOGIN')
    attempts.delete(key)
    const token=secret()
    await transaction(db,async conn=>{
      const current=await conn.query('SELECT 1 FROM df_principal WHERE id=$1 AND disabled_at IS NULL AND password_hash=$2 AND account_revision=$3 FOR SHARE',[user.id,user.password_hash,user.account_revision])
      if(!current.rowCount)fail(401,'登录信息已更新，请重试','BAD_LOGIN')
      await conn.query("INSERT INTO df_session (digest,principal_id,expires_at) VALUES($1,$2,now()+interval '12 hours')",[digest(token),user.id])
    })
    reply.header('set-cookie',cookie(token,43200))
    return {id:user.id,name:user.name,kind:user.kind}
  })
  api.post('/api/password',async req=>{
    const {current,replacement}=z.strictObject({current:z.string().max(128),replacement:password}).parse(req.body)
    const a=await session(db,req)
    if(a.kind!=='human')fail(403,'仅限成员修改密码','FORBIDDEN')
    if(current===replacement)fail(400,'新密码需与当前密码不同','INVALID_INPUT')
    const {rows:[owner]}=await db.query('SELECT password_hash,local_demo FROM df_principal WHERE id=$1',[a.id])
    if(!(localDemo&&owner.local_demo&&!current)&&!await matches(current,owner.password_hash))fail(403,'当前密码不正确','FORBIDDEN')
    const value=await hashPassword(replacement)
    return transaction(db,async conn=>{
      await conn.query('SELECT id FROM df_principal WHERE id=$1 FOR UPDATE',[a.id])
      await session(conn,req)
      const result=await conn.query('UPDATE df_principal SET password_hash=$1,local_demo=false WHERE id=$2 AND password_hash=$3',[value,a.id,owner.password_hash])
      if(!result.rowCount)fail(409,'密码已更改，请重新登录','CHANGED')
      await conn.query('DELETE FROM df_session WHERE principal_id=$1 AND digest<>$2',[a.id,a.digest])
      return {ok:true}
    })
  })
  api.post('/api/logout',async(req,reply)=>{
    await db.query('DELETE FROM df_session WHERE digest=$1 AND project_id IS NULL',[sessionDigest(req)])
    reply.header('set-cookie',cookie('',0));return {ok:true}
  })
  api.get('/api/session',async req=>{
    const a=await session(db,req),projects=await projectList(db,a)
    const appearance=a.kind==='human'?await accountAppearance(db,a.id):undefined
    return {user:{id:a.id,name:a.name,kind:a.kind,platformAdmin:a.platform_admin,role:projects[0]?.role??'member',localDemo:localDemo&&!!(await db.query('SELECT 1 FROM df_principal WHERE id=$1 AND local_demo',[a.id])).rowCount},projects,appearance}
  })
  api.post('/api/appearance',req=>saveAccountAppearance(db,req))
  api.post('/api/projects',async req=>{
    const a=await session(db,req)
    if(a.kind!=='human')fail(403,'仅限成员创建项目','FORBIDDEN')
    const {name,prefix}=projectBody.parse(req.body)
    return transaction(db,async conn=>{
      await conn.query('SELECT id FROM df_principal WHERE id=$1 FOR SHARE',[a.id])
      await session(conn,req)
      return createProject(conn,{id:a.id,name:a.name,kind:'human',role:'admin'},name,prefix)
    })
  })
  api.get('/api/projects/:id',req=>snapshot(db,req))
  api.post('/api/projects/:id/commands',req=>execute(db,req))
  api.get('/api/projects/:id/operations/:operationId',req=>operationResult(db,req))
  api.post('/api/projects/:id/media',{bodyLimit:MAX_VIDEO_BYTES+1024},req=>uploadMedia(db,req))
  api.get('/api/projects/:id/media/:mediaId',(req,reply)=>readMedia(db,req,reply))
  api.delete('/api/projects/:id/media/:mediaId',req=>deleteMedia(db,req))
  api.post('/api/projects/:id/attachments',{bodyLimit:MAX_ATTACHMENT_BYTES+1024},req=>uploadAttachment(db,req))
  api.get('/api/projects/:id/attachments/:attachmentId',(req,reply)=>readAttachment(db,req,reply))
  api.delete('/api/projects/:id/attachments/:attachmentId',req=>deleteAttachment(db,req))
  api.post('/api/projects/:id/members',req=>membership(db,req,'member'))
  api.post('/api/projects/:id/access',req=>accessChange(db,req))
  api.post('/api/projects/:id/agents',req=>membership(db,req,'grant'))
  api.post('/api/projects/:id/agents/:agentId/rotate',req=>membership(db,req,'rotate'))
  api.delete('/api/projects/:id/agents/:agentId',req=>membership(db,req,'revoke'))
  api.get('/api/wh/week',req=>getWhWeek(db,req))
  api.get('/api/wh/entries',req=>getWhEntries(db,req))
  api.get('/api/wh/operations/:projectId/:operationId',req=>getWhOperation(db,req))
  api.post('/api/wh/entries',req=>mutateWhEntry(db,req))
  api.get('/api/wh/report',req=>getWhReport(db,req))
  api.get('/api/wh/settings',req=>getWhSettings(db,req))
  api.post('/api/wh/rules',req=>saveWhRule(db,req))
  api.post('/api/wh/months',req=>mutateWhMonth(db,req))
  api.post('/api/wh/estimates',req=>saveWhEstimate(db,req))
  api.post('/api/wh/export',(req,reply)=>exportWhExcel(db,req,reply))
  api.get('/api/projects/:id/events',async(req,reply)=>{
    const {revision,project,user}=await transaction(db,conn=>scope(conn,req))
    const send=(n:number,catalogRevision?:number)=>reply.raw.write('data: '+JSON.stringify({revision:n,catalogRevision})+'\n\n')
    reply.hijack()
    reply.raw.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-store','X-Accel-Buffering':'no'})
    send(revision)
    let last=revision,catalog:number|undefined,checking=false,ticks=0
    const timer=setInterval(async()=>{
      if(checking)return
      checking=true
      try{
        const {rows:[row]}=await db.query('SELECT p.revision, (SELECT revision FROM df_skill_registry) AS catalog FROM df_session s JOIN df_principal pr ON pr.id=s.principal_id JOIN df_member m ON m.principal_id=s.principal_id AND m.active JOIN df_project p ON m.project_id=p.id WHERE s.digest=$1 AND m.project_id=$2 AND s.principal_id=$3 AND pr.disabled_at IS NULL AND s.revoked_at IS NULL AND s.expires_at>now()',[sessionDigest(req),project.id,user.id])
        if(!row){reply.raw.end();return}
        const n=Number(row.revision)
        const next=user.kind==='human'?Number(row.catalog):undefined
        if(n!==last||next!==catalog){send(n,next);last=n;catalog=next}
        else if(++ticks%12===0)reply.raw.write(': heartbeat\n\n')
      }catch{reply.raw.end()}finally{checking=false}
    },1250)
    timers.add(timer)
    reply.raw.on('close',()=>{timers.delete(timer);clearInterval(timer)})
  })
  return api
}
