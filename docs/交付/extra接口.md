# 第 4 线 · 提案、Bug、版本、Skill 命令

## R07 / R14 预指派与解除 · 已与第 2 线页面和第 5 线自动取活联通

- **给第 2 线**　沿用 bug.create，新增可选 owner（成员名），留空仍公开待领取。仅 pm/admin 可指定非样例 dev/admin 真人或持有效 fix 委托的非样例 Agent。返回待领取、owner、assignedTo、assignedToId，未产生运行。已指定的待领取仅本人可领，其他人不计待我处理。自动取活仍受第 5 线项目和单项限制。
- **交回入口**　原 bug.handoff 表单和字段不变。有 owner 且无运行的待领取预指派，pm/admin 可核对后解除，含委托已撤销、到期或原成员已不在项目的情形。修复中、复测驳回的真人维持原规则。此两状态中，负责人已离开项目，或无修复运行的失效 Agent、样例 Agent（含 BUG-03 复测驳回），pm/admin 也可核对后交回。仍持有执行权、冻结、接管、故障等走原运行核对。不要对未确认的运行放开直接交回。交回后仍待领取，清空当前 owner，保留原始指派、历轮结论、关联和阻塞。
- **成员移除**　正式成员移除路径会拦截在办缺陷（409 HANDOFF_REQUIRED）。先交回再移除，移除后旧账号访问项目返回 404。预指派不代表授权，不写入 runs。旧数据已缺员时，交接按已有成员、授权记录、领取日志、修复轮次或原始指派保留原成员编号，无法确认时留空。交回命令不接受请求方代填原成员编号。

## R07 / R14 真人交回缺陷 · 给第 2、5 线

- 在缺陷详情加「交回队列」。真人修复人本人或 pm/admin 对「修复中」「复测驳回」且 owner 是真人的 Bug 调用 bug.handoff {id,revision,checked:true,reason,summary,next,evidence,risk?}。checked 表示已核对现场、已有变更和未提交成果。原因、接续摘要、下一步、可分享证据四项各为必填 1～4000 字符，可选风险最长 2000 字符。禁止把凭据或对话原文带入证据。
- 取项目快照里 kind='bug'、workId=缺陷编号的最后一条运行。无运行或其状态为已完成、已交回时才可使用本入口。其他状态（含接管、冻结、故障和等待）保留现有 automation.requeue 等运行核对路径。有权但状态不符返回 409，非修复人且无管理权限返回 403。待复测、挂起、已关闭或已撤销均不能交回。
- 返回更新后的缺陷，状态待领取，owner、claimedAt 置空，保留编号、关联、阻塞标记、历轮证据和 logs。data.handoffs[] 追加 {id,kind:'bug',action:'fix',runId:'',workId,workRevision,round,fromOwner,by,byId,time,checked:true,summary,next,evidence,reason,risk}。workRevision 为交回后的修订，round 为已有修复轮数（未提交为 0）。页面按 kind、workId 查看交接，runId 为空时不跳运行。第 5 线 get_work 沿用现有 action 可见范围，无须创建虚拟运行。

## R03、R08、R13、R19 补充契约 · 已对接第 2、3、5 线

除下列可选字段及新命令，原请求、字段与只读命令集不变。新需求排期、任务及指定版本的维护取活仅允许进行中和待发布版本。

