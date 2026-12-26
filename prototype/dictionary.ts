// Engine v1 preserves unknown arity separately from a known empty parameter list.
export type Argument = string | {name:string, type?:string}
export type Entry = {
  name:string, arguments:Argument[], unknown?:boolean, description?:string, returns?:string,
  example?:string, table?:string, source?:string, line?:number
}
export type Dictionary = {format:1, revision:string, functions:Entry[], constants:string[], engine?:EngineDictionary}
export const limit = 1024 * 1024

export const labels = (entry: Entry) => entry.arguments.map(a =>
  typeof a === 'string' ? a : a.name + (a.type ? '（' + a.type + '）' : ''))

function check(condition:unknown, message:string): asserts condition {
  if (!condition) throw Error(message)
}
function fields(value:unknown, allowed:string[]) {
  check(value && typeof value === 'object' && !Array.isArray(value),'項目はオブジェクトで指定してください。')
  for (const key of Object.keys(value)) check(allowed.includes(key),'未知の項目　' + key.slice(0,60))
}
function label(value:unknown, key:string) {
  check(typeof value === 'string' && value.trim() && value.length <= 128 && !/[\x00-\x1f]/.test(value),
    key + ' は空白以外を含む128文字以内の1行で指定してください。')
}

type Registration = {name:string,table:string}
type EngineDictionary = {
  dictionaryVersion:1,commit:string|null,
  functions:(Registration & {argc:number|null,parameters:null,returns:null})[],
  constants:Registration[]
}

export function importDictionary(text:string, standard:Dictionary, filename:string, expected=''):Dictionary {
  check(new TextEncoder().encode(text).length <= limit,'辞書は1 MiB 以内です。')
  const data = JSON.parse(text)
  if (data?.dictionaryVersion === undefined) return parseDictionary(text,standard)
  return convertEngine(data,'試験用 '+filename,expected)
}

function convertEngine(data:EngineDictionary, fallback:string, expected:string):Dictionary {
  fields(data,['dictionaryVersion','commit','functions','constants'])
  check(data.dictionaryVersion===1,'本体辞書は dictionaryVersion 1 に対応しています。')
  check(data.commit===null || (typeof data.commit==='string' && /^[0-9a-f]{40}$/i.test(data.commit)),'生成元の commit が不正です。')
  const sha = data.commit?.toLowerCase()
  check(!expected || sha===expected,'本体と辞書のコミット ID が一致しません。')
  const revision = sha ?? fallback
  check(sha || revision.startsWith('試験用 '),'試験辞書の版が不正です。')
  label(revision,'版名')
  check(Array.isArray(data.functions) && Array.isArray(data.constants),'関数と定数の配列が必要です。')
  const size = data.functions.length+data.constants.length
  check(size>0 && size<=5000,'関数と定数の合計は1〜5000件です。')
  const seen = new Set<string>()
  function registration(row:Registration,kind:string) {
    label(row.name,'名前')
    label(row.table,'登録表')
    check(/^[\p{L}_][\p{L}\p{Nd}_]*$/u.test(row.name) ||
      (kind==='関数' && row.table==='operations' && row.name==='index!'),'名前が不正です。')
    const key = [kind,row.name,row.table].join('\n')
    check(!seen.has(key),'同一登録表に重複があります　'+row.name)
    seen.add(key)
  }
  const functions = data.functions.map(row=>{
    fields(row,['name','table','argc','parameters','returns'])
    registration(row,'関数')
    const n = row.argc
    check(n===null || (Number.isSafeInteger(n) && n>=0 && n<=64),'argc は0〜64または null です。')
    check(row.parameters===null && row.returns===null,'parameters と returns は null が必要です。')
    return {name:row.name,table:row.table,unknown:n===null,
      arguments:Array.from({length:n ?? 0},(_,i)=>'引数'+(i+1))}
  })
  for (const row of data.constants) {
    fields(row,['name','table'])
    registration(row,'定数')
  }
  return {format:1,revision,functions,constants:data.constants.map(row=>row.name),engine:data}
}

