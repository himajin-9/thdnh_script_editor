// Offsets are zero-based UTF-16 code units in LF-normalized editor models.
export type Kind = 'function' | 'task' | 'variable' | 'builtin' | 'constant' | 'unresolved'
export type Location = { path: string, start: number, line: number }
export type SymbolEntry = Location & {
  name: string, kind: Kind, role: 'declaration' | 'call' | 'reference', scope: number,
  definition?: Location, openParen?: number
}
type Token = Location & { word: string, include?: string }
type Note = Location & { message: string, length?: number, level: 'エラー' | '警告' | '参考' }

function checkPairs(tokens: Token[], notes: Note[]) {
  const pairs = new Map([['(',')'],['[',']'],['{','}']])
  const stack: Token[] = []
  // Missing includes may contain the other half of a pair.
  const level = notes.length ? '警告' : 'エラー'
  for (const token of tokens) {
    if (pairs.has(token.word)) stack.push(token)
    else if ([')',']','}'].includes(token.word)) {
      const open = stack.pop()
      if (!open) notes.push({...token,level,message:'対応する開き括弧がありません　' + token.word})
      else if (pairs.get(open.word) !== token.word) {
        notes.push({...token,level,message:'括弧の組み合わせを確認してください　' + open.word + ' … ' + token.word +
          '（閉じ括弧は ' + pairs.get(open.word) + '）'})
      }
    }
  }
  for (const open of stack) {
    notes.push({...open,level:'警告',message:'閉じ括弧 ' + pairs.get(open.word) + ' がありません'})
  }
}
type Scope = { parent: number, symbols: Map<string, Location & { kind: Kind }> }
export type Catalog = { builtin: string[], constant: string[], arities?: Map<string,number|number[]> }

// Walk tokens once. Only a resolved builtin with a complete, balanced argument
// list is comparable with the selected dictionary. Ignore nested separators.
function checkArguments(tokens:Token[], entries:SymbolEntry[], arities:Map<string,number|number[]>, notes:Note[]) {
  const calls = new Map<string,SymbolEntry>()
  for (const entry of entries) {
    if (entry.role === 'call' && entry.kind === 'builtin') calls.set(entry.path + ':' + entry.start,entry)
  }
  type Frame = {close:string, call?:SymbolEntry, commas:number, value:boolean, valid:boolean}
  const stack:Frame[] = []
  const pairs = new Map([['(',')'],['[',']'],['{','}']])
  for (let i=0;i<tokens.length;i++) {
    const {word,path} = tokens[i]
    const top = stack.at(-1)
    const close = pairs.get(word)
    if (close) {
      const prev = tokens[i-1]
      const call = word === '(' && prev && prev.path === path ? calls.get(path + ':' + prev.start) : undefined
      stack.push({close,call,commas:0,value:false,valid:true})
    } else if (top && [')',']','}'].includes(word)) {
      stack.pop()
      const valid = top.valid && top.close === word && (!top.commas || top.value)
      const parent = stack.at(-1)
      if (parent) {
        parent.valid &&= valid
        parent.value = true
      }
      const call = top.call
      if (!valid || !call || call.path !== path) continue
      const expected = arities.get(call.name)
      const actual = top.value ? top.commas + 1 : 0
      if (expected !== undefined && !(Array.isArray(expected) ? expected.includes(actual) : actual===expected)) {
        const counts = Array.isArray(expected) ? expected.join(' / ') : expected
        notes.push({path,start:call.start,line:call.line,length:call.name.length,level:'警告',
          message:call.name + ' の引数　辞書 ' + counts + ' 個・原稿 ' + actual + ' 個'})
      }
    } else if (top && word === ',') {
      top.valid &&= top.value
      top.value = false
      top.commas++
    } else if (top) {
      if (word === ';') top.valid = false
      else top.value = true
    }
  }
}
const keywords = new Set(('alternative ascent break case descent else function if in let var local ' +
  'loop others real return sub task times while yield').split(' '))
const identifier = (word?: string) => !!word && /^[\p{L}_][\p{L}\p{Nd}_]*$/u.test(word) && !keywords.has(word)

