// 只建册和登记索引。独占的暂存文件串行化建册，发布导航前复查并行编辑。
import {closeSync, mkdirSync, openSync, renameSync, rmdirSync, unlinkSync, writeFileSync} from 'node:fs'
import {join, relative} from 'node:path'
import {parseArgs} from 'node:util'
import {books, catalog, checkUnique, docs, endMarker, navigation, project, read, render, root} from './project-docs.mjs'

function create(p, dryRun) {
  const {projects, original} = catalog()
  checkUnique(projects, p)
  const dir = join(docs, p.folder)
  const files = books.map(book => [join(dir, p.file(book)), render(p, book)])
  const newline = original.includes('\r\n') ? '\r\n' : '\n'
  const updated = original.replace(endMarker, () => p.row + newline + endMarker)
  if (dryRun) {
    for (const [path, body] of files) console.log(relative(root, path) + '\n' + body)
    console.log('只预览，不写入。拟登记的索引行\n' + p.row)
    return
  }

  const pending = navigation + '.tmp'
  const handle = openSync(pending, 'wx')
  let created = false
  const written = []
  try {
    try { writeFileSync(handle, updated) } finally { closeSync(handle) }
    mkdirSync(dir)
    created = true
    for (const [path, body] of files) {
      const fd = openSync(path, 'wx')
      written.push(path)
      try { writeFileSync(fd, body) } finally { closeSync(fd) }
    }
    if (read(navigation) !== original) throw Error('文档导航已被其他人更新，请按当前索引重试')
    renameSync(pending, navigation)
  } catch (error) {
    unlinkSync(pending)
    for (const path of written) unlinkSync(path)
    if (created) rmdirSync(dir)
    throw error
  }
  console.log('已创建并登记 ' + relative(root, dir) + ' 的四册。按原依据填写后运行 npm run docs:check。')
}

try {
  const {values, positionals} = parseArgs({allowPositionals: true, options: {
    'dry-run': {type: 'boolean'}, help: {type: 'boolean', short: 'h'}
  }})
  if (values.help || positionals.length !== 2) {
    console.log('用法  npm run docs:new -- 代码 "专项名称" [--dry-run]\n先查 AGENTS.md 的新开专项规则和 docs/文档导航.md 的已用代码。')
    if (!values.help) process.exitCode = 1
  } else create(project(...positionals), values['dry-run'])
} catch (error) {
  console.error('建册未完成。' + error.message)
  process.exitCode = 1
}
