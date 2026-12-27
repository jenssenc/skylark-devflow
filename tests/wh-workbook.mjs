import { inflateRawSync } from 'node:zlib'

export function unzipEntries(buf) {
  const entries = new Map()
  let offset = 0
  while (offset + 30 <= buf.length && buf.readUInt32LE(offset) === 0x04034b50) {
    const compMethod = buf.readUInt16LE(offset + 8)
    const compSize = buf.readUInt32LE(offset + 18)
    const nameLen = buf.readUInt16LE(offset + 26)
    const extraLen = buf.readUInt16LE(offset + 28)
    const name = buf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8')
    const dataStart = offset + 30 + nameLen + extraLen
    const raw = buf.subarray(dataStart, dataStart + compSize)
    const content = compMethod === 8 ? inflateRawSync(raw) : raw
    entries.set(name, content.toString('utf8'))
    offset = dataStart + compSize
  }
  return entries
}
