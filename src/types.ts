export type Role = 'admin' | 'pm' | 'dev' | 'qa' | 'release' | 'member' | 'agent'
export interface Actor {
  id: string
  name: string
  role: Role
  kind: 'human' | 'agent'
  capabilities?: string[]
  expiresAt?: string
  [key: string]: any
}
export type User = Actor
export type Member = Actor
export interface Project {id:string; name:string; prefix:string; role:Role}
export interface AccountAppearance {themeColor:string|null; revision:number}
export interface ProjectRadii {container:number; button:number; input:number; revision:number}
export interface Entity {id:string; revision:number; [key:string]:any}
export interface ProjectData {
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
