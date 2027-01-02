import { tokenize, includePath } from './language.ts'
import { resolveVersion, type Generation, type Profile } from './script-version.cjs'
import { type ReadMode, readSource, type Format, type Source } from './document.ts'

export type ExportMode = 'expand' | 'files'
export type ExportSettings = {
  moduleRoot?:string, root:string, paths:string[], mode:ExportMode, encoding:ReadMode, dictionary:string
}
export type Input = {
  file:File
} | {
  text:string, bytes?:Uint8Array, version:number, dirty:boolean, format:Format, newline:Source['newline']
}
export const limits = {file:4*1024**2, total:16*1024**2, count:256, depth:32, directives:4096, lines:300000}
const encoder = new TextEncoder()
const json = (value:unknown) => JSON.stringify(value).replace(/[\u0085\u2028\u2029]/g,
  c => '\\u' + c.charCodeAt(0).toString(16).padStart(4,'0'))

async function sha(bytes:Uint8Array) {
  const digest = await crypto.subtle.digest('SHA-256',new Uint8Array(bytes))
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('')
}

type FileInfo = {
  profile:Profile
  id:string, path:string, format:Format, newline:Source['newline'], dirty:boolean,
  modelVersion:number|null, bytes:number, rawSHA256:string|null, textSHA256:string
}
type Issue = {from:string, line:number, target:string|null, reason:string}
type Range = {id:string, first:number, last:number, outputFirst:number, outputLast:number}
type Part = {info:FileInfo, lines:string[]}

async function snapshot(input:Input, id:string, path:string, encoding:ExportSettings['encoding']) {
  let raw:Uint8Array|undefined, source:Source|Extract<Input,{text:string}>
  if ('file' in input) {
    if (input.file.size > limits.file) throw Error('個別容量上限 4 MiB')
    try { raw = new Uint8Array(await input.file.arrayBuffer()) }
    catch { throw Error('ファイル読込失敗。フォルダを再選択してください') }
    try { source = readSource(raw,encoding) }
    catch { throw Error('文字コードまたは形式不明。ANSI・UTF-8 で読めなければ UTF-16LE BOM 付きのコピーに変換してください') }
  } else {
    source = input
    raw = input.bytes
  }
  const text = source.text.replace(/\r\n?/g,'\n')
  if (/[\0\uD800-\uDFFF]/u.test(text)) throw Error('NUL または不正な文字')
  const bytes = encoder.encode(text)
  if (bytes.length > limits.file || (raw && raw.length > limits.file)) throw Error('個別容量上限 4 MiB')
  const info = {
    id,path,format:source.format,newline:source.newline,
    dirty:'dirty' in input && input.dirty, modelVersion:'version' in input ? input.version : null,
    bytes:bytes.length, rawSHA256:raw ? await sha(raw) : null, textSHA256:await sha(bytes)
  }
  let ambiguous = false
  if (raw && (source.format === 'UTF-8' || source.format === 'CP932')) {
    try {
      const other = readSource(raw,source.format === 'UTF-8' ? 'CP932' : 'UTF-8')
      ambiguous = other.text !== readSource(raw,source.format).text
    } catch { /* only one strict decoding succeeded */ }
  }
  return {info,text,ambiguous}
}

