import { deflateRawSync } from 'node:zlib'

export interface XlsxCell {
  value: string | number | null | undefined
  kind?: 'text' | 'number'
  bold?: boolean
}

export interface XlsxSheet {
  name: string
  columns: number[]
  headers: string[]
  rows: Array<Array<string | number | null | undefined>>
  footerRow?: Array<string | number | null | undefined>
  freezeHeader?: boolean
  autoFilter?: boolean
  dateHeaders?: string[]
  subtitle?: string
  summary?: Array<[string, string]>
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function xmlEscape(raw: string): string {
  // Strip XML 1.0 illegal control characters while keeping tab/LF/CR
  return raw
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function colRef(index: number): string {
  let n = index + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

function sanitizeSheetName(name: string, used: Set<string>): string {
  const base = name.replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || 'Sheet'
  let candidate = base
  let i = 2
  while (used.has(candidate)) {
    const suffix = ` ${i++}`
    candidate = base.slice(0, 31 - suffix.length) + suffix
  }
  used.add(candidate)
  return candidate
}

function buildWorksheetXml(sheet: XlsxSheet): string {
  const colCount = Math.max(sheet.headers.length, 1)
  const widths = sheet.columns.length >= colCount
    ? sheet.columns
    : Array.from({ length: colCount }, (_, i) => sheet.columns[i] ?? 16)

  const colsXml = `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.max(8, Math.min(64, w))}" customWidth="1"/>`).join('')}</cols>`

  const rowsXml: string[] = []
  let rowIndex = 1

  const renderCell = (r: number, c: number, raw: string | number | null | undefined, style = 0) => {
    const ref = `${colRef(c)}${r}`
    if (raw === null || raw === undefined || raw === '') {
      return style ? `<c r="${ref}" s="${style}"/>` : ''
    }
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return `<c r="${ref}" t="n" s="${style}"><v>${raw}</v></c>`
    }
    // Always write string values as inlineStr pure text so Excel never executes formulas (=, +, -, @)
    const text = xmlEscape(String(raw))
    return `<c r="${ref}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${text}</t></is></c>`
  }

  const headerRow = sheet.subtitle ? 2 : 1
  const rowHeight = sheet.subtitle ? ' ht="22" customHeight="1"' : ''
  if (sheet.subtitle) {
    rowsXml.push(`<row r="1" ht="28" customHeight="1">${renderCell(1, 0, sheet.subtitle, 6)}</row>`)
    rowIndex++
  }
  rowsXml.push(`<row r="${rowIndex}"${rowHeight}>${sheet.headers.map((h, c) => renderCell(rowIndex, c, h, sheet.subtitle?5:1)).join('')}</row>`)
  rowIndex++

  const dataStart = rowIndex
  for (const row of sheet.rows) {
    const cells = row.map((v, c) => {
      const header=sheet.headers[c]
      if(sheet.dateHeaders?.includes(header)&&typeof v==='string'&&/^\d{4}-\d\d-\d\d$/.test(v)) {
        const serial=Date.parse(v+'T00:00:00Z')/86400000+25569
        if(Number.isInteger(serial))return renderCell(rowIndex,c,serial,3)
      }
      // Keep the unrounded legacy value for formulas. Format only the displayed day count.
      const style=typeof v!=='number'?0:header==='工时（人天）'?4:2
      return renderCell(rowIndex,c,v,style)
    }).filter(Boolean).join('')
    rowsXml.push(`<row r="${rowIndex}"${rowHeight}>${cells}</row>`)
    rowIndex++
  }
  const dataEnd = Math.max(dataStart - 1, rowIndex - 1)

  // Keep total rows outside <autoFilter> so sorting/filtering in Excel never scrambles totals.
  if (sheet.footerRow?.length) {
    const cells = sheet.footerRow.map((v, c) => renderCell(rowIndex, c, v, sheet.subtitle?6:1)).filter(Boolean).join('')
    rowsXml.push(`<row r="${rowIndex}"${rowHeight}>${cells}</row>`)
    rowIndex++
  }