- **R03 来源与估值**　新导入文件的 itemIds[i] 对应 items[i] 的提案编号，可重复。原 ids 及 count 继续按文件去重。跨期沿用原提案，原文和逐行内容独立保存，不因后续审核改变。采纳的 history 记录 before、after 两份 {impact,cost,priority}。旧文件和历史缺少新增字段时不推算原值。
- **R08 重新签收**　已上线后若原指定签收人离开，准备再次登记返回 409，保留已上线状态和上次签收。管理员重新关联原成员后再准备登记。不会自动替换签收人。
- **R08 新建和阶段**　version.create 增加可选 state，取草拟或进行中，默认仍为进行中。version.transition {id,revision,state,reason?} 返回版本。pm/release/admin 可将草拟转进行中、进行中转待发布、已上线转复盘。复盘是归档状态。只有 version.release 能转已上线，仍兼容进行中直接核验登记。草拟可编辑须知，不签收、不发布。history[] 新增 {from,to,by,time,reason}。
- **R08 再次登记**　已上线且有匹配发布归档时，release/admin 用 version.transition {id,revision,state:'待发布',reason:'本次发布原因'} 准备另一构建。清空本次签收，重新本人确认，再走原 version.check 和 version.release。通过前一归档核验已上线需求，新增需求仍须验收，六项检查照常。相同构建只返回原记录。每次登记独立快照，按 data.releases.filter(r=>r.versionId===v.id) 最新在前，版本 release 指向最新，已关联提案保留原 release 和复盘。version.check {id,releaseId?} 可指定历史记录，归档始终 ready=false。version.lookup 同一提交会分发布编号返回多条，界面行键请包含 release。
- **R13 依据**　version.release 增加 migration、rollbackEvidence 可选文本，和原有 flags 一并归档。version.preview 保留 defer、replace、addExecutors、rollback 等字段，可选传 flags、migration、rollbackEvidence 作为模拟依据。返回原字段并增加 comparison[]，每项 {key,label,before,after,detail} 均为文本，可直接对照呈现。actual[] 和 rollback 增加 id、version、flags、migration、rollbackEvidence。仅当依据缺失时标未知，绝不自动认定回退安全。
- **R13 增员**　version.preview 返回 capacity {before:number,after:number,assignments:[{name,task,req,action}],excluded:[{name,reason}],blocked:[{task,reason}]}。before、after 为本版当前执行中任务数和试算并行数。只试配可独立领取或验证的未占用任务，action 为开发或验证。已占用、角色或授权不符、存在依赖等原因单列。模拟不改变实际负责人和发布资格，不推测工期。
- **R19 复盘**　proposal.review 可选增加 guardrailActual（数字或文本，可为 0）、guardrailEvidence、causalEvidence（文本）。reviews[] 同名保存，另有 guardrail、baseline、target、window、gaps:string[]。有保护指标时缺少其观测或依据、缺少主观测或依据、未记录用户可见时间均为「证据不足」。其余仅为「已记录观测」。单列因果证据，人工保留、调整、回退或继续观察均不自动代表成功。复盘可选传 releaseId，限明确包含该提案和需求的本版发布，未传仍用提案原 release。

供 1、2、3、5 和根接入。通过 act(type, payload) 或 ctx.dispatch(type,payload) 调用。除创建、按文件导入、类型新增、批量及查询外，均传当前对象的 {id,revision} 加下表字段。除注明外返回实体本身。? 表示可选，时间为 ISO 字符串。仅信任当前项目及真实执行者，调用方不代填 author、by、time 等。owner 和 state 仅在下表明确列出的命令中传入。修订过期 409，权限不足 403，字段错误 400，目标不存在 404。状态及主字段沿用根契约。缺陷技术命令和任务技能使用支持受托 Agent，经第 5 线 guard。

## 提案和文件

| 命令 | 补充参数与返回 |
|---|---|
| proposal.create | {title,desc,source?,period?,impact?,cost?,priority?,tag?,evidence?,observation?,suggestion?,externalId?}。impact 高/中/低，cost 小/中/大，均可空。priority 高/中/低/待评估。source 默认 团队建议。period 统一转字符串 |
| proposal.import | {name,period,items:[同 create],content?,sourceId?}。返回 {file,proposals,duplicate}。files[] 含 {id,name,period,author,time,count,ids,content,...}。每次 1–300 条，原文最多 50 万字符。JSON 原文按条核对后留存，同期相同内容重复提交返回原关联，externalId 相同跨期复用 |
| sourceFingerprint | 服务内部导出 sourceFingerprint(issue,rows,content)，供初始化样例和正式导入共用。期次为字符串，rows 为未去重的原始条目。保留原始文件文本，指纹不包含文件名。重导时仍读取当前评审和需求关联，不据原文回写已修改的评估 |
| proposal.research / reject | research 可带 reason，转待调研。reject 必须带 reason。仅真人 pm/admin 审核他人提案 |
| proposal.batch | {action:'research' 或 'reject' 或 'adopt',items:[{id,revision,...}],reason?}，返回 {results:[{id,ok,result?,error?,code?}]}。每次 1–300 条，逐条校验与回报。子命令或事务异常时整笔回滚 |
| proposal.adopt | {title?,desc?,ends?:string[],tag?,priority?,impact?,cost?,reason?,baseline?,target?,window?,guardrail?}。返回提案，req 是唯一关联需求编号。重复采纳仍返回原映射。内部调用第 3 线创建未排期需求，外部禁止直接填写提案来源 |
| proposal.review | 发布后由其他真人 pm/admin 填 {result,releaseId?,decision?,actual?,evidence?,guardrailActual?,guardrailEvidence?,causalEvidence?,limitations?,nextReview?}。decision 可选保留/调整/回退/继续观察，默认继续观察。result 为复盘说明。继续观察保持待复盘，其余结案。缺测与 0 分开，回退只记录决定 |

