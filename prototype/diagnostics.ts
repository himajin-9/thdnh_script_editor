// #315 diagnostics 2. Log text is untrusted, including local/manual logs.
// Only the pinned registration tables accepted by ScriptParser::diagnostic_api
// supply names. Never consult a user-loaded dictionary or echo unknown strings.
import data from './generation-data.json' with {type:'json'}
import a01 from './generation-a01.json' with {type:'json'}
import a02 from './generation-a02.json' with {type:'json'}
import a03 from './generation-a03.json' with {type:'json'}
import b1 from './generation-b1.json' with {type:'json'}
import b2 from './generation-b2.json' with {type:'json'}
import b3 from './generation-b3.json' with {type:'json'}
const tables = new Set(['operations','commonFunction','stgFunction','stgPlayerFunction'])
const names = new Set(data.rows.filter(([table,,internal,,args]) =>
  tables.has(String(table)) && !internal && args!==null).map(row=>String(row[1])))
// #335 ScriptQualified.hpp lists these public names, including Attack::End and Task:: functions.
// Do not admit the member by itself, or extend this to arbitrary namespaces.
for (const entry of [...a01.entries,...a02.entries,...a03.entries,...b1.entries,...b2.entries,...b3.entries]) names.add(entry.qualifiedName)
const labels = new Map([
  ['name.undefined','未定義の参照'], ['name.qualified','修飾名の解決・形式・使い方を確認してください'],
  ['call.arity','引数の個数が一致しません'], ['type.mismatch','型が一致しません'],
  ['array.bounds','配列の範囲外です'], ['array.index','添字を整数に変換できません'],
  ['script.warning','原稿の警告'], ['script.io','入出力失敗'], ['script.compile','コンパイル失敗'],
  ['script.runtime','実行時失敗']
])
for (const id of ['invalid','unsupported','conflict','duplicate','legacy','include'])
  labels.set('version.'+id,'世代指定を確認してください')
for (const id of ['bom','invalid','conflict','ambiguous','directive','version'])
  labels.set('encoding.'+id,'文字コードを確認してください')

type Pair = [scalar:number,utf16:number]
export type Origin = {sourceId:string,line:number,start:Pair|null,end:Pair|null}
type Location = {sourceId:string|null,line:number|null}
type Diagnostic = Location & {
  severity:'warning'|'error',code:string,api:string|null,argument:number|null,
  column:number|null,utf16Column:number|null,endColumn:number|null,endUtf16Column:number|null,
  expected:string|number|null,actual:string|number|null,index:number|null,length:number|null,
  callers:Location[]|null,truncated:boolean|null
}
const fields = ['event','severity','code','sourceId','line','column','utf16Column','endColumn','endUtf16Column',
  'api','argument','expected','actual','index','length','callers','truncated']
const int = (n:unknown,min=1) => typeof n==='number' && Number.isInteger(n) && n>=min && n<=2147483647
const type = (s:unknown) => typeof s==='string' && /^(?:deep_array|(?:real|boolean|char|string)(?:\[\]){0,12})$/.test(s)
const location = (p:Location) => (p.sourceId===null || typeof p.sourceId==='string' && /^[a-f0-9]{64}$/.test(p.sourceId)) &&
  (p.line===null || int(p.line))
const exact = (v:object, keys:string[]) => Object.keys(v).length===keys.length && keys.every(k=>Object.hasOwn(v,k))

// JSON.parse keeps only the last duplicate. Count keys outside strings, also
// for escaped key names and caller frames. The contract has only integers.
function keyCount(line:string) {
  let keys=0, quoted=false, escaped=false, previous=''
  for (const c of line) {
    if (escaped) escaped=false
    else if (quoted && c==='\\') escaped=true
    else if (c==='"') quoted=!quoted
    else if (!quoted && c===':') keys++
    else if (!quoted && (c==='.' || c==='E' || c==='e' && /\d/.test(previous))) throw Error()
    previous=c
  }
  return keys
}

