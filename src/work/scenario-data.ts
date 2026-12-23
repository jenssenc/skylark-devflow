import {z} from 'zod'

// The preview bridge accepts explicit labels from the test page. It never
// reads the DOM, form values, key strokes, URL, storage, or network traffic.
const secret=/(?:@|:\/\/|[?&#=]|\b(?:token|password|secret|cookie|authorization|bearer|otp)\b|(?:密码|密钥|验证码)|(?:dfa_|ghp_|sk-))/i
export const scenarioLabel=z.string().trim().min(1).max(120).regex(/^[\p{L}\p{N} _./()·、，。-]+$/u).refine(text=>!secret.test(text),'场景只接受控件和步骤标签，请移除参数或凭据')
const id=z.string().trim().min(1).max(128)
export const step=z.strictObject({action:z.enum(['打开','点击','选择','切换','检查']),label:scenarioLabel})
export const trace=z.strictObject({type:z.literal('devflow.scenario.step'),step})
export const capture=z.strictObject({id,revision:z.int().positive(),scopeRevision:z.int().positive(),round:z.int().positive(),
  build:z.string().trim().min(1).max(256),code:z.string().trim().min(1).max(256),criterion:z.string().trim().min(1).max(4000),
  steps:z.array(step).max(20),path:scenarioLabel.optional(),device:z.string().regex(/^\d{2,5} × \d{2,5} px$/).optional()})
export type Step=z.infer<typeof step>
export type Scenario={id:string,req:string,task:string,round:number,scopeRevision:number,build:string,code:string,
  criterion:string,steps:Step[],path?:string,device?:string,by:string,time:string}
export const stepText=(s:Step)=>s.action+' '+s.label
export const scenarioText=(s:Scenario)=>[s.path,s.device,...s.steps.map(stepText)].filter(Boolean).join('\n')
