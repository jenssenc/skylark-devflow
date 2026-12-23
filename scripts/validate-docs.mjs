// 只读核对仓库内现行入口、专项四册、显式锚点和设计画面。不访问外网、历史正文或业务环境。
import {lstatSync, readdirSync, realpathSync} from 'node:fs'
import {basename, dirname, join, relative, resolve, sep} from 'node:path'
import {books, catalog, docs, navigation, project, read, render, root, template} from './project-docs.mjs'

function check(condition, message) {
  if (!condition) throw Error(message)
}

function local(path) {
  const resolved = realpathSync(path)
  check(resolved === resolve(root) || resolved.startsWith(resolve(root) + sep), '链接指向仓库之外')
  return resolved
}

function prose(text) {
  return text.replace(/<!--[\s\S]*?-->|^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*|`[^`\n]*`/gm,
    block => block.replace(/[^\n]/g, ' '))
}

function validate() {
  const {projects} = catalog()
  const design = join(docs, 'UXD-前端设计与工作体验/设计稿')
  const catalogText = read(local(join(design, '设计源文件/画面目录.js')))
  const screens = new Set(JSON.parse(catalogText.replace(/^window\.screens\s*=\s*/, '').replace(/;\s*$/, '')).map(row => row[0]))
  const files = [navigation, join(design, '画面索引.md'), ...['AGENTS.md', 'CLAUDE.md', 'README.md', 'connector/README.md'].map(f => join(root, f))]
  check(/^@AGENTS\.md$/m.test(read(local(join(root, 'CLAUDE.md')))), 'CLAUDE.md 须共用 @AGENTS.md')
  const sample = project('DOC-TEST', '专项模板')
  for (const book of books) {
    files.push(template(book))
    render(sample, book)
  }
  for (const p of projects) {
    const dir = join(docs, p.folder)
    check(lstatSync(dir).isDirectory(), p.folder + ' 应为本仓库的专项目录')
    const actual = readdirSync(dir).filter(name => /\.md$/i.test(name))
    const extra = actual.filter(file => !books.some(book => p.file(book) === file))
    check(!extra.length, p.folder + ' 根目录只维护四册，请归并 ' + extra.join('、'))
    for (const book of books) {
      const file = join(dir, p.file(book))
      check(actual.includes(p.file(book)) && lstatSync(file).isFile(), '缺少原册 ' + p.file(book))
      const source = prose(read(file))
      const headings = source.match(/^#[ \t]+[^\n]+/gm) || []
      const title = '# ' + p.title + ' · ' + book
      check(headings.length === 1 && headings[0].trimEnd() === title, p.file(book) + ' 应有唯一一级标题 ' + title)
      check(!source.includes('{{') && source.includes('](../文档导航.md') &&
        books.every(b => b === book || source.includes(p.link(b))), p.file(book) + ' 缺少导航或跨册链接，或仍有模板变量')
      files.push(file)
    }
  }

  const sources = new Map(files.map(f => [f, prose(read(local(f)))]))
  const ids = new Map()
  for (const [file, source] of sources) {
    const names = [...source.matchAll(/<a\s+id=["']([^"']+)["']/g)].map(match => match[1])
    check(new Set(names).size === names.length, relative(root, file) + ' 有重复锚点')
    ids.set(file, new Set(names))
  }
  let links = 0, anchors = 0, pages = 0
  for (const [file, source] of sources) {
    for (const [line, text] of source.split('\n').entries()) {
      for (const match of text.matchAll(/\]\((?:<([^>]+)>|([^\s)]+))\)/g)) {
        const link = match[1] || match[2]
        if (/^(https?:|mailto:)/i.test(link)) continue
        try {
          const [base, hash = ''] = link.split('#')
          const path = decodeURIComponent(base.split('?')[0])
          const id = decodeURIComponent(hash)
          check(!/^(?:[\\/]|[a-z][a-z\d+.-]*:)/i.test(path), '请使用库内相对路径')
          const target = path ? resolve(dirname(file), path) : file
          local(target)
          links++
          if (id && target.endsWith('.md')) {
            check(ids.get(target)?.has(id), '缺少显式章节锚点 ' + id)
            anchors++
          }
          if (id && dirname(target) === design && /^DevFlow-.*\.html$/.test(basename(target))) {
            check(screens.has(id.split('&')[0]), '画面未登记')
            pages++
          }
        } catch (error) {
          throw Error(relative(root, file) + ':' + (line + 1) + ' ' + link + '。' + error.message)
        }
      }
    }
  }
  console.log(projects.length + ' 个专项、' + projects.length * books.length + ' 册、4 份模板通过。')
  console.log('已核对 ' + links + ' 个本地链接，包括 ' + anchors + ' 个章节定位和 ' + pages + ' 个画面定位。')
}

try { validate() } catch (error) {
  console.error('专项文档检查失败。' + error.message)
  process.exitCode = 1
}
