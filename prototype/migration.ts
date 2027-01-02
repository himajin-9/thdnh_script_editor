import { exportBytes, readSource, type Source, type ReadMode } from './document.ts'
import { registry, type Registration } from './generation-api.ts'
import { inspectVersion } from './script-version.cjs'
import type { Index, Location, SymbolEntry } from './language.ts'
import type { Input } from './export-core.ts'

type Edit = { start:number, from:string, to:string }
type Group = { item:Registration, uses:SymbolEntry[] }
type Choice = { version:boolean, utf8:boolean, names:Set<string> }
const reserved = new Set(['do','continue','const','enum'])

function at(index:Index, point:Location) {
  return (point.path===index.root ? '' : point.path+'　')+point.line+' 行　'
}

function checkIndex(index:Index) {
  const note = index.notes[0]
  if (note) throw Error(at(index,note)+note.message+'。「識別子」で確認してください。')
  if (!index.generation || !index.context) throw Error('原稿の種類を「識別子」で確認し、標準辞書を選んでください。')
  const unknown = index.entries.find(e=>e.kind==='unresolved')
  if (unknown) throw Error(at(index,unknown)+unknown.name+' の参照先を特定できません。')
}

// Use the root's actual bindings, never a spelling search. Only the 10-B
// registrations have both an original and a qualified name.
export function inspectMigration(index:Index) {
  checkIndex(index)
  const available = registry(4,index.context!).available
  const groups = new Map<string,Group>()
  const skipped = new Map<string,number>()
  const conflicts:string[] = []
  const skip = (reason:string)=>skipped.set(reason,(skipped.get(reason) ?? 0)+1)
  for (const [path,profile] of index.profiles) {
    if (index.generation===3 && path!==index.root && profile.declared!==null)
      conflicts.push(path+'　'+profile.line+' 行　子に世代 '+profile.declared+' の指定があります。')
  }
  for (const e of index.entries) {
    if (index.generation===3 && reserved.has(e.name) && e.role==='declaration')
      conflicts.push(at(index,e)+e.name+' は世代 4 の予約語です。先に自作の名前を変更してください。')
    const item = available.get(e.name)
    if (!item?.alias || item.original!==e.name) continue
    if (e.definition || !e.api || e.kind!==item.kind) { skip('同名の自作の宣言・参照'); continue }
    if (e.path!==index.root) { skip('include 先の参照'); continue }
    if (e.parts || e.physicalWidth || (item.entry
        ? e.role!=='call' || e.checkedArity!==item.entry.arguments.length
        : e.role!=='reference')) { skip('種類や引数を確認できない参照'); continue }
    if (!groups.has(e.name)) groups.set(e.name,{item,uses:[]})
    groups.get(e.name)!.uses.push(e)
  }
  return {groups,skipped,conflicts}
}

