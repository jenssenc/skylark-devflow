import {readFile,stat} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import send from '@fastify/send'
import compress from '@fastify/compress'
import {constants} from 'node:zlib'
import {unchanged} from './conditional.ts'
import {directory,administer} from './admin.ts'
import {accountAppearance,saveAccountAppearance} from './appearance.ts'
import Fastify, {type FastifyReply,type FastifyRequest} from 'fastify'
import {z} from 'zod'
import {transaction,type Database} from './db.ts'
import {fail} from './core.ts'
import {digest,session,secret,username,password,createProject,projectBody,projectList,matches,hashPassword,sessionDigest} from './identity.ts'
import {execute,operationResult,snapshot,membership,accessChange} from './projects.ts'
import {registerEvents} from './events.ts'
import {registerRetention} from './retention.ts'
import {WORKFLOW_PROTOCOL} from './automation/contract.ts'
import {registerRunners} from './automation/runners.ts'
import {registerDelivery} from './automation/delivery.ts'
import {registerSources} from './automation/sources.ts'
import {registerWatch} from './automation/watch.ts'
import {registerInsights} from './automation/insights.ts'
import {uploadMedia,readMedia,deleteMedia,MAX_VIDEO_BYTES} from './media.ts'
import {uploadAttachment,readAttachment,deleteAttachment,MAX_ATTACHMENT_BYTES} from './attachments.ts'
import {exportRequirementsExcel} from './requirement-export.ts'
import {installHours} from './optional-hours.ts'

