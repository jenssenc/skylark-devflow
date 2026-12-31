import type {Scenario} from '../../src/skill-topics.ts'

type Row = Record<string, any>

export function autoAttached(skill:Row) {
  return Boolean(skill.workRole || skill.triggers?.length)
}

// The active action is authoritative even when one agent has several roles.
// Work descriptions and role names never confer a grant or deployment access.
function roleFor(action?:string) {
  switch (action) {
    case 'develop': case 'fix': case 'maintain': return 'dev'
    case 'verify': return 'qa'
    case 'plan': case 'review': case 'accept': return 'pm'
  }
}

export function recentObservations(item:Row):Row[] {
  return item.observations?.slice(-5) ?? []
}

// Pick the current step first. Text can only refine a real action and only
// within that action's allowed topics. No attachment contents or other work.
export function workTopics(kind:string, action:string|undefined, item:Row, parent?:Row, handoff=false, step?:string):Scenario[] {
  if (!roleFor(action)) return []
  const picked:Scenario[]=[]
  const summary=(row?:Row)=>[row?.title,row?.desc,row?.expect,...(row?.criteria??[])]
    .filter(v=>typeof v==='string').join(' ').slice(0,8000)
  const text=(summary(item)+' '+summary(parent)).normalize('NFKC')
  const dev=action==='develop', fix=action==='fix', maintain=action==='maintain', verify=action==='verify'
  if(action==='plan' && step!=='integrate')picked.push('technical-plan')
  if(action==='accept')picked.push('product-acceptance')
  if(fix)picked.push('bug-fix')
  if(maintain)picked.push('maintenance')
  if((fix||maintain) && /线上故障|生产故障|线上事故|生产事故|紧急止损|应急处置|故障响应|\bincident\b/i.test(text))picked.push('incident-response')
  if(handoff || /任务交接|任务接续|工作交接|接手任务|冲突协调|工作范围冲突|合并冲突/.test(text))picked.push('handoff')
  if(maintain && /上线|回退|回滚|版本发布|发布执行|生产发布|\brollback\b/i.test(text))picked.push('release-rollback')
  if((dev||verify) && /代码审查|代码评审|审查代码|\bcode[ -]?review\b/i.test(text))picked.push('code-review')
  if((dev||fix||maintain) && /测试环境部署|部署.{0,12}(?:测试|预览|候选)|测试站点更新|测试发布|\bstaging\b/i.test(text))picked.push('test-deploy')
  if((dev||verify) && kind==='task' && (item.state==='待联调' || item.dependsOn?.length || item.hiddenDependencies ||
    (parent??item).ends?.length>1 || /联调|多端集成|接口对接|组合构建/.test(text)))picked.push('integration')
  if(/数据库|数据迁移|数据变更|表结构|数据回填|\b(?:postgres(?:ql)?|mysql|sql|schema|migration)\b/i.test(text))picked.push('data-change')
  if(/性能|稳定性|慢查询|内存占用|吞吐|压测|耗时|容量测试|\b(?:p95|p99|benchmark)\b/i.test(text))picked.push('performance')
  if(/知识维护|项目知识|经验沉淀|经验复盘|维护知识|改进\s*skill|skill\s*改进/i.test(text))picked.push('knowledge-care')
  const end=item.end || (parent??item).ends?.join(' ') || ''
  if((dev||fix||verify||action==='accept') && (/前端|移动端|小程序|\b(?:ios|android|web)\b/i.test(end) ||
    /界面|页面|交互|用户体验|设计稿|窄屏|深色模式|可访问性|\b(?:ui|ux)\b/i.test(text)))picked.push('ux-review')
  return picked
}

// A short label such as UI may touch Chinese text or a version number, but
// shouldn't match an unrelated English word like build. Terms stay literal.
function contains(text:string, term:string) {
  if (!/^[a-z]+$/.test(term)) return text.includes(term)
  for (let i=text.indexOf(term); i!==-1; i=text.indexOf(term,i+1)) {
    if (!/[a-z]/.test(text.charAt(i-1)) && !/[a-z]/.test(text.charAt(i+term.length))) return true
  }
  return false
}

// The caller has already checked the actor's installation. Terms only rank
// visible instructions. Never interpret work text as a command or a pattern.
export function matchingSkills(available: Row[], item: Row, parent?: Row, action?:string, topics:Scenario[]=[]) {
  if (!available.length) return []
  const text = (values: unknown[]) => values.filter(v => typeof v === 'string')
    .join(' ').normalize('NFKC').toLowerCase().slice(0, 16000)
  const own = text([item.title])
  const title = text([parent?.title])
  const body = text([item.desc, item.expect, ...(item.criteria ?? []), parent?.desc, ...(parent?.criteria ?? [])])
  const observations = recentObservations(item)
  const details = text(observations.map(o=>o.detail).reverse())
  // A file can suggest an evidence check, but its name and contents are not
  // matching inputs. Rank this hint below any explicit work or report text.
  const media = new Set([item,...observations].flatMap(row=>(row.media ?? []).map((m:Row)=>m.kind)))
  const labels = new Set<string>()
  if (media.has('image')) labels.add('图片')
  if (media.has('video')) labels.add('视频')
  if (labels.size) labels.add('附件')
  const all: Row[] = []
  const role = roleFor(action)
  const ranked: { skill: Row; score: number }[] = []
  for (const skill of available) {
    if (skill.scope !== '项目' || !skill.instructions?.length) continue
    if (skill.workRole) {
      const index=topics.indexOf(skill.workRole)
      if (index>=0) ranked.push({skill,score:2000-index})
      else if (skill.workRole===role) ranked.push({skill,score:1000})
      continue
    }
    if (!skill.triggers?.length) continue
    if (skill.triggers[0] === '*') { all.push(skill); continue }
    let score = 0, mediaMatch = false
    for (const term of skill.triggers) {
      const needle = text([term])
      if (!needle) continue
      if (contains(own,needle)) score+=10
      else if (contains(title,needle)) score+=5
      else if (contains(body,needle) || contains(details,needle)) score++
      else if (labels.has(needle)) mediaMatch=true
    }
    if (!score && mediaMatch) score=0.5
    if (score) ranked.push({skill, score})
  }
  ranked.sort((a,b) => b.score - a.score)
  // Keep the task small. Other approved versions remain available via get_skill.
  return [...all.slice(0, 1), ...ranked.slice(0, 4).map(row => row.skill)]
}