// Rebuild the projection from validated source data, including on restart.
export function snapshotDictionary(doc:Dictionary) {
  return doc.engine ? {engine:doc.engine,revision:doc.revision} : doc
}

export function dictionarySymbols(doc:Dictionary) {
  const groups = new Map<string,Entry[]>()
  for (const entry of doc.functions) {
    if (doc.engine && entry.table==='operations') continue
    const group = groups.get(entry.name) ?? []
    group.push(entry)
    groups.set(entry.name,group)
  }
  const arities = new Map<string,number|number[]>()
  for (const [name,group] of groups) {
    if (group.some(entry=>entry.unknown)) continue
    const counts = [...new Set(group.map(entry=>entry.arguments.length))].sort((a,b)=>a-b)
    arities.set(name,counts.length===1 ? counts[0] : counts)
  }
  return {groups,names:{builtin:[...groups.keys()],constant:[...new Set(doc.constants)],arities}}
}

function registrationChanges(before:Dictionary,after:Dictionary) {
  function index(doc:Dictionary) {
    const map = new Map<string,string>()
    const add = (kind:string,name:string,table:string|undefined,value:string)=>{
      map.set(kind+'　'+name+'　['+(table ?? '登録表不明')+']',value)
    }
    for (const e of doc.functions) add('関数',e.name,e.table,e.unknown ? '不明' : e.arguments.length+' 個')
    if (doc.engine) for (const c of doc.engine.constants) add('定数',c.name,c.table,'')
    else for (const name of doc.constants) add('定数',name,undefined,'')
    return map
  }
  const old = index(before), next = index(after)
  const lines:string[] = []
  for (const [key,value] of next) {
    if (!old.has(key)) lines.push('追加　'+key+(value ? '　引数 '+value : ''))
    else if (old.get(key)!==value) lines.push('変更　'+key+'　引数 '+old.get(key)+' → '+value)
  }
  for (const key of old.keys()) if (!next.has(key)) lines.push('削除　'+key)
  return lines
}

export function parseDictionary(text:string, standard:Dictionary):Dictionary {
  check(new TextEncoder().encode(text).length <= limit,'辞書は1 MiB 以内です。')
  const doc = JSON.parse(text) as Dictionary & {baseRevision?:string}
  fields(doc,['format','revision','functions','constants','baseRevision'])
  check(doc.format === 1,'辞書形式は format 1 に対応しています。')
  label(doc.revision,'revision')
  const patch = doc.baseRevision !== undefined
  if (patch) check(doc.baseRevision === standard.revision,'差分の基準が標準辞書の版と一致しません。')
  check(Array.isArray(doc.functions) && Array.isArray(doc.constants),'functions と constants は配列で指定してください。')
  const seen = new Set<string>()
  function identifier(name:string) {
    label(name,'名前')
    check(/^[\p{L}_][\p{L}\p{Nd}_]*$/u.test(name),'名前が不正です　' + name)
    check(!seen.has(name),'名前が重複しています　' + name)
    seen.add(name)
  }
  for (const entry of doc.functions) {
    fields(entry,['name','arguments','description','returns','example','table','source','line'])
    identifier(entry.name)
    check(Array.isArray(entry.arguments) && entry.arguments.length <= 64,entry.name + ' の arguments は64個以下の配列で指定してください。')
    for (const arg of entry.arguments) {
      if (typeof arg === 'string') label(arg,'引数名')
      else {
        fields(arg,['name','type'])
        label(arg.name,'引数名')
        if (arg.type !== undefined) label(arg.type,'型')
      }
    }
    for (const key of ['description','returns','example','table','source'] as const) {
      const value = entry[key]
      if (value !== undefined) check(typeof value === 'string' && value.length <= 4096, key + ' は4096文字以内の文字列です。')
    }
    if (entry.line !== undefined) check(Number.isSafeInteger(entry.line) && entry.line > 0,'出典行が不正です。')
  }
  doc.constants.forEach(identifier)
  const entries = new Map((patch ? standard.functions : []).map(e => [e.name,e]))
  for (const e of doc.functions) entries.set(e.name,e)
  const constants = new Set([...(patch ? standard.constants : []),...doc.constants])
  for (const name of constants) check(!entries.has(name),'関数と定数の名前が重複しています　' + name)
  check(entries.size + constants.size <= 5000 && entries.size + constants.size > 0,'関数と定数の合計は1〜5000件です。')
  const full:Dictionary = {format:1,revision:doc.revision,functions:[...entries.values()],constants:[...constants]}
  check(new TextEncoder().encode(JSON.stringify(full)).length <= limit,'展開後の辞書が1 MiB を超えます。')
  return full
}