function validate(d:Diagnostic) {
  if (!exact(d,fields) || !location(d) || (d.severity!=='error' && d.severity!=='warning') ||
      typeof d.code!=='string' || !d.code ||
      (d.api!==null && !names.has(d.api)) ||
      [d.column,d.utf16Column,d.endColumn,d.endUtf16Column,d.argument].some(v=>v!==null && !int(v))) throw Error()
  if (d.callers===null ? d.truncated!==null :
      !Array.isArray(d.callers) || d.callers.length>8 || typeof d.truncated!=='boolean' ||
      !d.callers.every(c=>exact(c,['sourceId','line']) && location(c))) throw Error()
  if (!labels.has(d.code)) {
    // Unknown codes can still carry well-typed counts or types. Suppress the
    // details instead of reinterpreting them using a known failure's schema.
    if (d.index!==null || d.length!==null ||
        [d.expected,d.actual].some(v=>v!==null && !int(v,0) && !type(v))) throw Error()
    return
  }
  const arity = d.code==='call.arity', bounds = d.code==='array.bounds'
  for (const value of [d.expected,d.actual]) {
    if (value!==null && !(arity ? int(value,0) : d.code==='type.mismatch' && type(value))) throw Error()
  }
  if (arity && typeof d.expected==='number' && typeof d.actual==='number' &&
      (d.expected===d.actual || d.argument!==null && d.argument!==1+Math.min(d.expected,d.actual))) throw Error()
  if (d.argument!==null && !arity && d.code!=='type.mismatch') throw Error()
  if ((d.index!==null && !(bounds && int(d.index,-2147483648))) ||
      (d.length!==null && !(bounds && int(d.length,0))) ||
      (d.index!==null && d.length!==null && d.index>=0 && d.index<d.length)) throw Error()
}

export function validateEvent(line:string, e:ReturnType<typeof JSON.parse>) {
  let keys:string[]
  switch (e.event) {
    case 'start':
      if (e.logVersion!==2 || e.columnUnit!=='unicodeScalar' || e.indexBase!==1) throw Error()
      keys=['event','logVersion','columnUnit','indexBase']
      break
    case 'ready': keys=['event']; break
    case 'exit': keys=['event','exitCode']; break
    case 'diagnostic': validate(e); keys=fields; break
    default: throw Error()
  }
  if (!exact(e,keys) || keys.length+2*(e.callers?.length ?? 0)!==keyCount(line)) throw Error()
}

function pair(scalar:number|null,utf16:number|null):Pair|null {
  return scalar===null || utf16===null ? null : [scalar,utf16]
}

function row(prefix:string,{sourceId,line}:Location,start:Pair|null=null,end:Pair|null=null) {
  const where = (sourceId ? '' : '元ファイル不明　')+(line ? line+' 行' : '行不明')
  const columns = line && start ? '　列 '+start[0]+'（UTF-16 '+start[1]+'）' : ''
  const position = sourceId && line ? {sourceId,line,start,end} : undefined
  return {text:prefix+where+columns,position}
}

export function diagnosticRows(d:Diagnostic) {
  const label = labels.get(d.code)
  const details = [d.severity==='warning' ? '警告' : 'エラー',label ? label+'（'+d.code+'）' : '未分類']
  if (label) {
    if (d.api!==null) details.push('API '+d.api)
    if (d.argument!==null) details.push('第 '+d.argument+' 引数')
    if (d.expected!==null) details.push('期待 '+d.expected)
    if (d.actual!==null) details.push('実際 '+d.actual)
    if (d.index!==null) details.push('添字 '+d.index)
    if (d.length!==null) details.push('配列長 '+d.length)
  }
  if (d.callers!==null) details.push('呼出元 '+d.callers.length+' 件'+(d.truncated?'（以降は未取得）':''))
  // The engine can identify the first bad byte without accepting the
  // source. Show its reported location, but do not offer a speculative jump.
  const diagnostic = row(details.join('　')+'\n',d,pair(d.column,d.utf16Column),pair(d.endColumn,d.endUtf16Column))
  if (d.code.startsWith('encoding.')) diagnostic.position = undefined
  return [diagnostic,
    ...(d.callers ?? []).map((frame,i)=>row('　呼出元 '+(i+1)+'　',frame))]
}

// One-based Unicode scalar and UTF-16 columns must round-trip on the actual
// source line. Count tabs and combining marks literally. End is exclusive.
export function columnOn(line:string,[scalar,utf16]:Pair) {
  if (!int(scalar) || !int(utf16) || utf16>line.length+1) return
  let units=1, count=1
  for (const ch of line) {
    if (count===scalar) break
    if (ch.length===1 && /[\ud800-\udfff]/.test(ch)) return
    units+=ch.length
    count++
  }
  if (units===utf16 && count===scalar) return units
}

export function rangeOn(line:string,{start,end}:Pick<Origin,'start'|'end'>) {
  if (!start) return
  const from = columnOn(line,start)
  const to = end ? columnOn(line,end) : from
  if (from && to && (!end || to>from)) return {from,to}
}