## 缺陷

| 命令 | 补充参数与返回 |
|---|---|
| bug.create | {title,desc,expect,req?,task?,priority?,block?,owner?}，desc 包含复现过程及实际，priority 高/中/低 默认中，block 为布尔，默认 false。仅 pm/admin 可选填预指派修复人。单传任务编号推导需求。无关联时为项目级，阻塞影响本项目全部版本 |
| bug.claim | dev/admin 或授权 Agent 领取待领取项，进入修复中。已预指派的缺陷核对原姓名和编号，仅原指派人可领。复测驳回可由原修复人直接再次 fix |
| bug.handoff | 真人修复人或 pm/admin 经核对交回原编号，解除预指派仅 pm/admin，见本页顶部的参数与状态限制。fromOwner 和 previousOwner 均为原修复人，fromOwnerId 为其成员编号，logs[].handoffId 对应交接编号。检测到常见委托令牌、Bearer 或私钥标识会拒绝写入 |
| bug.fix | 修复人填 {fix,code?,build?,evidence?}。fix 为必填变更与自测说明，建议带提交 code、构建 build 和独立证据 evidence。返回 fix、code、build、rounds[] 等 |
| bug.retest | qa/admin、报告人或独立验证 Agent 填 {pass:boolean,verdict,build?,round?}。verdict 必填复测结果与依据。可带当前构建与轮次校验。通过已关闭，驳回复测驳回，保留原 owner 及全部 rounds[{round,fix,code,build,evidence,by,time,pass?,verdict?,tester?,testedAt?}]。禁止本人复测 |
| bug.suspend / resume / cancel | pm/qa/admin 操作。挂起与撤销带 {reason}，恢复回原状态。挂起仍阻塞。仅已关闭和已撤销解除阻塞。第 3 线验收按此检查 req、task 关联 |

## 版本和发布

| 命令 | 补充参数与返回 |
|---|---|
| version.create | pm/release/admin 填 {name,date,state?,note?,signers?:string[]}，如 1.7.0。date 为 ISO，未标时区按北京时间，signers 是需本人确认且可登录的真人成员名。新建默认进行中，可选草拟。第 3 线按版本 name 排期 |
| version.transition | {id,revision,state,reason?}，阶段、权限及再次登记要求见本页 R08 |
| version.notes | release/admin 填 {note}。须知纯文本，可用 Markdown。noteRevision 递增，当前 confirmations 清空，旧记录留存 |
| version.confirm | {noteRevision}，需本人确认当前须知。confirmations:[{by,noteRevision,time}]，默认至少一位 release/admin 确认，显式 signers 全员必签 |
| version.check | {id,releaseId?}，返回 {ready:boolean,checks:[{key,label,ok,detail,ids:string[]}],blockers:string[],...}，检查有效范围、验收、任务和证据、未结阻塞、当前须知和签收。已上线、复盘或指定本版发布编号时返回对应检查快照、archived=true 和 ready=false。只读 |
| version.preview | {id,defer?,replace?,addExecutors?,rollback?,flags?,migration?,rollbackEvidence?}。返回调整前后检查、增员试配、实际构建、回退目标、差异对照和未知项。只读 |
| version.release | release/admin 填 {id,revision,build,scopeRevision,rollbackChecked:true,published:true,noteRevision?,requirements?,visibleAt?,audience?,flags?,migration?,rollbackEvidence?}。新登记必须传最近一次 version.check 的范围修订。回退方案和实际发布事实均须本人以布尔值确认，附件不能替代勾选。服务端重算六项检查并保存两项确认、登记人、时间、构建和范围。需求与版本转已上线，采纳提案转待复盘。相同构建重试返回原档，不执行部署 |
| version.lookup | {code}，项目内按提交标识反查，返回 {matches:[{code,req,task,version,title,bug?,build?,...}]}，可多条，未命中为空数组 |

