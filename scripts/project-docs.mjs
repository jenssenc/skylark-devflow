// 专项身份以导航登记为准。归档仍保留原行，不从目录排序或文件日期推断进度。
import {lstatSync, readFileSync, readdirSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

export const root = fileURLToPath(new URL('../', import.meta.url))
export const docs = join(root, 'docs')
export const navigation = join(docs, '文档导航.md')
export const endMarker = '<!-- project-codes:end -->'
export const books = ['需求', '开发任务', '开发记录', '协作接续']
export const template = book => join(root, 'templates/project', book + '.md')
export const read = path => readFileSync(path, 'utf8')

export function project(code, name) {
  if (!/^[A-Z]+(?:-[A-Z]+)*$/.test(code)) throw Error('专项代码须为大写英文字母，分段用半角短横线')
  if (!name || name !== name.trim() || /[\p{C}<>:"/\\|?*#%\[\]{}`]|\.$/u.test(name)) {
    throw Error('专项名称须能直接用于目录和 Markdown 链接，请去除两端空格、路径符号和特殊标记')
  }
  const folder = code + '-' + name
  const file = book => folder + '-' + book + '.md'
  if (Buffer.byteLength(file('开发任务')) > 255) throw Error('四册文件名过长，请缩短专项名称')
  const title = code + ' · ' + name
  const link = (book, prefix = '') => {
    const path = (prefix + file(book)).replace(/\s/gu, encodeURIComponent).replaceAll('(', '%28').replaceAll(')', '%29')
    return '[' + book + '](' + path + ')'
  }
  const row = '| ' + title + ' | ' + books.map(b => link(b, folder + '/')).join(' | ') + ' |'
  return {code, name, folder, file, title, link, row}
}

export function checkUnique(projects, next) {
  const key = name => name.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
  for (const p of projects) {
    if (p.code === next.code) throw Error('代码已登记，含暂停或归档项。请核对 ' + p.folder)
    if (key(p.name) === key(next.name)) throw Error('专项名称已登记。请核对 ' + p.folder)
    if (p.folder === next.folder) throw Error('专项目录重名 ' + p.folder)
  }
}

export function catalog() {
  if (!lstatSync(docs).isDirectory() || !lstatSync(navigation).isFile()) throw Error('需要本仓库的 docs 目录和导航原文件')
  const original = read(navigation)
  const lines = original.split(/\r?\n/)
  const header = '| 专项 | 需求 | 开发任务 | 开发记录 | 协作接续 |'
  const start = lines.indexOf(header), end = lines.indexOf(endMarker)
  if (start < 0 || !/^\|(?: *:?-{3,}:? *\|){5}$/.test(lines[start + 1]) || end < start + 2 ||
      lines.lastIndexOf(endMarker) !== end || lines.lastIndexOf(header) !== start) {
    throw Error('docs/文档导航.md 缺少唯一的专项索引表或结束标记')
  }
  const projects = []
  for (const line of lines.slice(start + 2, end)) {
    const match = /^\| ([A-Z-]+) · ([^|]+) \|/.exec(line)
    if (!match) throw Error('专项索引行格式错误 ' + line)
    const p = project(match[1], match[2])
    checkUnique(projects, p)
    if (p.row !== line.trimEnd()) throw Error(p.folder + ' 的索引行应为\n' + p.row)
    projects.push(p)
  }
  // 旧目录未登记时先说明冲突，不能另起同一代码或藏入第二份工作区。
  for (const entry of readdirSync(docs, {withFileTypes: true})) {
    if (projects.some(p => p.folder === entry.name)) continue
    const looksLikeProject = /^[a-z\d]+-/i.test(entry.name) && (entry.isDirectory() || entry.isSymbolicLink())
    const hasBooks = entry.isDirectory() && readdirSync(join(docs, entry.name)).some(name =>
      books.some(book => name === book + '.md' || name.endsWith('-' + book + '.md')))
    if (looksLikeProject || hasBooks) throw Error('存在未登记的专项目录 ' + entry.name)
  }
  return {projects, original}
}

export function render(p, book) {
  const links = ['[文档导航](../文档导航.md#project-codes)', '[专项规则](../../AGENTS.md#product-governance)',
    ...books.filter(b => b !== book).map(b => p.link(b))]
  const fields = {代码: p.code, 名称: p.name, 导航: links.join(' · ')}
  const body = read(template(book)).replaceAll('\r\n', '\n').replace(/\{\{(代码|名称|导航)\}\}/g, (_, key) => fields[key])
  if (!body.startsWith('# ' + p.title + ' · ' + book + '\n') || !body.includes(fields.导航) || body.includes('{{')) {
    throw Error(book + ' 模板的标题、导航或占位符有误')
  }
  return body
}
