export type Format = 'UTF-8' | 'UTF-8 BOM' | 'UTF-16LE BOM' | 'CP932'
export type Source = {
  bytes: Uint8Array
  detached?: boolean
  text: string
  format: Format
  newline: 'CRLF' | 'LF' | 'CR' | '混在' | 'なし'
}

export type ReadMode = 'auto' | 'UTF-8' | 'CP932'

export function readSource(bytes: Uint8Array, fallback: ReadMode): Source {
  const [a,b,c] = bytes
  let format: Format = fallback==='CP932' ? 'CP932' : 'UTF-8'
  let offset = 0
  if (a === 255 && b === 254) {
    format = 'UTF-16LE BOM'
    offset = 2
  } else if (a === 239 && b === 187 && c === 191) {
    format = 'UTF-8 BOM'
    offset = 3
  } else if (a === 254 && b === 255) {
    throw Error('UTF-16BE は未対応です。')
  }
  const codec = format === 'UTF-16LE BOM' ? 'utf-16le' : format === 'CP932' ? 'shift_jis' : 'utf-8'
  const decode = (name:string) => new TextDecoder(name, { fatal:true, ignoreBOM:true }).decode(bytes.subarray(offset))
  let text:string
  try { text = decode(codec) }
  catch (error) {
    // A BOM is authoritative. Never mask a malformed Unicode file as ANSI.
    if (fallback!=='auto' || offset || !(error instanceof TypeError)) throw error
    text = decode('shift_jis')
    format = 'CP932'
  }
  if (text.includes('\0') || text.startsWith('\ufeff')) throw Error('バイナリまたは重複 BOM のため開けません。')
  const endings = new Set(text.match(/\r\n|\r|\n/g))
  const newline = endings.size > 1 ? '混在' : endings.has('\r\n') ? 'CRLF' :
    endings.has('\r') ? 'CR' : endings.has('\n') ? 'LF' : 'なし'
  return { bytes, format, text, newline }
}

export function exportBytes(source: Source, value: string, convert: boolean): Uint8Array {
  if (!convert && !source.detached && value === source.text.replace(/\r\n?/g, '\n')) return source.bytes
  if (source.newline === '混在') throw Error('混在改行の編集後は保存できません。')
  if (/[\uD800-\uDFFF]/u.test(value)) throw Error('不正な Unicode 文字が含まれています。')
  const eol = source.newline === 'CRLF' ? '\r\n' : source.newline === 'CR' ? '\r' : '\n'
  const text = value.replace(/\n/g, eol)
  if (text.includes('\0') || text.startsWith('\ufeff')) throw Error('NUL または本文先頭の BOM は保存できません。')
  if (!convert && source.format === 'CP932') return encodeCP932(text)
  if (convert || source.format === 'UTF-16LE BOM') {
    const data = new DataView(new ArrayBuffer(2 + text.length * 2))
    data.setUint16(0, 0xfeff, true)
    for (let i = 0; i < text.length; i++) data.setUint16(2*i+2, text.charCodeAt(i), true)
    return new Uint8Array(data.buffer)
  }
  return new TextEncoder().encode((source.format === 'UTF-8 BOM' ? '\ufeff' : '') + text)
}

// Reverse the strict decoder used for opening files. Skip undefined byte pairs.
let cp932: Map<string, number> | undefined
function encodeCP932(text: string) {
  if (!cp932) {
    cp932 = new Map()
    const decoder = new TextDecoder('shift_jis', { fatal: true })
    const add = (code: number) => {
      const bytes = code < 256 ? [code] : [code >> 8, code & 255]
      let char
      try { char = decoder.decode(Uint8Array.from(bytes)) } catch { return }
      if (char.length === 1 && !cp932!.has(char)) cp932!.set(char, code)
    }
    for (let byte = 0; byte < 256; byte++) {
      if ((byte >= 0x81 && byte <= 0x9f) || (byte >= 0xe0 && byte <= 0xfc)) {
        for (let trail = 0x40; trail <= 0xfc; trail++) add(byte * 256 + trail)
      } else add(byte)
    }
  }
  const bytes = new Uint8Array(text.length * 2)
  let length = 0
  for (const char of text) {
    const code = cp932.get(char)
    if (code === undefined) throw Error('CP932 で表現できない文字「' + char + '」があります。')
    if (code > 255) bytes[length++] = code >> 8
    bytes[length++] = code & 255
  }
  const result = bytes.slice(0, length)
  if (new TextDecoder('shift_jis', { fatal: true }).decode(result) !== text) {
    throw Error('CP932 の往復変換に失敗しました。')
  }
  return result
}