## Skill

| 命令 | 补充参数与返回 |
|---|---|
| skill.type | {name} 新增类型，返回 {name}，data.skillTypes 为字符串数组 |
| skill.create | {name,slug,desc,type,scope,version?,permissions?:string[],source?}。scope 为 项目 或 全局（全局需 admin），默认版本 1.0.0，默认 permissions=[]。全局只表示目录可见性，不跨项目授权。创建和类型维护由 dev/pm/qa/release/admin 操作 |
| skill.update | 维护者或 admin 提交 {version,permissions?,desc?,source?,name?,type?,scope?}。版本变动须重新确认，旧授权失效 |
| skill.install | 技能 {id,revision,version,permissions?:string[]}，弹窗展示当前权限，非空权限列表原样传回。仅给本人授权。返回 installs[] 项 {id,skill,version,permissions,user,state:'已安装',revision,time,...} |
| skill.revoke | 传安装记录自身的 {id,revision}。本人或 admin 撤销，返回安装记录 state=已撤销 |
| skill.check | {id:安装记录id,permission?} 仅本人核验当前授权，成功返回安装记录。禁用、撤销、升级后旧授权失效。无执行器、无密钥 |

第 4 线进度、扩展动作与联调事项见 [4.md](4.md)。

## 跨线补充

- 已核对第 3、5 线。采纳通过 ctx.dispatch('requirement.create',...)，第 3 线返回新需求。版本核验读取 task.rounds 最后一轮的 pass、by、tester、code、build、evidence、verdict 及任务状态。项目级阻塞也参与验收与发布。
- Agent 仅在 5 的 guard 后调用，bug.create 需 report，bug.claim/fix 需 fix，bug.retest 需 verify。驳回保留原 owner，可原人直接再次 fix 或再 claim。复测不改 owner。修复轮次从 1 开始，复测可传 code/build/round。自动执行时 fix 另需 code、build、evidence，retest 另需 build、round。受托操作分别保存 issuedBy 和 testerIssuedBy。自动登记由 5 提供 source 与 key 对同源问题去重。
- installs[].user 为成员 name，userId 为稳定 ID，skill 为技能 id。授权仅限本项目本人，Agent 读取不得使用委托人的个人安装。files[].ids 为关联提案编号数组。

## 联调补充 · 已实现

- bug.create 可传报告的 build、evidence，保存为 reportedBuild、reportEvidence。bug.reopen {id,revision,reason} 由 pm/qa/admin 重开已关闭或已撤销项，保留历次修复证据。对仍持有或冻结执行权的 Bug，先核对接管或交回，再挂起或撤销。
- 读取 version.check({id}) 时返回 requirements 和 scopeRevision。第 2 线在登记时原样附带这两个字段，服务器检查范围与证据是否在用户阅读后又有变化。无论是否附带，登记时都会重新检查。只登记整版。可登记 visibleAt（ISO 的实际用户可见时间）、audience、flags，未提供时不推算用户已可见。
- version.preview {id,defer?:需求编号[],replace?:需求编号[],addExecutors?:成员名[],rollback?:历史发布id}。pm/release/admin 只读，返回 before/after 两份 gate、dependencies、actual、rollback、unknown。延期仅从模拟范围移除，替换方案需重新验收，缺少证据的开关、迁移和工期不做推断。version.lookup 的 matches 含 round、build、release、releaseBuild，未登记时 release 为空。
- 发布明细在 releases[].details 中，保存签收需求、每个任务和当前独立验证轮次，bugs[] 保存关联缺陷与已通过的修复。提案 reviews[] 保留 result、decision、actual、evidence、limitations、nextReview、assessment 和 release。

## Skill 补充

- skill.disable / skill.enable {id,revision} 维护者或 admin 下架、恢复定义。技能 state 为 已发布 或 已下架。下架和切版本均将有效安装变为 需重新授权，恢复后仍需再次确认。skill.rollback {id,revision,version} 仅选历史版本。
- skill.grant 由 pm/admin 明确为有效 Agent 授予当前版本说明，参数同 install 另加 agentId。个人安装不委托给 Agent。grant 不改变 Agent 可用命令或项目权限，agent 的安装由授权 PM 或 admin 按安装编号和修订撤销。第 5 线按本人 ID、版本、授权状态裁剪。