// Read capabilities are supplied by the caller. Never pass an include operand to filesystem APIs.
export async function buildExport(settings:ExportSettings, read:(path:string)=>Promise<Input>) {
  const {root,mode,encoding} = settings
  const paths = new Map<string,string|null>()
  for (const path of settings.paths) {
    const key = path.toLowerCase()
    paths.set(key,paths.has(key) ? null : path)
  }
  const parts = new Map<string,Part>()
  const stack = new Set<string>()
  const failed = new Map<string,string>()
  const unresolved:Issue[] = [], omitted:Issue[] = [], warnings:string[] = []
  const ranges:Range[] = []
  const body:string[] = []
  let total = 0, lines = 0, directives = 0
  function emit(part:Part, first:number, last:number) {
    if (last < first) return
    const id = part.info.id
    const outputFirst = body.length + 1
    for (let n=first;n<=last;n++) body.push(id + ':' + n + '| ' + part.lines[n-1])
    ranges.push({id,first,last,outputFirst,outputLast:body.length})
  }
  const marker = (kind:string, info:FileInfo) => body.push('@@' + kind + ' ' + info.id + ' ' + json(info.path))
  async function visit(path:string, parent?:Generation|null) {
    if (parts.size + failed.size >= limits.count || stack.size >= limits.depth) throw Error('ファイル数または深さの上限')
    if (path.split('/').some(piece => !piece || piece === '.' || piece === '..' || /[\\:\x00-\x1f]/.test(piece)))
      throw Error('相対パスを確認してください')
    let input:Input
    try { input = await read(path) } catch { throw Error('読込不可。原稿やフォルダを再選択してください') }
    const id = 'F' + (parts.size+1)
    const {info:source,text,ambiguous} = await snapshot(input,id,path,encoding)
    if (total + source.bytes > limits.total) throw Error('総容量上限 16 MiB')
    const count = 1 + (text.match(/\n/g)?.length ?? 0)
    if (lines + count > limits.lines) throw Error('総行数上限 30万行')
    if (text.length > 250000) throw Error('字句解析上限 25万文字')
    const parsed = tokenize(path,text)
    const {issues,...profile} = resolveVersion(parsed.version,parent)
    const info = {...source,profile}
    const includes = parsed.tokens.filter(t => t.include)
    const added = includes.length + parsed.notes.length + issues.length
    if (directives + added > limits.directives) throw Error('指示数上限 4096件')
    directives += added
    lines += count
    total += info.bytes
    const part = {info,lines:text.split('\n')}
    parts.set(path,part)
    stack.add(path)
    if (ambiguous) warnings.push(id + ' は複数の文字コードで読めます。採用 ' + info.format)
    for (const issue of issues) {
      const reason = issue.code+' '+issue.message
      if (issue.level==='警告') warnings.push(id+':'+issue.line+' '+reason)
      else unresolved.push({from:id,line:issue.line,target:null,reason})
    }
    for (const note of parsed.notes) unresolved.push({from:id,line:note.line,target:null,reason:note.message})
    let next = 1
    if (mode === 'expand') marker('BEGIN',info)
    for (const token of includes) {
      const line = token.line
      if (mode === 'expand') {
        // Retain the original directive as a numbered reference line, including any trailing comment.
        emit(part,next,line)
        next = line+1
      }
      const candidate = includePath(path,token.include!,settings.moduleRoot)
      const target = candidate && paths.get(candidate.toLowerCase())
      const item = {from:id,line,target:candidate || null}
      let reason = ''
      if (!candidate) reason = '選択範囲外または無効なパス'
      else if (target === null) reason = '大小文字が異なる同名候補'
      else if (!target) reason = '未検出または許可対象外'
      else if (parts.has(target)) {
        reason = stack.has(target) ? '循環' : '重複'
        omitted.push({...item,target,reason})
      } else if (failed.has(target)) reason = failed.get(target)!
      else {
        try { await visit(target,profile.effective) }
        catch (error) {
          reason = error instanceof Error ? error.message : '読み込み失敗'
          if (stack.size < limits.depth && failed.size < limits.count) failed.set(target,reason)
        }
      }
      if (reason && !(target && parts.has(target))) unresolved.push({...item,reason})
      if (mode === 'expand') {
        if (reason) body.push('@@SKIP ' + id + ':' + line + ' ' + json(reason))
        body.push('@@RESUME ' + id + ':' + next)
      }
    }
    if (mode === 'expand') {
      emit(part,next,count)
      marker('END',info)
    }
    stack.delete(path)
  }
  try { await visit(root) } catch (error) { throw Error('ルートを出力できません。' + String(error)) }
  if (mode === 'files') for (const part of parts.values()) {
    marker('BEGIN',part.info)
    emit(part,1,part.lines.length)
    marker('END',part.info)
  }
  const files = [...parts.values()].map(p=>p.info)
  const header = [
    'PH3-AI/1 解析専用・実行不可 ' + (unresolved.length ? '不完全 / INCOMPLETE' : '完全 / COMPLETE'),
    'root=' + json(root) + ' mode=' + mode + ' engine=unknown dictionary=' +
      (files.every(f=>f.profile.effective===3) && /^[0-9a-f]{40}$/i.test(settings.dictionary) ? settings.dictionary : 'unknown'),
    'UTF-8 BOMなし / LF / F番号:元行| 本文 / @@ は境界。展開時の include 行は参照用。',
    'files=' + json(files.map(f=>[f.id,f.path])),
    'omitted=' + json(omitted), 'unresolved=' + json(unresolved), 'warnings=' + json(warnings)
  ]
  for (const range of ranges) {
    range.outputFirst += header.length
    range.outputLast += header.length
  }
  const payload = [...header,...body].join('\n')+'\n'
  const manifest = {version:1,files,ranges,payloadSHA256:await sha(encoder.encode(payload))}
  const text = payload + '@@MANIFEST\n' + json(manifest) + '\n@@END-MANIFEST\n'
  const bytes = encoder.encode(text)
  if (bytes.length > limits.total) throw Error('境界・対応表を含む出力が16 MiBを超えます。')
  return {text,size:bytes.length,sha256:await sha(bytes),files,omitted,unresolved,warnings,ranges}
}
export type ExportResult = Awaited<ReturnType<typeof buildExport>>