// Keep source offsets intact. Leave a multiline opener for tokenize's normal
// block-comment handling, including diagnostics for an unfinished comment.
function headerLine(line:string) {
  let quote = '', first = 0
  const pieces:string[] = []
  for (let i=1;i<line.length;i++) {
    const ch = line[i]
    if (quote) {
      if (ch === '\\') i++
      else if (ch === quote) quote = ''
    } else if (ch === '"' || ch === "'") quote = ch
    else if (line.startsWith('//',i)) {
      pieces.push(line.slice(first,i))
      return {code:pieces.join(' '),length:line.length}
    } else if (line.startsWith('/*',i)) {
      pieces.push(line.slice(first,i))
      const end = line.indexOf('*/',i+2)
      if (end < 0) return {code:pieces.join(' '),length:i}
      first = end+2
      i = end+1
    }
  }
  pieces.push(line.slice(first))
  return {code:pieces.join(' '),length:line.length}
}

export function tokenize(path: string, text: string) {
  const tokens: Token[] = []
  const notes: Note[] = []
  const blocked: [number,number][] = []
  const pattern = /\/\/[^\n]*|\/\*|#[^\n]*|["']|\\(?:x[0-9a-fA-F]*|.)|[\p{L}_][\p{L}\p{Nd}_]*|\d+(?:\.\d+)?|[^\s]/gu
  let line = 1, cursor = 0
  for (let match; (match = pattern.exec(text));) {
    const word = match[0]
    const start = match.index
    while (cursor < start) if (text[cursor++] === '\n') line++
    const at = { path, start, line }
    if (word.startsWith('//')) {
      blocked.push([start,pattern.lastIndex])
      continue
    }
    if (word === '/*') {
      const end = text.indexOf('*/', start+2)
      blocked.push([start,end < 0 ? text.length : end+1])
      if (end < 0) {
        notes.push({...at, level:'警告', message:'ブロックコメントが未完です'})
        break
      }
      pattern.lastIndex = end + 2
      continue
    }
    if (word[0] === '#') {
      const {code,length} = headerLine(word)
      pattern.lastIndex = start+length
      blocked.push([start,pattern.lastIndex])
      if (/^#\s*include\b/.test(code)) {
        const include = /^#\s*include\s*"([^"]+)"\s*$/.exec(code)?.[1]
        if (include) tokens.push({...at, word:'#include', include})
        else notes.push({...at, level:'警告', message:'include の指定を確認してください'})
      }
      continue
    }
    if (word === '"' || word === "'") {
      let i = start+1
      while (i < text.length && text[i] !== word) i += text[i] === '\\' ? 2 : 1
      blocked.push([start,Math.min(i,text.length)])
      if (i >= text.length) {
        notes.push({...at, level:'警告', message:'引用符が閉じていません'})
        break
      }
      pattern.lastIndex = i+1
      tokens.push({...at, word:'<literal>'})
      continue
    }
    tokens.push({...at, word})
    if (tokens.length > 100000) throw Error('トークン数の上限を超えました')
  }
  return { tokens, notes, blocked }
}