  if (sheet.summary?.length) {
    rowIndex++ // Blank separator row
    for (const [k, v] of sheet.summary) {
      rowsXml.push(`<row r="${rowIndex}">${renderCell(rowIndex, 0, k, 1)}${renderCell(rowIndex, 1, v, 0)}</row>`)
      rowIndex++
    }
  }

  const viewsXml = sheet.freezeHeader !== false
    ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${headerRow}" topLeftCell="A${headerRow+1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    : '<sheetViews><sheetView workbookViewId="0"/></sheetViews>'

  const filterXml = sheet.autoFilter !== false && sheet.headers.length > 0
    ? `<autoFilter ref="A${headerRow}:${colRef(sheet.headers.length - 1)}${Math.max(headerRow, dataEnd)}"/>`
    : ''

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    viewsXml,
    colsXml,
    `<sheetData>${rowsXml.join('')}</sheetData>`,
    filterXml,
    sheet.subtitle ? `<mergeCells count="1"><mergeCell ref="A1:${colRef(colCount-1)}1"/></mergeCells>` : '',
    '</worksheet>',
  ].join('')
}

function createZip(files: Array<{ name: string; content: Buffer }>): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8')
    const raw = file.content
    const compressed = deflateRawSync(raw)
    const crc = crc32(raw)

    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6) // UTF-8
    local.writeUInt16LE(8, 8) // Deflate
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    nameBuf.copy(local, 30)
    localParts.push(local, compressed)

    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(8, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    nameBuf.copy(central, 46)
    centralParts.push(central)

    offset += local.length + compressed.length
  }

  const centralBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralBuf, eocd])
}

export function buildWorkbook(sheets: XlsxSheet[]): Buffer {
  const usedNames = new Set<string>()
  const normalized = sheets.map((s, idx) => ({
    ...s,
    id: idx + 1,
    safeName: sanitizeSheetName(s.name, usedNames),
  }))

  const contentTypes = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
    ...normalized.map(s => `<Override PartName="/xl/worksheets/sheet${s.id}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`),
    '</Types>',
  ].join('')

  const rootRels = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
    '</Relationships>',
  ].join('')

  const workbookXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
    `<sheets>${normalized.map(s => `<sheet name="${xmlEscape(s.safeName)}" sheetId="${s.id}" r:id="rId${s.id}"/>`).join('')}</sheets>`,
    '</workbook>',
  ].join('')

  const wbRels = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    ...normalized.map(s => `<Relationship Id="rId${s.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${s.id}.xml"/>`),
    `<Relationship Id="rId${normalized.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
    '</Relationships>',
  ].join('')

  const stylesXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    '<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts>',
    '<fonts count="4"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/></font><font><b/><sz val="11"/><color rgb="FF173365"/></font></fonts>',
    '<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF3F5F8"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FF2452AB"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEEF4FF"/></patternFill></fill></fills>',
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>',
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
    '<cellXfs count="7">',
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>',
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>',
    '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>',
    '<xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>',
    '<xf numFmtId="0" fontId="2" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>',
    '<xf numFmtId="0" fontId="3" fillId="4" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>',
    '</cellXfs>',
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
    '</styleSheet>',
  ].join('')

  const files: Array<{ name: string; content: Buffer }> = [
    { name: '[Content_Types].xml', content: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', content: Buffer.from(rootRels, 'utf8') },
    { name: 'xl/workbook.xml', content: Buffer.from(workbookXml, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', content: Buffer.from(wbRels, 'utf8') },
    { name: 'xl/styles.xml', content: Buffer.from(stylesXml, 'utf8') },
    ...normalized.map(s => ({
      name: `xl/worksheets/sheet${s.id}.xml`,
      content: Buffer.from(buildWorksheetXml(s), 'utf8'),
    })),
  ]

  return createZip(files)
}
