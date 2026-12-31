export type Role = 'admin' | 'pm' | 'dev' | 'qa' | 'release' | 'member' | 'agent'
export interface Actor {
  id: string
  name: string
  role: Role
  roles?: import('./roles.ts').RoleGrant[]
  kind: 'human' | 'agent'
  platformAdmin?: boolean
  capabilities?: string[]
  workHours?: {installed:boolean;enabled:boolean;planning:boolean;apply:boolean}
  expiresAt?: string
  [key: string]: any
}
export interface DiscussionReference {id:string; start:number; end:number}
export interface BodyMarks {mentions?:DiscussionReference[]; references?:DiscussionReference[]}
// One personal receipt per work description (or appended Bug observation).
// The body stays with its source and is never copied into an alert.
export interface BodyNotice {
  id:string; workId:string; kind:'requirement'|'bug'; observation?:number
  recipientId:string; by:string; byId:string; time:string; readAt?:string
}
export interface DiscussionMention extends DiscussionReference {readAt?:string}
export function mentionOutcome(replied:boolean,readAt:string|undefined,through:number|undefined,position:number){
  return replied?'replied':readAt?'acknowledged':(through??0)>position?'read':'pending'
}
// Separate generated mentions from the first Markdown block, so the heading,
// list, quote or code fence still starts at column zero for every sender.
export const mentionSeparator=(text:string)=>/\n|^(?:[#>+*|~-]|\d+[.)]\s|\x60{3})/.test(text)?'\n\n':' '
export function receivesComment(comment:{by:string; byId?:string; mentions?:DiscussionMention[]},user:Pick<Actor,'id'|'name'>){
  if(comment.byId ? comment.byId===user.id : comment.by===user.name)return false
  return !comment.mentions?.length || comment.mentions.some(target=>target.id===user.id)
}
export type User = Actor
export type Member = Actor
export interface Project {id:string; name:string; prefix:string; role:Role; roles?:import('./roles.ts').RoleGrant[]}
export interface AccountAppearance {themeColor:string|null; revision:number}
export interface ProjectRadii {container:number; button:number; input:number; revision:number}
export interface Entity {id:string; revision:number; [key:string]:any}
export interface AssistanceRecord {
  id:string;by:string;byId:string;time:string;helper:string;recipientId:string;reason:string
  outcome?:'reply'|'decline'|'withdraw';result?:string;resolvedBy?:string;resolvedAt?:string
}
export interface TaskNotice {
  id:string;workId:string;recipientId:string;time:string;by:string;requestId?:string;handoffId?:string
  label:'子任务指派'|'子任务已交回'|'指派已撤回'|'请求协助'|'协助已回复'|'无法协助'|'协助已撤回'|'可体验'
}
export interface ProjectData {
  bodyNotices?:BodyNotice[]
  taskNotices?:TaskNotice[]
  radii?: ProjectRadii
  members: Actor[]
  requirements: any[]
  decisions: any[]
  versions: any[]
  bugs: any[]
  proposals: any[]
  skills: any[]
  skillTypes: string[]
  installs: any[]
  releases: any[]
  files: any[]
  agents: any[]
  runs: any[]
  policies: any[]
  handoffs: any[]
  events: any[]
  maintenance: any[]
  nextNumber: number
  [key:string]: any
}
export function emptyData(): ProjectData {
  return {members:[],requirements:[],decisions:[],versions:[],bugs:[],proposals:[],skills:[],skillTypes:['开发','通用','产品','测试','发布'],installs:[],releases:[],files:[],agents:[],runs:[],policies:[],handoffs:[],events:[],maintenance:[],nextNumber:1}
}
