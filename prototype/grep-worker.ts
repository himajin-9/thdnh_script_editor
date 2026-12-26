import { type ReadMode, readSource } from './document'

export type Query = {
  term: string
  regex: boolean
  exact: boolean
  exclude: string
  encoding: ReadMode
  files: { file: File, path: string, text?: string, mixed?: boolean }[]
}
export type Hit = { start: number, end: number, line: number, before: string, after: string, match: string }
export type Result = { index: number, hits: Hit[], mixed: boolean }

async function scan(query: Query) {
  const pattern = query.regex ? query.term : query.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const regex = new RegExp(pattern, query.exact ? 'gu' : 'giu')
  const excluded = query.exclude.split(',').map(item => item.trim().toLowerCase()).filter(Boolean)
  let skipped = 0
  let count = 0
  let size = 0
  const results: Result[] = []
  for (const [index, entry] of query.files.entries()) {
    const file = entry.file
    if (excluded.some(part => entry.path.toLowerCase().includes(part))) continue
    if (file.size > 4 * 1024 * 1024) {
      skipped++
      continue
    }
    let { text, mixed } = entry
    if (text === undefined) try {
      const source = readSource(new Uint8Array(await file.arrayBuffer()), query.encoding)
      text = source.text.replace(/\r\n?/g, '\n')
      mixed = source.newline === '混在'
    } catch {
      skipped++
      continue
    }
    const hits: Hit[] = []
    let line = 1
    let cursor = 0
    for (const match of text.matchAll(regex)) {
      if (!match[0]) throw Error('空文字に一致する検索式は使用できません。')
      if (++count > 1000) throw Error('一致が1,000件を超えました。条件を絞ってください。')
      const start = match.index!
      const end = start + match[0].length
      while (cursor < start) if (text[cursor++] === '\n') line++
      hits.push({ start, end, line, match: match[0],
        before: text.slice(Math.max(0, start - 42), start).split('\n').pop()!,
        after: text.slice(end, end + 42).split('\n')[0] })
    }
    if (hits.length) {
      size += text.length
      if (results.length >= 100 || size > 16000000) throw Error('対象が大きすぎます。範囲を絞ってください。')
      results.push({ index, hits, mixed: !!mixed })
    }
  }
  self.postMessage({ results, count, skipped })
}

self.onmessage = event => scan(event.data).catch(error => self.postMessage({ error: String(error) }))