export function createApi(db:Database,{localDemo=false,secure=false,allowedOrigins=[],client,team=false,basePath='',deliveryFile,sourceFile}:{localDemo?:boolean;secure?:boolean;allowedOrigins?:string[];client?:string;team?:boolean;basePath?:string;deliveryFile?:string;sourceFile?:string}={}){
  const prefix=basePath.trim().replace(/\/+$/,'')
  if(prefix&&!/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(prefix))throw Error('basePath 必须是以 / 开头的合法路径前缀')
  const server=Fastify({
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
  // Compress only read responses. Keep SSE, attachments, command receipts
  // and authentication responses outside the compressor.
  server.addHook('onRoute',route=>{
    if(route.method!=='GET'||!(/^\/(?:index\.html|assets\/[^/]+|brand\/[^/]+)?$/.test(route.url)||
      route.url==='/api/projects/:id'||route.url.startsWith('/api/wh/')))route.compress=false
  })
  server.register(compress,{globalDecompression:false,encodings:['br','gzip','identity'],
    threshold:1024,brotliOptions:{params:{[constants.BROTLI_PARAM_QUALITY]:4}},zlibOptions:{level:4}})
  server.register(async api=>{
  const dummy=hashPassword(secret())
  const attempts=new Map<string,{reset:number;count:number}>()
  const cookieName=team?'df_team_session':'df_session'
  api.decorate('devflowCookie',cookieName)
  const cookie=(token:string,seconds:number)=>cookieName+'='+token+`; HttpOnly; SameSite=Strict; Path=${prefix}/api; Max-Age=`+seconds+(secure?'; Secure':'')
  api.addHook('onRequest',async (req,reply)=>{
    reply.header('cache-control','private, no-store').header('X-Content-Type-Options','nosniff')
    if(!['127.0.0.1','localhost','[::1]'].includes(req.hostname) && !allowedOrigins.some(s=>new URL(s).host===req.host))fail(403,'请求来源不受信任','ORIGIN')
    const protocol=req.headers['x-devflow-protocol']
    if(req.routeOptions.url?.includes('/automation/')){
      reply.header('X-DevFlow-Protocol',WORKFLOW_PROTOCOL)
      if(req.method==='POST'&&protocol!==undefined&&protocol!==WORKFLOW_PROTOCOL)
        fail(409,'不支持该写入协议，请重新读取接入契约','WORKFLOW_PROTOCOL')
    }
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
      reply.header('Vary','accept-encoding')
      if(file.statusCode!==200)req.headers['x-no-compression']='1'
      if(file.statusCode===200&&/^assets\/[\w-]+-[\w-]{8}\.(?:js|css|woff2?)$/.test(path)){
        reply.header('Cache-Control','public, max-age=31536000, immutable')
      }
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
  // Only a local human in the demo can copy same-machine entry points.
  // Never advertise the server's filesystem to a team, proxy or Agent.
  api.get('/api/local-connector',async req=>{
    const actor=await session(db,req)
    if(!localDemo||team||secure||actor.kind!=='human'||actor.project_id||
      !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.ip)||!['127.0.0.1','localhost','[::1]'].includes(req.hostname)||
      ['forwarded','x-forwarded-for','x-forwarded-host','x-real-ip'].some(h=>req.headers[h]))return {}
    const directory=fileURLToPath(new URL('../connector',import.meta.url))
    for(const file of ['mcp.ts','cli.ts','wake.ts'])if(!await stat(join(directory,file)).then(s=>s.isFile(),()=>false))return {}
    return {directory,node:process.execPath}
  })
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
  api.get('/api/projects/:id',async(req,reply)=>{
    const result=await snapshot(db,req,sourceFile)
    if(result.user.kind==='human')result.user.workHours=await workHours(result.project.id)
    if(result.view!=='watch'&&result.user.kind!=='human')return result
    // Heartbeats, effective roles, lease expiry and project settings can
    // change independently of the project and catalog revision counters.
    const body=JSON.stringify(result)
    const tag='W/"'+digest(body)+'"'
    reply.header('Vary','Cookie, Authorization, X-DevFlow-View, accept-encoding')
    if(unchanged(req,reply,tag))return reply.code(304).send()
    return reply.type('application/json; charset=utf-8').send(body)
  })
  api.post('/api/projects/:id/commands',req=>execute(db,req,sourceFile))
  api.post('/api/projects/:id/requirements/export',(req,reply)=>exportRequirementsExcel(db,req,reply))
  api.get('/api/projects/:id/operations/:operationId',req=>operationResult(db,req,sourceFile))
  api.post('/api/projects/:id/media',{bodyLimit:MAX_VIDEO_BYTES+1024},req=>uploadMedia(db,req))
  // Fastify's generated HEAD handler replaces the explicit file length with
  // zero when the metadata-only query deliberately returns no body.
  api.route({method:['GET','HEAD'],url:'/api/projects/:id/media/:mediaId',exposeHeadRoute:false,handler:(req,reply)=>readMedia(db,req,reply)})
  api.delete('/api/projects/:id/media/:mediaId',req=>deleteMedia(db,req))
  api.post('/api/projects/:id/attachments',{bodyLimit:MAX_ATTACHMENT_BYTES+1024},req=>uploadAttachment(db,req))
  api.route({method:['GET','HEAD'],url:'/api/projects/:id/attachments/:attachmentId',exposeHeadRoute:false,handler:(req,reply)=>readAttachment(db,req,reply)})
  api.delete('/api/projects/:id/attachments/:attachmentId',req=>deleteAttachment(db,req))
  api.post('/api/projects/:id/members',req=>membership(db,req,'member'))
  api.post('/api/projects/:id/access',req=>accessChange(db,req))
  api.post('/api/projects/:id/agents',req=>membership(db,req,'grant'))
  api.post('/api/projects/:id/agents/:agentId/rotate',req=>membership(db,req,'rotate'))
  api.delete('/api/projects/:id/agents/:agentId',req=>membership(db,req,'revoke'))
  const workHours=installHours(api,db)
  registerEvents(api,db,sourceFile)
  registerRetention(api,db)
  registerRunners(api,db,sourceFile)
  registerInsights(api,db,sourceFile)
  registerWatch(api,db,sourceFile)
  registerDelivery(api,db,deliveryFile,sourceFile)
  registerSources(api,db,sourceFile)
  })
  return server
}
