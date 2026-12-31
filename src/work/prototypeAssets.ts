import type {Requirement} from './model'
import {poolAssets} from './poolPrototypeAssets.ts'

export type PrototypeDocument = Pick<Requirement,'id'|'prototypeTitle'|'prototypes'|'prototypeBody'|'prototypeRules'|'prototypeCopy'>
export type PrototypeSource = PrototypeDocument & Partial<Pick<Requirement,'version'|'history'|'source'>>

type Reviewed=readonly [view:string,digest:string]
const manifest:Readonly<Record<string,Reviewed>>={
  '4126f200a0f1ceca52bf81586b034d99704c456dfe3eed9bd7ac0c69a0540ceb':['corp_dashboard','cca578cf08af5adea0fc804dc68fede9ea2cbe03e48707f0257feb4f21ad853c'],
  '5dd3ad971bf529ee3824c45fc25b8aa79d7f418f1b62347713ba05d38820f1c3':['rankings','d14cec2058d35eb6fcd5e4daabf373c3a727ece0f1c44af057210e7ce3958053'],
  '31ac8d94bd4d26b09b55992c3b1e9a298f088fa3b3434140b51821bda016f4aa':['workbench','3688e7ac1a87547bb20ecf004fd1eaa2ea013e4f3bc1a017c1182f2ee900f0d5'],
  '217e523e9a1e82613dc17737af0a5dee9583223ba225490c163e9b7133c7ed24':['workbench_todos','7d1808d8aa2c3ce4fd3dfda279afbf0058cb4f1232ce3c529cfe065a244b8c93'],
  'ff41524a976d643ef3ac68de87b940a20bcd6c693e5a06eccf5530df4b3ee922':['telematics','0ec9ea9c524f20a78fb1b578674735b7a53fb50a4f4f0fd5594da701b979fbd5'],
  '9c6a234482640a819f3b818d030e9eefa2cdf3ddac35b362c7d9d406a705f147':['low_voltage','c38e489302bcfba8e19f8600fd0e2bf32010a7f367fdec6066f556123283643b'],
  'c58b2a4eeff6ffc36b8f8aecd9dae0af2d1175c2a5224c7c4b24d6f0ec8eea7c':['vehicle_status_list','836c7d7f317c8f9e7cc0e759ff607c20ed6ec217dfa0806825422ef61d690fe7'],
  '40851ab0f67364355afb343c782bf6beae1ede05d6a3b10257d31713990d652e':['alerts','76b2817b135d481abff8eeb3460e1324005f829d6ea4918388977d4b169146ce'],
  'c61f95969047673fb45b173346bb2ddb227eadf08bcae9f3ab61ea8acf8bb8e6':['forced','aa429bccac0aeb98426f90ca8a2ebfe48d5bfb4e15c8c31db7905d5b19eccfd7'],
  'd2dd38d22801b14dc2e8e6d74cb48e30192f3da1f5506ea25d294cc722e154e1':['permissions_grouped','54652c98e7d32ae684c8e6ec4849545fa65fc9053f56212a43d03ab31b3e5110'],
  'fcbd2d57b7569b35157ee9a1fa3b84d19188014b80787dd1772319359a2e7e58':['permissions','efb09104c572531b69140e9b72784f8cbd5d6d2e454070297822ee0f4e13b050'],
  'a173118988640ff944a62ecd8df85d6e81ec69ad897ab2f67de0ff99dd0e576d':['vehicles','1b50a9540aaed6d123117347d47b2c05f1e13258e8cfcffb1ee5a88e61956142'],
  'cb39247c282edf87de1c5f9fd6ca98eef66c5253557400d8bbfcae1f6750cfad':['vehicle_form','7d13f71ed12206926e9269c4a29d51e95033742f57ee6485b4c1fd153df0c30f'],
  'f8e75c8b460382ef832e782c33b610bf8ea4df93d4210246469cacfca081da8c':['vehicle_specs','6d0a9e9f8388b35e07fb3e74d876b4cf0c0ce1149535452168a422cf6f9df57f'],
  '55ce04db63ace2e039f40f78a2bc0734fa64b38fefa90ab644b4d7c50542a8ae':['vehicle_opt','891002c294a8d0a18747a1d50d9983afeb667522e6b2c84c4799cbbf3ca1bbf4'],
  '85e9eb07fea11579c51849c2c0493c89cc083ac207fbca1222a12ab3cfd90ff9':['vehicle_ops','b3165d836f318b740800cc1e5f2de7fb052062c06b0146419d4608c7fe0780ff'],
  'c9a99cc1db916edf043c039675fa5d7fee97d083f1132d5f4d381e37b7424b99':['official_vehicles','7aedf2013015be4ddee0a364d3579d8501acbc530e1bfb482ca39f2ae3681f42'],
  '21181ffc69f5a5f7e3f4ced9b29088a77a268ce1e3e98e294d58e48dc31411df':['official_vehicle_add','f1fd6bba801635032a83a5fec03bc1c772ff835ce9cb32af6177f97b0dacff15'],
  '572bb642904588587cd289d4ffe8d0d768e368a169e95d898da4ea76f3d525be':['dispatch','4a0ffb6b5f79b3e16cf64c6605331807841bcd2cb0283e9fa0097ed3a5b68b94'],
  'd2c4b91c61992512ccf1359b1397fd3ff4732cce610155f4c405c1ecf506ccf5':['dispatch_schedule','7d1b57db8b1eda63e430e8d682072826d28d884e94ab44232a94a0f5e7eddb53'],
  '0d34707c7a6f30cf2ca3803c77ba8011730445e44ca41e27c7691ea8b3bd3633':['service_products','fcca041c471ae9efd1e0bbacf6a8e6e958a23fbefed98a3d62bbe3d9bc4c466b'],
  'af40daff6c3347186c8e0884b9a5e7a66d9b61f8de337095e721e7783921d0d6':['fee_form','889b9b5850a99bbc1d24ea12fbe444b447ba36d2e55fd5a6af429643719c3bbb'],
  'ea8beb0f7a99dfef6143b27243bbd112b1ec3059344bfc4acddfac707300d411':['unified','ff306c22c88670dd981b6e2c1e64a8296d33454a34e39595820950b23c877160'],
  '8c6a9d552b3bf4cde8440a54b93f65594f2564dfd1fab6542af2a7ed934a3510':['pricing','ba45bc7b973b8d555ea67fefcdfe8ca0e0731044b068cef7ebccccc761b892b9'],
  '23d3c2d29cce6da5b75117460dce7ba7cfc4162b1cee4582694bdeee25b637a4':['vehicle_groups','2c355167534c6232413d26fdb8544e13ec2833ad7fc9f400c09e9fddfd1ee941'],
  'e94255c8d2776a034c2b490450735ebac2c0b26c9896c2caa87579dc15e8dff4':['group_form','10ce9ff0d2a0dba2ff0f005e835d37536fc39fed8f9945d3222d073b81835d0f'],
  '198fd1c933d3dca58eb490f1c0afda6426332fd36cfeaf683314d679a3b42123':['brands','67923313c833f8eb9df240841f7c4f88814962a366db6cc712d1329eb3165d7d'],
  '39f194f17263673e3e3f1620a25066bb129edca668dad876f156ce4ca9028a4c':['push','b03835e2b1877bdbdaf77a1f7ab355c4361504e7d06a71dec6b54c6d324aebc6'],
  '067cc0b7bb30883800da37974f4901a31c4700bdfc06fcd14d63d934ff4ecf9a':['push_edit','15bb0d7f253e2681d29c1fa994dd82cbc342148df4a0308c3fc642b2b1857d51'],
  '0d99d179d3e6cb510d96347008d3ab5f903e803c813022153d621098c17bbe2e':['tenant_login','f867fc05cc221fbe19c50ece18d03b1935f921a4268c6a002d5d05825a3d7753'],
  'a9e2a5f99aff7969679affea7804b0fe429cda94c2b95af9e9a8e653ba89f08b':['tenant_corporate','bd9e0022f7704563eca51ece9819169727920ce3435d15cc267b79b64a4be353'],
  '92f1e5a52cff3305d64b7e2e41fc71f333a41d8d3374442ab40cb4d90694db4b':['login','9c0d4ced4a0658d15e19aef23866dee5cd2e7f82a1a99ea88376c8bfa103d1a0'],
  'fb86a7c79bec7e30ae87b9f00196b00a0a909064247f8115774f1b3645576fb0':['corporate_login','e3cc4a6f5041a28d1d6a904c277b7d6bc71ac9bc6ca5d443e4e151f0b32f5aa9'],
  'c833dc28ff7cd4ca946d2cb56f65e65f2f172d22148b69ce5598fc3820a87813':['marketing','84adc7f5b77ffaba7a9e39dc7e28984c985adb13bb68e6a3b2c130e1c3d5d4eb'],
  'dbd35aff68651c0f91e92a0bbfcec20a273ae2533950024642cca91a187f90ad':['promotion_calendar','744e2fc69c5a7e4dfa55f9a2e5be276cbba2ebfcdda6cf54ff478d4834257de7'],
  'd03d51d6ebd558e4ba943cf91cc1ff26d37d187dd7d6b197dac19038409c4efe':['promotion_rules','b415017f1e17c71727fa7b0d9801e30cf98a6500a4e537409ccac54b39556473'],
  '2065290f65022f7efe6cfccbbd28859788ec71ac71459da9599987106c50987d':['rule_edit','c7ebde7bbb387cf547b52615f85b36a57bfdd74b5af2f0c36f1cfe73901237c3'],
  '6c8b3e8bfa5e8b1ada363373e7fbdc770bea3cbbe67355cafee340a113f543b6':['membership_plans','10255f1cce27447c014ecf262dd04969f519b94f50c32923c3dd6e8ba47187ec'],
  'c767c1bb14fe18cecb4ffe795b560311b59f828531b7f10ae3248d8090399666':['plan_detail','2fbc425af16e5c05715e3e96c0b638ba14babf9c6474f9872cd8199178010ba2'],
  'ef47b65640d66563aa15dab8e73f624ee2be50deaaa9c67815e5fd37c9b9ace8':['member_review','923ed23b38d067a0ba6ffbdb671db2b7045fe6144ffdaa92a09043c96cc719c2'],
  '1684dd442d219d29899eeb53cb1d60688e46f9a17e197b41370cfb4db9b9f50e':['audit_detail','01efd47539740b35a9da3996dc3125f3df81b9739f8a75d768637e46741b4ee1'],
  '4c77fcb5b262274a7b4c823a71edb56b4eaff03237de2fcc664b75307b267561':['settings','10720270d4553bde822362baca8bd9cbd02a1eb35e7ad5822415fb9d09ccbc90'],
  'a33215f34f648371ce76d031d733cde9753e3cd5fd9cc9e2ac44c166af22c6bd':['cancel_settings','a526109f80978f6d0726e15bcf49e3ca545ae99abe6092d1b2eb17d7dcd6fbbf'],
  'fa51271399dc636fc146e8a2a6b010980c6853751e37400d4ac6393acdc8abc6':['one_way','4c574841d9dc6631b1eb900ec774e7d004f31a27076862bf441e5c08138c4e35'],
  '2dde8fe8fd6123a110ce085c53b159195648b27a4fc461010d0e6f9753474690':['system_rules','1013605d27313a51bbd59f9f7df6c117bbf66e3bf39f6fe3a551657c4e364e4a'],
  '4bb685a39669971c35dce3b20d7207798cd2de0b8c67927bce52430470399954':['push','b03835e2b1877bdbdaf77a1f7ab355c4361504e7d06a71dec6b54c6d324aebc6'],
  '02a4941221884f0fe570182a504876d5294de7d4596ab3b49490cb3b4df5aee6':['holidays','5424d0078f8f0c3984144cb1c76f0e6a70d3f5b832b8d1a79419c0e3de5fa1e8'],
  'bbd1a110d7e8866bce3c681cb45a28466060cfe8a31b857f4d0d42451e2f9987':['seed_company','b45786abfd51c767dab0588f4885a8882e23ef683735fb3240ddcc1908a2aebd'],
  'c13e7cb40af3a611c1443876d9d7803016dacfe3b1ffcfa46fbaf5f39d6063b8':['seed_store','0eaf0a3db512740c98b908ed51385391b3b2189310d8af9cca58ceb47b6abc97'],
  'ff2fb4e19911f884b16b66944d78d0fc03b93aa92c4f9bbf0d3bb246615f6a35':['seed_station','e404af21ed562d458162d4805ab2ccb3b896213669fc7db2485d89438e3b99f3'],
  '817ea371e6fda86e1ab198cf6bb929364ed3901c0a8d77257d053a3c0573e86a':['seed_plan','e5f02ab80e8b67d3484872e059c403b9e6aede52693418ec57fc72cf679ee5af'],
  '2426243e4963a53181491b272b79cb2f792af892ac8d1ea2b655d7cd7b6598bb':['seed_group','66d9defb252dc54724de6aee7c2c03f7f8066526fe5e37a65e48ce355af43693'],
  'aa56b9755de841a18fbc120a3d03150e2667a5a89b5b02cc7624855a53aa3cb9':['seed_fee','e3a7f9c3ec1b8ceefcef16999415f2fa8a7bfba9d9453d064943027535408636'],
  '71c231a0c0b165b4f102214b357a40eb440149a0beff9c88c930f0e8bff1a823':['seed_vehicle','572ec0b68d05eb402a3282aaa14ab99fdfa7b788925097f26a8a6e6f068a2eb3'],
  'ca3f8a398c4764fc4baa095bed957c9c9c5fe2f8e6002a4b278bf65b767cf1fe':['seed_cross','daa79e214966b7e1774c4809c7b520f42003c9e8c67a1f1c042941927ac524eb'],
  '31e5f02cbd08925b4873e0a4993a0e113be8decba5dc4d9495fcc8b032941c2d':['seed_member','45228c1b13bc07670f4cc5a8f5c18ee7e17a447d548597568d44f81eb70e68cc'],
  'de28ff28fe6e925eec9a23eca8ccd4787f0daba89d685bf6667c2126d3137f0b':['services','200a0d009a4a14ada87491f0609ec2c9867524c6f352ddb6fe7909ae17efbafe'],
  '62f46fdd5730a4b72b6030ae37d3cdbaa2ad9f71a1e14aae2a68878866ee2e24':['service_form','571fa7747424b4f94cfa9a07963b28ee2ba91c4aa1f8b79ecd633f847709716e'],
  '0c51686ae343229c8d4dc1745639766ab468e340c6d17cba87184a944003b8f0':['stations','a87c827bb018753bba50b5a8ae87b36ac69220d2b748bae7cbffecc681321ea5'],
  'bdd76100ce90b5e1343c8da06dbadc0796e6170b75a6d1caabadcf961e82496b':['station_services','337742618dbd886bed029e330cda4794502e237b27a488b4432aa839c9600f70'],
  '078db283490bd2e904d6d0592fd1e20733fa0313a3c0b773c767a243f0c10852':['station_form','2d1eba94277d8977ae04c328c5d777a760b26f1d47e30d901f169b227be7fbe0'],
  '0bc9db3c83938c029283db5e83fd712791d4848eed8117d75307b49d4e2124e6':['station_types','8be05db6309450a807f0255668568c57029da42573a4c4d482cc7ad4c5d6a014'],
  '340938f164c4bcaee6c2aff71309c4b891b6f8676c9ca2ab7e16ba9a46e20c03':['vehicle_form','7d13f71ed12206926e9269c4a29d51e95033742f57ee6485b4c1fd153df0c30f'],
  'a0a9307b2ddda4679d6ff49753877b03e86b301a747013c099daef4d70676477':['company_form','7181fadbac04bbbe2bfd01a8f2f36f4e93bd4f34d815605f2c4101b41c0940ed'],
  '134f93d46a5f94d2cd1fbbc9a11776564e888a47d418f522376f937225280609':['store_form','b74b3243f10ae436ef2dbaad603b94e40bfe1358b4b77f57ab1b1ac6afe11199'],
  '6d04e850940155e8f9dcca7c287112aab32e636e879b2624a1ba7dd928a803f2':['pricing','ba45bc7b973b8d555ea67fefcdfe8ca0e0731044b068cef7ebccccc761b892b9'],
  '01830559201b620ef22ec66f76849b70ce781e3224fe556c870dfab7bd069f68':['price_plan','67b06b3bf040e4e772e02db3161fd49d5998e0042910338bdb4d7eace283ca21'],
  'dc0a9d680d126f30fae77d590b4d814e0167d2e23024e698aa86ce4f092bfbd6':['price_detail','57d27c894eb50bf6236966d37e3c6e12b861bf61219bd8f697f398471e8817a6'],
  '6c550cba24105a69c1878cdcebcf495a70943f8946246e17b07f87d03d02da4c':['service_products','fcca041c471ae9efd1e0bbacf6a8e6e958a23fbefed98a3d62bbe3d9bc4c466b'],
  'e2cb7e7a6277415cace0fd49436d22928a4de3547a4ab93cb46a6ae7dfe214b7':['dashboard','776f981328e1dbe58ea073ce332f50a58eeae760f7182ffccb8ff393a62db792'],
  'dba2a66ee31cb506d22f94f37a4ee8114bbbfc5e658ecc218f062574fe60c2f8':['war_room','0ff3d904de09c5814406c6cdcd4918d622fe3f34fb5107d7d474aedaacc9f44e'],
}