// undefined = ordinary workspace. An empty prefix allows /script/... only.
export function includePath(from: string, raw: string, moduleRoot?: string) {
  let name = raw.replaceAll('\\','/')
  if (from.startsWith(':') || !name || name.startsWith('//')) return
  const relative = /^\.{1,2}\//.test(name)
  if (/^[a-z]:\//i.test(name)) {
    const base = moduleRoot?.replaceAll('\\','/').replace(/\/+$/, '/')
    if (!base || !/^[a-z]:\//i.test(base)) return
    const prefix = base.endsWith('/') ? base : base + '/'
    if (name.slice(0,prefix.length).toLowerCase() !== prefix.toLowerCase()) return
    name = name.slice(prefix.length)
  } else if (name.startsWith('/')) {
    if (moduleRoot === undefined) return
    name = name.slice(1)
  }
  if (!name || name.includes(':') || name.endsWith('/') || /(^|\/)\.{1,2}$/.test(name)) return
  const parts = relative ? from.split('/').slice(0,-1) : []
  for (const item of name.split('/')) {
    if (item === '..') {
      if (!parts.length) return
      parts.pop()
    } else if (item && item !== '.') parts.push(item)
  }
  return parts.join('/')
}

export async function analyze(root: string, read: (path: string) =>
  Promise<ReturnType<typeof tokenize> | undefined>, catalog: Catalog,
  resolve: (path: string) => string | undefined = path => path, moduleRoot?:string) {
  const tokens: Token[] = []
  const notes: Note[] = []
  let blocked: [number,number][] = []
  const visited = new Set<string>()
  const stack = new Set<string>()
  const edges: {from: string, to: string}[] = []
  async function expand(path: string, origin: Location) {
    if (stack.has(path)) {
      notes.push({...origin, level:'参考', message:'循環 include → ' + path})
      return
    }
    if (visited.has(path)) return
    if (visited.size >= 128 || stack.size >= 32) throw Error('include の上限を超えました')
    visited.add(path)
    const file = await read(path)
    if (!file) {
      notes.push({...origin, level:'警告', message:'読み込み不可・未選択 → ' + path})
      return
    }
    if (path === root) blocked = file.blocked
    stack.add(path)
    for (const note of file.notes) notes.push(note)
    for (const token of file.tokens) {
      if (token.include) {
        const candidate = includePath(path,token.include,moduleRoot)
        const to = candidate && resolve(candidate)
        if (to) {
          edges.push({from:path,to})
          await expand(to, token)
        } else notes.push({...token, level:'参考', message:candidate ? '同名のファイルがあります → ' + candidate : '選択範囲外の include'})
      } else {
        tokens.push(token)
        if (tokens.length > 100000) throw Error('解析対象が大きすぎます')
      }
    }
    stack.delete(path)
  }
  await expand(root, {path:root,start:0,line:1})
  const complete = !notes.length
  checkPairs(tokens,notes)
  const library = new Map<string, Kind>()
  for (const name of catalog.builtin) library.set(name, 'builtin')
  for (const name of catalog.constant) library.set(name, 'constant')
  const scopes: Scope[] = [{parent:-1, symbols:new Map()}]
  const occurrences: {token: Token, role: SymbolEntry['role'], scope: number, openParen?: number}[] = []
  const frames: [number,number][] = [[0,0]]
  const signatures = new Map<string,string[]>()
  const resultScopes = new Set<number>()
  let scope = 0
  const declare = (token: Token, kind: Kind, implicit = false) => {
    const symbols = scopes[scope].symbols
    if (symbols.has(token.word) || (!scope && library.has(token.word))) {
      notes.push({...token, level:'警告', message:'同名の宣言 → ' + token.word})
      kind = 'unresolved'
    }
    symbols.set(token.word, {path:token.path, start:token.start, line:token.line, kind})
    if (!implicit) occurrences.push({token, scope, role:'declaration'})
  }
  const bodies = new Map<number, { args: Token[], result?: Token }>()
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    const {word} = token
    const next = tokens[i+1]
    if (word === '{') {
      if (scopes.length > 10000) throw Error('ブロックが多すぎます')
      scopes.push({parent:scope, symbols:new Map()})
      scope = scopes.length-1
      const body = bodies.get(i)
      if (token.path === root) frames.push([token.start+1,scope])
      if (body?.result) resultScopes.add(scope)
      if (body?.result) declare({...body.result, word:'result'}, 'variable', true)
      for (const arg of body?.args ?? []) declare(arg, 'variable')
    } else if (word === '}') {
      if (scope) scope = scopes[scope].parent
      if (token.path === root) frames.push([token.start+1,scope])
    } else if (['function','task','sub','@'].includes(word) && identifier(next?.word)) {
      if (word !== '@') declare(next, word === 'task' ? 'task' : 'function')
      i++
      const args: Token[] = []
      if (tokens[i+1]?.word === '(') {
        i++
        while (i+1 < tokens.length) {
          if (['let','real','var'].includes(tokens[i+1]?.word)) i++
          if (!identifier(tokens[i+1]?.word)) break
          args.push(tokens[++i])
          if (tokens[i+1]?.word !== ',') break
          i++
        }
        if (tokens[i+1]?.word === ')') {
          i++
          signatures.set(next.path + ':' + next.start,args.map(a => a.word))
        }
      }
      if (tokens[i+1]?.word === '{') bodies.set(i+1, {args, result: word === 'function' ? next : undefined})
    } else if (['let','real','var'].includes(word) && identifier(next?.word)) {
      declare(next,'variable')
      i++
    } else if (identifier(word)) {
      occurrences.push({token,scope,openParen:next?.word === '(' ? next.start : undefined,role: next?.word === '(' ? 'call' : 'reference'})
    }
  }
  // Resolve after collecting declarations, including forward references in the same frame.
  const entries: SymbolEntry[] = occurrences.map(({token,scope,role,openParen}) => {
    const {word:name, path, start, line} = token
    let frame = scope
    let depth = 0
    while (frame >= 0 && depth++ < 256) {
      const found = scopes[frame].symbols.get(name)
      if (found) return {path,start,line,name,scope,role,openParen,kind:found.kind,
        definition:found.kind === 'unresolved' ? undefined : found}
      frame = scopes[frame].parent
    }
    return {path,start,line,name,scope,role,openParen,kind:frame < 0 ? library.get(name) ?? 'unresolved' : 'unresolved'}
  })
  if (complete && catalog.arities) checkArguments(tokens,entries,catalog.arities,notes)
  const punctuation = tokens.filter(t => t.path === root && '(),[];{}'.includes(t.word))
  return { root, entries, edges, notes, frames, signatures, blocked, resultScopes, punctuation, parents: scopes.map(s => s.parent) }
}
export type Index = Awaited<ReturnType<typeof analyze>>