export function changes(before:Dictionary,after:Dictionary) {
  if (before.engine || after.engine) return registrationChanges(before,after)
  const lines:string[] = []
  const index = (d:Dictionary) => new Map(d.functions.map(e => [e.name,e]))
  const old = index(before), next = index(after)
  const args = (e:Entry) => labels(e).join(', ')
  for (const [name,e] of next) {
    const prev = old.get(name)
    if (!prev) lines.push('追加　' + name + '(' + args(e) + ')')
    else if (JSON.stringify(prev.arguments) !== JSON.stringify(e.arguments))
      lines.push('変更　' + name + '　' + prev.arguments.length + ' → ' + e.arguments.length +
        ' 個\n　(' + args(prev) + ') → (' + args(e) + ')')
    else if (['description','returns','example','table','source','line'].some(k => prev[k as keyof Entry] !== e[k as keyof Entry]))
      lines.push('解説・出典変更　' + name)
  }
  for (const name of old.keys()) if (!next.has(name)) lines.push('削除　' + name)
  const a = new Set(before.constants), b = new Set(after.constants)
  for (const name of b) if (!a.has(name)) lines.push('定数追加　' + name)
  for (const name of a) if (!b.has(name)) lines.push('定数削除　' + name)
  return lines
}

// Storage keeps complete snapshots. Changes to the bundled dictionary must not
// silently alter a profile previously created from a patch.
export function restoreLibrary(saved:string|null, legacy:string|null, standard:Dictionary) {
  const profiles = new Map<string,Dictionary>()
  const links = new Map<string,string>()
  let active = ''
  if (saved !== null) {
    const data = JSON.parse(saved)
    check(Array.isArray(data?.profiles) && typeof data.active === 'string','辞書一覧の形式が不正です。')
    for (const item of data.profiles) {
      check(item?.baseRevision === undefined,'保存データは完全辞書に限ります。')
      let doc:Dictionary
      if (item?.engine !== undefined) {
        fields(item,['engine','revision'])
        label(item.revision,'版名')
        check(new TextEncoder().encode(JSON.stringify(item.engine)).length<=limit,'本体辞書が大きすぎます。')
        doc = convertEngine(item.engine,item.revision,'')
        check(doc.revision===item.revision,'保存した本体辞書の版が不正です。')
      } else doc = parseDictionary(JSON.stringify(item),standard)
      check(!profiles.has(doc.revision),'保存した版が重複しています。')
      profiles.set(doc.revision,doc)
    }
    if (data.links !== undefined) {
      check(Array.isArray(data.links),'本体の対応表が不正です。')
      for (const pair of data.links) {
        check(Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string' &&
          (pair[1] === '' || profiles.has(pair[1])),'本体の対応先が不正です。')
        const id = commitId(pair[0])
        check(!links.has(id),'本体の登録が重複しています。')
        links.set(id,pair[1])
      }
    }
    active = data.active
    check(!active || profiles.has(active),'選択した辞書がありません。')
  } else if (legacy !== null) {
    const doc = parseDictionary(legacy,standard)
    profiles.set(doc.revision,doc)
    active = doc.revision
  }
  return {profiles,active,links}
}

export function commitId(text:string) {
  const id = text.trim().toLowerCase()
  check(/^[0-9a-f]{40}$/.test(id),'source-commit.txt の40桁のコミット ID を確認してください。')
  return id
}