### Skill 使用和改进

- skill.use {id:安装记录编号,revision,task,permission?,cost?,costUnit?}。执行人在进行中或待返工的本人任务登记使用，按任务交付轮次去重，保存当次版本，返回安装记录。成本为非负数，有成本时填单位。skill.stats {id:技能编号,version?} 按项目和技能版本读使用次数 uses、已验证数 verified、首次通过 firstPass、返工数 reworked、覆盖任务 tasks 和分单位 costs，缺测保留未知。
- skill.suggest {id:技能编号,revision,bugs:string[],reason,version,desc?,permissions?}。新版本候选和关联缺陷写入 suggestions[]。skill.replay {id,revision,suggestion:建议编号,cases:[{bug,before:boolean,after:boolean,evidence}]}，维护者、qa 或 admin 追加新旧版本回放结果，不执行代码。
- skill.approve / skill.reject {id,revision,suggestion,reason}，维护者或 admin 人工决定。批准前所有关联案例需回放，当前版本必须仍为建议基线。以上修改命令返回技能实体。

## 分页查询

沿用工作项约定，真人使用 proposal.list、bug.list、version.list、skill.list。参数均可选。page 从 1 开始，pageSize 默认 50，最大 200。通用 q、state、author。提案可按 period、priority、impact、cost、tag、source 和 sort（按优先级或按时间）筛。Bug 可按 req、task、owner、priority、block（布尔）和 version 筛。技能支持 scope、type。结果 {items,total,page,pageSize,groups}，total 和 groups 是全部匹配结果的总数与分组数，分页只作用于 items。Skill 按 type 分组，其余按 state。

## 当前联调约定 · 查询与证据

- 按第 2 线页面的 periodMembers，proposal.list 的 period 同时匹配首发期和导入文件关联期。按提案编号去重后排序、计数、分页。支持同页面 matrix（如 高/中）和 star（布尔值，勾选时仅高优先级）。首发期和原文不改。批量采纳、调研和拒绝的参数沿用上表。
- bug.list 可传 state='待我处理'。结果根据调用人的实际角色、领取与复测责任和最新运行计算，groups 保留各缺陷原状态。待我处理不作为可写入的缺陷状态。
- 缺陷管理命令与项目快照共用最新执行权状态。真人复测驳回后，若原修复 Agent 的委托失效且运行显示已撤销，旧表单提交 bug.suspend 或 bug.cancel 返回 409。需先核对成果并通过 automation.requeue 交回，再按缺陷最新修订处理。交回不清除原修复证据或解除阻塞。
- bug.reopen 清空当前修复说明、提交、构建、自测、复测结论、复测人及领取人，历史 rounds 保留，下一轮编号接续递增。接管验证仅锁定当前被接管的构建轮次。页面使用项目快照中的最新运行，已结束的验证接管显示已交回，takenBy 保留供追溯。
- version.check 与 version.release 沿用六类检查。evidence 读取任务最后交付轮次的 checks，核对当前需求 scopeRevision、交付构建、独立验证人和条款覆盖。分次验证可由不同测试人完成。缺少明细或仍待复验时不放行。
- proposal.review 以同项目发布归档的 requirements 与 details[].source 校验原需求和提案。页面用 proposalRelease 检查同一发布记录的编号、需求范围和来源。关联缺失时提示核对并隐藏提交，有权评审者直接提交返回 409。nextReview 可空或填有效 YYYY-MM-DD，错误日期返回 400。reviews[] 记录 req、release、visibleAt。实测缺失、无证据或未记录用户可见时间均标为证据不足，保留 0 与人工决定，不从登记时间推算观察期。
- skill.grant 检查 Agent 及原委托人当前权限。skill.revoke 增加 revokedById。skill.stats 按使用对应的任务交付轮次计算。独立验证失败或 PM 预览退回均计返工，同轮计一次。未验证的退回不计已验证，仍需复验的旧结论暂不计已验证。首次通过仅统计首轮通过且未被退回的使用记录。授权切换不改历史版本的统计和费用。