export function inCode(index: Index, offset: number) {
  return !index.blocked.some(([start,end]) => start < offset && offset <= end)
}

export function visibleNames(index: Index, offset: number, catalog: Catalog) {
  const names = new Map<string, Kind>()
  if (!inCode(index,offset)) return names
  let scope = 0
  for (const [start,id] of index.frames) {
    if (start > offset) break
    scope = id
  }
  const chain = []
  for (let id = scope; id >= 0; id = index.parents[id]) chain.push(id)
  const declarations = new Map<number,SymbolEntry[]>()
  for (const entry of index.entries) {
    if (entry.role !== 'declaration') continue
    if (!declarations.has(entry.scope)) declarations.set(entry.scope,[])
    declarations.get(entry.scope)!.push(entry)
  }
  for (const name of catalog.builtin) names.set(name,'builtin')
  for (const name of catalog.constant) names.set(name,'constant')
  for (const id of chain.reverse()) {
    if (index.resultScopes.has(id)) names.set('result','variable')
    for (const entry of declarations.get(id) ?? []) {
      if (entry.kind === 'unresolved') names.delete(entry.name)
      else names.set(entry.name,entry.kind)
    }
  }
  return names
}

export function callAt(index: Index, offset: number) {
  if (!inCode(index,offset)) return
  let depth = 0, argument = 0
  for (let i = index.punctuation.length-1; i >= 0; i--) {
    const {word,start} = index.punctuation[i]
    if (start >= offset) continue
    if (';{}'.includes(word)) return
    if (word === ')' || word === ']') depth++
    else if (word === '(' || word === '[') {
      if (depth) { depth--; continue }
      if (word === '[') return
      const entry = index.entries.find(e => e.path === index.root && e.openParen === start)
      if (entry) return {entry,argument}
      return
    } else if (word === ',' && !depth) argument++
  }
}

// Search one expansion of the current root. Implicit "result" shares a source
// location with the owning function, so a location alone is not an identity.
export function referencesAt(index: Index, offset: number) {
  const target = index.entries.find(e => e.path === index.root &&
    e.start <= offset && offset <= e.start + e.name.length)
  if (!target || !inCode(index, offset)) return
  const definition = target.definition
  if (!definition && target.kind !== 'builtin' && target.kind !== 'constant') {
    return { target, entries: [] }
  }
  const entries = index.entries.filter(e => {
    if (e.name !== target.name || e.kind !== target.kind) return false
    if (!definition) return !e.definition
    return e.definition?.path === definition.path && e.definition.start === definition.start
  })
  return { target, entries }
}