// Built-in matches are pinned to the exact registrations checked for each release.
const compatible = new Map([
  ['7ec15917c409658acbd88c1f2189709e313d2dac','7c70572c12a39257d123190404339c929cf39269'],
  ['9a8109433e9f6e92612ddcd9923bd69f537026c4','7c70572c12a39257d123190404339c929cf39269']
])
export function matchEngine(id:string, standard:Dictionary, profiles:Map<string,Dictionary>, links:Map<string,string>) {
  const linked = links.get(id)
  if (linked !== undefined) return {doc:linked === '' ? standard : profiles.get(linked),reason:'手動設定'}
  if (profiles.has(id)) return {doc:profiles.get(id),reason:'辞書の版名が一致'}
  if (id === standard.revision || compatible.get(id) === standard.revision)
    return {doc:standard,reason:'登録表を照合済み'}
  return {doc:undefined,reason:'対応する辞書がありません'}
}

// Accept the six-column, unquoted registration list emitted by ph3's API checker.
// This file does not inventory constants or describe the meaning of parameters.
export function fromCoverage(text:string, revision:string, base:Dictionary) {
  const lines = text.replace(/^\uFEFF/,'').trimEnd().split(/\r?\n/)
  check(lines.shift() === 'function,table,argc,sample_test,callback,source','coverage.csv の列が一致しません。')
  const old = new Map(base.functions.map(entry => [entry.name,entry]))
  const functions:Entry[] = []
  let retained = 0
  for (const [i,line] of lines.entries()) {
    const cols = line.split(',')
    const [name,table,count,test,callback,source] = cols
    check(cols.length === 6 && !line.includes('"') && cols.every(c=>c.trim()===c && c.length) &&
      /^(0|[1-9]\d?)$/.test(count) && Number(count) <= 64 && ['yes','no'].includes(test) &&
      callback.length <= 256 && source.endsWith('.cpp'), '登録表の ' + (i+2) + ' 行目が不正です。')
    if (table === 'operations') continue
    const prev = old.get(name)
    if (prev && prev.table === table && prev.source === source && prev.arguments.length === Number(count)) {
      functions.push(prev)
      retained++
    } else {
      functions.push({name,table,source,arguments:Array.from({length:Number(count)},(_,n)=>'引数'+(n+1))})
    }
    check(functions.length <= 5000,'登録表が大きすぎます。')
  }
  check(functions.length,'公開関数が見つかりません。')
  const doc = parseDictionary(JSON.stringify({format:1,revision,functions,constants:base.constants}),base)
  return {doc,retained}
}

// Build once each time the reference opens so edits and profile switches are reflected.
export function referenceIndex(doc: Dictionary) {
  const functions = doc.functions.map(entry => ({
    entry,table:entry.table,name:entry.name, arity:entry.unknown ? 'unknown' : entry.arguments.length,
    details:[...labels(entry),entry.description,entry.returns,entry.example,entry.table,entry.source]
      .filter(Boolean).join(' ').toLowerCase()
  }))
  const constants: {name:string,table?:string}[] = doc.engine?.constants ?? doc.constants.map(name=>({name}))
  return [...functions, ...constants.map(({name,table})=>({name,table,entry:undefined,arity:null,details:table?.toLowerCase() ?? ''}))]
}

export function searchRows(index: ReturnType<typeof referenceIndex>, query: string,
  kind: string, arity: string, namesOnly: boolean) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  const named: typeof index = [], other: typeof index = []
  for (const item of index) {
    if (kind === 'constant' && item.arity !== null) continue
    if (kind === 'function' && item.arity === null) continue
    if (kind !== 'constant' && arity !== '' && String(item.arity) !== arity) continue
    const name = item.name.toLowerCase()
    if (terms.every(term => name.includes(term))) named.push(item)
    else if (!namesOnly && terms.every(term => name.includes(term) || item.details.includes(term)))
      other.push(item)
  }
  return named.concat(other)
}

export function searchReference(...args:Parameters<typeof searchRows>) {
  return searchRows(...args).map(row=>row.name)
}
