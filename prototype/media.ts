// These are editor preview limits, independent of the engine's loader.
export const mediaPattern = /\.(png|jpe?g|wav|ogg|mp3)$/i

export function literalAt(line: string, offset: number) {
  for (const match of line.matchAll(/"([^"]*)"|'([^']*)'/g)) {
    const start = match.index!
    const end = start + match[0].length
    if (offset < start || offset > end) continue
    // Do not try to evaluate concatenation, calls, or escaped quotes.
    if (!/(?:^|[(,=\[])\s*$/.test(line.slice(0, start)) ||
        !/^\s*(?:$|[,);\]]|\/\/)/.test(line.slice(end))) return
    return match[1] ?? match[2]
  }
}

// Resolve only against the user's selected File objects. Never fetch a URL or
// pass a script-supplied string to native file APIs.
export function mediaPath(raw: string, script: string | undefined, paths: string[]) {
  const name = raw.replaceAll('\\','/')
  if (name.startsWith('/') || /[:?#*\x00-\x1f]/.test(name)) throw Error('相対パスのみ指定できます。')
  if (!mediaPattern.test(name)) throw Error('この形式はプレビューできません。')
  const candidates = new Set<string>()
  const relative = /^\.\.?\//.test(name)
  if (relative && !script) throw Error('フォルダ一覧から原稿を開いてください。')
  const bases = script ? [script.split('/').slice(0,-1)] : []
  if (!relative) bases.push([])
  for (const base of bases) {
    for (const part of name.split('/')) {
      if (part === '..') {
        if (!base.length) throw Error('選択フォルダの外は直接ファイルを選んでください。')
        base.pop()
      } else if (part && part !== '.') base.push(part)
    }
    candidates.add(base.join('/').toLowerCase())
  }
  const matches = paths.filter(path => candidates.has(path.toLowerCase()))
  if (!matches.length) throw Error('選択フォルダに素材が見つかりません。')
  if (matches.length > 1) throw Error('候補が複数あります。一覧から選んでください。')
  return matches[0]
}

export function mediaType(name: string, size: number) {
  const ext = name.match(mediaPattern)?.[1].toLowerCase()
  if (!ext) throw Error('この形式はプレビューできません。')
  const type = ext === 'png' ? 'image/png' : ext.startsWith('jp') ? 'image/jpeg' :
    ext === 'mp3' ? 'audio/mpeg' : 'audio/' + ext
  const limit = type.startsWith('image/') ? 16 : 32
  if (!size || size > limit * 1024 * 1024) throw Error('空のファイル、または上限 ' + limit + ' MiB を超えています。')
  return type
}

// Check dimensions before handing compressed images to the browser decoder.
export function checkMedia(type: string, bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (at: number, value: string) =>
    [...value].every((c, i) => bytes[at + i] === c.charCodeAt(0))
  const dimensions = (width: number, height: number) => {
    if (!width || !height || Math.max(width,height) > 8192 || width * height > 16777216)
      throw Error('画像は一辺8192px、総画素数16777216までです。')
  }
  if (type === 'image/png' && bytes.length >= 33 && tag(0,'\x89PNG\r\n\x1a\n') &&
      view.getUint32(8) === 13 && tag(12,'IHDR')) {
    dimensions(view.getUint32(16), view.getUint32(20))
    return
  }
  if (type === 'image/jpeg' && tag(0,'\xff\xd8')) {
    let pos = 2
    while (pos + 4 <= bytes.length && bytes[pos++] === 255) {
      while (bytes[pos] === 255) pos++
      const marker = bytes[pos++]
      if (marker === 0xda || pos + 2 > bytes.length) break
      const length = view.getUint16(pos)
      if (length < 2 || pos + length > bytes.length) break
      if ([0xc0,0xc1,0xc2].includes(marker) && length >= 8) {
        dimensions(view.getUint16(pos + 5), view.getUint16(pos + 3))
        return
      }
      pos += length
    }
  }
  if (type === 'audio/wav' && tag(0,'RIFF') && tag(8,'WAVE')) return
  if (type === 'audio/ogg' && tag(0,'OggS')) return
  if (type === 'audio/mpeg' && (tag(0,'ID3') || (bytes[0] === 255 && (bytes[1] & 0xe0) === 0xe0))) return
  throw Error('ファイルの形式を確認してください。')
}