function directives(text:string, source:Source) {
  // The engine reads #ScriptEncoding on the first physical line only.
  const first = text.split('\n',1)[0]
  const encoding = /^[ \t]*#ScriptEncoding\[(CP932|UTF-8)\][ \t]*$/.exec(first)?.[1]
  const version = inspectVersion(text,(start,_,leading)=>{
    if (leading && /^#[ \t]*ScriptEncoding\b/.test(text.slice(start)) && (!encoding || start>=first.length))
      throw Error('#ScriptEncoding は先頭行の指定を確認してください。')
  })
  if (version.issues.length) throw Error(version.issues[0].message)
  if (encoding && !source.format.startsWith(encoding))
    throw Error('先頭行の #ScriptEncoding と開いた文字コードが異なります。読み直してください。')
  return {version,encoding,first}
}

// A BOM-less file can have two different, strictly valid decodings. The
// generation-4 engine requires an explicit choice for each such file.
export function ambiguousEncoding(source:Source) {
  if (source.detached || !['CP932','UTF-8'].includes(source.format)) return false
  try {
    return readSource(source.bytes,source.format==='CP932'?'UTF-8':'CP932').text!==source.text
  } catch { return false }
}

export async function checkChild(input:Input, mode:ReadMode) {
  if ('text' in input && (input.dirty || !input.bytes))
    throw Error('include 先に未保存の変更があります。保存状態を確認してください。')
  const source='file' in input ? readSource(new Uint8Array(await input.file.arrayBuffer()),mode)
    : readSource(input.bytes!,input.format==='CP932'?'CP932':'UTF-8')
  const text=source.text.replace(/\r\n?/g,'\n')
  if ('text' in input && input.text!==text) throw Error('include 先の表示内容とファイルが異なります。')
  if (!directives(text,source).encoding && ambiguousEncoding(source))
    throw Error('include 先の文字コードを特定できません。先頭行の指定または BOM を確認してください。')
}

function headers(text:string, source:Source, options:Choice, edits:Edit[]) {
  const {version,encoding,first}=directives(text,source)
  if (encoding==='CP932' && options.utf8) edits.push({start:first.indexOf('CP932'),from:'CP932',to:'UTF-8'})
  if (!options.version) return
  if (version.first) {
    const start = version.first.start
    const prefix = /^#[ \t]*ScriptVersion[ \t]*\[[ \t]*0*3/.exec(text.slice(start))
    if (!prefix || version.declared!==3) throw Error('世代 3 の指定を確認してください。')
    edits.push({start:start+prefix[0].length-1,from:'3',to:'4'})
  } else {
    const start = encoding ? first.length : 0
    edits.push({start,from:'',to:encoding ? '\n#ScriptVersion[4]' : '#ScriptVersion[4]\n'})
  }
}

// Produce both the preview and the exact bytes of the detached copy from the
// same edits. Offsets always refer to the original, LF-normalized model.
export function migrationPreview(index:Index, text:string, source:Source, options:Choice) {
  const {groups,conflicts} = inspectMigration(index)
  if (options.version && conflicts.length) throw Error(conflicts[0])
  if (index.generation!==4 && !options.version && options.names.size)
    throw Error('修飾名を使うには世代 4 への変更を選んでください。')
  const edits:Edit[] = []
  headers(text,source,options,edits)
  for (const name of options.names) {
    const group = groups.get(name)
    if (!group) throw Error('移行候補を再確認してください。')
    for (const {start} of group.uses) edits.push({start,from:name,to:group.item.alias!})
  }
  const format = options.utf8 ? 'UTF-8 BOM' : source.format
  if (!edits.length && source.format===format) throw Error('コピーに反映する変更を選んでください。')
  const parts:string[] = []
  let offset=0
  edits.sort((a,b)=>a.start-b.start)
  for (const {start,from,to} of edits) {
    if (start<offset || !text.startsWith(from,start)) throw Error('移行元の位置が変わりました。')
    parts.push(text.slice(offset,start),to)
    offset=start+from.length
  }
  const result = parts.join('')+text.slice(offset)
  if (result.length>250000) throw Error('コピーが解析上限の 25 万文字を超えます。')
  const bytes = exportBytes({...source,format,detached:true},result,false)
  const copy = readSource(bytes,format==='CP932'?'CP932':'UTF-8')
  if (copy.format!==format || copy.text.replace(/\r\n?/g,'\n')!==result)
    throw Error('コピーを同じ内容で読み戻せません。')
  const generation = options.version ? 4 : index.generation
  if (generation===4 && !directives(result,copy).encoding && ambiguousEncoding(copy))
    throw Error('本体が文字コードを特定できません。本文を確認し、UTF-8（BOM 付き）への変換を選んでください。')
  // Undo restores the old names and version, never an encoding declaration
  // that contradicts the copy's BOM.
  const initial = edits[0]?.from==='CP932' ? text.replace('CP932','UTF-8') : text
  return {copy,result,initial,edits,generation}
}

type Preview = ReturnType<typeof migrationPreview>

// An apparently local edit may change the binding of another token (including
// in an inherited child). Require every occurrence and definition to line up.
export function checkMigration(before:Index, after:Index, plan:Preview) {
  checkIndex(after)
  const changed = '移行後に名前の解決先または include の構成が変わります。コピーを中止しました。'
  if (after.root!==before.root || after.context!==before.context || after.generation!==plan.generation ||
      after.entries.length!==before.entries.length || JSON.stringify(after.edges)!==JSON.stringify(before.edges))
    throw Error(changed)
  const shifts:number[] = []
  let delta=0
  for (const e of plan.edits) shifts.push(delta+=e.to.length-e.from.length)
  const shift = (p:Location) => {
    if (p.path!==before.root) return p.start
    let lo=0, hi=plan.edits.length
    while (lo<hi) {
      const mid=(lo+hi)>>>1
      const e=plan.edits[mid]
      if (e.start+e.from.length<=p.start) lo=mid+1
      else hi=mid
    }
    return p.start+(shifts[lo-1] ?? 0)
  }
  const replacements = new Map(plan.edits.filter(e=>e.from).map(e=>[e.start,e.to]))
  for (const [i,old] of before.entries.entries()) {
    const next = after.entries[i]
    const name = old.path===before.root ? replacements.get(old.start) ?? old.name : old.name
    if (next.name!==name || old.path!==next.path || shift(old)!==next.start ||
        old.api!==next.api || old.kind!==next.kind || old.role!==next.role ||
        old.checkedArity!==next.checkedArity || old.definition?.path!==next.definition?.path ||
        (old.definition && shift(old.definition)!==next.definition?.start)) throw Error(at(before,old)+changed)
  }
}