const reviewedVersion=(v?:string)=>v==='27.01.15'||v==='27.01.30'
type LinkedProposal=Pick<PrototypeDocument,'id'|'prototypes'> & {req?:string}
type PreviewScope={projectId:string;version:string;id:string;legacy?:string;inherited?:string[]}
export function prototypeScope(projectId:string,requirement:PrototypeSource,proposal?:LinkedProposal):PreviewScope|undefined{
  const {id,source}=requirement
  const legacy=reviewedVersion(requirement.version)?requirement.version
    :requirement.history?.findLast((entry:{version?:string})=>reviewedVersion(entry.version))?.version
  if(source&&/^P-[0-9]+$/.test(source)){
    // 原提案的附件只可由同项目双向关联的需求沿用，添加的其他步骤需单独核对。
    const inherited=proposal?.id===source&&proposal.req===id?proposal.prototypes?.map(a=>a.url):undefined
    return {projectId,version:'adopted/'+source,id,legacy,inherited}
  }
  if(!('version' in requirement)&&/^P-[0-9]+$/.test(id))return {projectId,version:'proposal',id}
  return legacy?{projectId,version:legacy,id}:undefined
}

async function fingerprint(bytes:ArrayBuffer){
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))
  return Array.from(digest,value=>value.toString(16).padStart(2,'0')).join('')
}

export async function reviewedFiles(scope:ReturnType<typeof prototypeScope>,urls:string[]){
  const files=new Map<string,Reviewed>()
  if(!scope||!globalThis.crypto?.subtle)return files
  const {projectId,version,id}=scope
  const encoder=new TextEncoder()
  await Promise.all(urls.map(async url=>{
    if(!url.startsWith('/api/projects/'+projectId+'/attachments/'))return
    const key=(area:string,subject:string)=>fingerprint(encoder.encode(JSON.stringify([projectId,area,subject,url])).buffer)
    const exact=await key(version,id)
    let entry:Reviewed|undefined=manifest[exact]??poolAssets[exact]
    if(!entry&&scope.legacy)entry=manifest[await key(scope.legacy,id)]
    if(!entry&&scope.inherited?.includes(url))entry=poolAssets[await key('proposal',version.slice('adopted/'.length))]
    if(entry)files.set(url,entry)
  }))
  return files
}

export async function verifiedView(entry:Reviewed|undefined,bytes:ArrayBuffer){
  if(!entry||!globalThis.crypto?.subtle)return
  if(await fingerprint(bytes)===entry[1])return entry[0]
}
