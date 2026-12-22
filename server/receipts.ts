import {createCipheriv,createDecipheriv,randomBytes,hkdfSync} from 'node:crypto'
import type {FastifyRequest} from 'fastify'
import {fail} from './core.ts'

// Only the original bearer can recover the lease after a lost response. No
// decryption key is saved alongside the operation or its audit projection.
function receiptKey(req:FastifyRequest,opId:string,salt:Buffer){
  const auth=req.headers.authorization
  if(!auth?.startsWith('Bearer '))fail(403,'原操作需要执行端的独立凭据','FORBIDDEN')
  return Buffer.from(hkdfSync('sha256',auth,salt,'devflow.operation.v1/'+opId,32))
}
export function sealReceipt(req:FastifyRequest,opId:string,result:any){
  if(!result?.lease)return result
  const salt=randomBytes(16)
  const nonce=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',receiptKey(req,opId,salt),nonce)
  const bytes=Buffer.concat([cipher.update(JSON.stringify(result),'utf8'),cipher.final()])
  return {receiptV1:Buffer.concat([salt,nonce,cipher.getAuthTag(),bytes]).toString('base64')}
}
export function openReceipt(req:FastifyRequest,opId:string,saved:any){
  if(!saved?.receiptV1)return saved
  const bytes=Buffer.from(saved.receiptV1,'base64')
  const decipher=createDecipheriv('aes-256-gcm',receiptKey(req,opId,bytes.subarray(0,16)),bytes.subarray(16,28))
  decipher.setAuthTag(bytes.subarray(28,44))
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(44)),decipher.final()]).toString('utf8'))
}
