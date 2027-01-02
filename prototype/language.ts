import {inspectVersion, resolveVersion, type Generation, type Profile} from './script-version.cjs'
import {headerContext, internalOperations, isMember, qualifiedScopes, qualifiedWords, registry, type Context} from './generation-api.ts'
import {qualify, entryAt, memberAt, type Parts} from './qualified.ts'
import {doWhile} from './do-while.ts'
import {declarations, resolveConstants, checkConstantUses, inInitializer, type Constant} from './constants.ts'
import {literals} from './constant-expression.ts'
import {indexedAssignments, indexedOps} from './indexed-assignment.ts'
import {checkContinue, loopBodies, recordSlot, type Continuation, type Slot} from './loop-continue.ts'

// Offsets are zero-based UTF-16 code units in LF-normalized editor models.
export type Kind = 'function' | 'task' | 'variable' | 'builtin' | 'constant' | 'unresolved'
export type Location = { path: string, start: number, line: number, physicalWidth?:number }
export type SymbolEntry = Location & {
  name: string, kind: Kind, role: 'declaration' | 'call' | 'reference', scope: number,
  definition?: Location, openParen?: number, parts?:Parts, api?:string, checkedArity?:number, constant?:Constant
}
export type Token = Location & { word: string, include?: string, parts?:Parts, character?:number }
export type Note = Location & { message: string, code?: string, length?: number, level: 'エラー' | '警告' | '参考' }

function checkPairs(tokens: Token[], notes: Note[]) {
  const pairs = new Map([['(',')'],['[',']'],['{','}']])
  const stack: number[] = []
  const matches = new Map<number,number>()
  // Missing includes may contain the other half of a pair.
  const level = notes.length ? '警告' : 'エラー'
  for (const [i,token] of tokens.entries()) {
    if (pairs.has(token.word)) stack.push(i)
    else if ([')',']','}'].includes(token.word)) {
      const at = stack.pop()
      if (at===undefined) notes.push({...token,level,message:'対応する開き括弧がありません　' + token.word})
      else if (pairs.get(tokens[at].word) === token.word) matches.set(at,i)
      else {
        const open = tokens[at]
        notes.push({...token,level,message:'括弧の組み合わせを確認してください　' + open.word + ' … ' + token.word +
          '（閉じ括弧は ' + pairs.get(open.word) + '）'})
      }
    }
  }
  for (const at of stack) {
    const open = tokens[at]
    notes.push({...open,level:'警告',message:'閉じ括弧 ' + pairs.get(open.word) + ' がありません'})
  }
  return matches
}
export type Binding = Location & {kind: Kind, arity?:number, constant?:Constant}
type Scope = { parent: number, loop?: Token, symbols: Map<string, Binding> }
export type Catalog = { builtin: string[], constant: string[], arities?: Map<string,number|number[]>, standard?:boolean }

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
      const target = word === '(' && prev ? calls.get(prev.path + ':' + prev.start) : undefined
      const call = target?.path===path || target?.parts?.length===1 ? target : undefined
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
      if (!valid || !call || call.path !== path && call.parts?.length!==1) continue
      const expected = arities.get(call.name)
      const actual = top.value ? top.commas + 1 : 0
      // A missing warning also covers incomplete lists. Only offer a migration
      // for a fully parsed call that matched the generation dictionary.
      if (call.api && actual === expected) call.checkedArity = actual
      if (expected !== undefined && !(Array.isArray(expected) ? expected.includes(actual) : actual===expected)) {
        const counts = Array.isArray(expected) ? expected.join(' / ') : expected
        notes.push({path:call.path,start:call.start,line:call.line,length:call.parts ? call.parts[0][1]-call.start : call.name.length,
          level:call.parts?'エラー':'警告',code:call.parts?'namespace.arity':undefined,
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
const baseIdentifier = (word?: string) => !!word && /^[\p{L}_][\p{L}\p{Nd}_]*$/u.test(word) && !keywords.has(word)

// #323 splices a child directly at '#'. Keep both real keywords and
// lookalikes (myconst, const2) whole, even with another adjacent include.
// Splicing also applies to the qualified-only names in #324–#326 and #333–#335.
const boundaryWords = ['const','enum',...qualifiedWords]
function identifierBoundary(left:string,right:string,next?:Token) {
  if (!baseIdentifier(left) || !/^[\p{L}\p{Nd}_]+$/u.test(right)) return false
  return !!next?.include && next.start===right.length || boundaryWords.some(word=>
    right===word || (left+right).startsWith(word))
}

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

const escapes = new Map([['\\0',0],['\\n',10],['\\r',13],['\\t',9]])
function characterEscape(word:string) {
  if (!word.startsWith('\\x')) return escapes.get(word)
  // Match #323 scanner::advance for bare \x escapes, including its
  // conditional precedence and the Windows wchar_t conversion.
  let n=0
  for (let i=2;i<word.length;i++) {
    const c=word.charCodeAt(i)
    n=(n || c>=97 ? c-97+10 : c>=65 ? c-65+10 : c-48)&0xffff
  }
  return n
}

function lex(path:string, text:string, parser:boolean) {
  const headers = new Map<number,boolean>()
  const leading = new Set<number>()
  const version = inspectVersion(text,(start,real,first)=>{
    headers.set(start,real)
    if (first) leading.add(start)
  })
  const tokens: Token[] = []
  const notes: Note[] = []
  const blocked: [number,number][] = []
  const contexts = new Set<Context>()
  let revisit = false
  const pattern = /\/\/[^\n]*|\/\*|#[^\n]*|["']|\\(?:x[0-9a-fA-F]*|.)|[\p{L}_][\p{L}\p{Nd}_]*|\d+(?:\.\d+)?|::|[-+*/%^]=|[^\s]/gu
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
      const kind = leading.has(start) && headerContext(code)
      if (kind) contexts.add(kind)
      const directive = headers.has(start) && /^#\s*include\b/.test(code)
      const legacy = headers.get(start) === false && /^#[ \t]*ScriptVersion/i.test(word)
      // A regular header ending in /* can hide code from the directive
      // reader. ScriptParser skips this header through EOL. Only includes
      // recorded by the original directive reader can become edges.
      const ordinary = length<word.length && !directive && headers.get(start)===false
      revisit ||= ordinary && !legacy
      pattern.lastIndex = start+(legacy || (parser && ordinary) ? word.length : length)
      blocked.push([start,pattern.lastIndex])
      if (directive) {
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
      const value = word==="'" ? text.slice(start+1,i).replace(/\\([\s\S])/g,'$1') : ''
      tokens.push({...at, word:'<literal>',...(value.length===1 && {character:value.charCodeAt(0)})})
      continue
    }
    const escape = word[0]==='\\' ? characterEscape(word) : undefined
    tokens.push({...at, word,...(escape!==undefined && {character:escape})})
    if (tokens.length > 100000) throw Error('トークン数の上限を超えました')
  }
  const context = contexts.size===1 ? [...contexts][0] : undefined
  return { tokens, notes, blocked, version, context, revisit }
}

export function tokenize(path:string, text:string) {
  const file = lex(path,text,false)
  // The same cached file can be read by roots of either generation and
  // by the exporter. Retain the old view even for these unusual headers.
  return {...file, parser:file.revisit ? lex(path,text,true) : undefined}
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
  resolve: (path: string) => string | undefined = path => path, moduleRoot?:string, requested?:Context,
  // Explicit earlier profiles keep the #318 / #321 / #322 controls reproducible.
  syntax:'L-01'|'L-02'|'L-05'|'L-03'='L-03') {
  const l03 = syntax==='L-03'
  const l05 = l03 || syntax==='L-05'
  const includedAt = new Map<string,number>()
  const expanded: Token[] = []
  let header:Context|undefined
  const notes: Note[] = []
  let blocked: [number,number][] = []
  const visited = new Set<string>()
  const stack = new Set<string>()
  const edges: {from: string, to: string}[] = []
  const profiles = new Map<string,Profile>()
  const diagnostics:Note[] = []
  async function expand(path: string, origin: Location, parent?:Generation|null, sign?:Token) {
    if (stack.has(path)) {
      notes.push({...origin, level:'参考', message:'循環 include → ' + path})
      return
    }
    if (visited.has(path)) return
    if (visited.size >= 128 || stack.size >= 32) throw Error('include の上限を超えました')
    visited.add(path)
    if (path!==root) includedAt.set(path,origin.path===root ? origin.start : includedAt.get(origin.path)!)
    const cached = await read(path)
    if (!cached) {
      notes.push({...origin, level:'警告', message:'読み込み不可・未選択 → ' + path})
      return
    }
    const {issues,...profile} = resolveVersion(cached.version,parent)
    const file = profile.effective===4 && cached.parser ? cached.parser : cached
    profiles.set(path,profile)
    for (const issue of issues) diagnostics.push({...issue,path})
    if (path === root) { blocked = file.blocked; header = file.context }
    stack.add(path)
    for (const note of file.notes) notes.push(note)
    let joinedEnd = -1
    for (const token of file.tokens) {
      if (token.include) {
        const candidate = includePath(path,token.include,moduleRoot)
        const to = candidate && resolve(candidate)
        if (to) {
          edges.push({from:path,to})
          // #322 substitutes the bytes at '#'. In a[i]+#include "./rhs"
          // the child's very first '=' can complete the parent's operator.
          const last = expanded.at(-1)
          const adjacent = token.start===0 ? sign :
            last && (last.path===path && last.start+last.word.length===token.start || token.start===joinedEnd) &&
            (l05 && expanded.at(-2)?.word===']' && indexedOps.has(last.word+'=') ||
             l03 && profile.effective===4 && (baseIdentifier(last.word) ||
               last.word===':' && qualifiedScopes.has(expanded.at(-2)?.word ?? ''))) ? last : undefined
          await expand(to, token, profile.effective, adjacent)
        } else notes.push({...token, level:'参考', message:candidate ? '同名のファイルがあります → ' + candidate : '選択範囲外の include'})
      } else if (sign && token.start===0 && token.word==='=' && indexedOps.has(sign.word+'=')) {
        // Keep the replacement local to this root. Highlight just the
        // operator's first physical character, never part of the directive.
        expanded[expanded.length-1] = {...sign,word:sign.word+'=',physicalWidth:1}
      } else if (sign?.word===':' && token.start===0 && token.word===':') {
        // A leading colon in the child can complete the scope separator.
        expanded[expanded.length-1] = {...sign,word:'::',physicalWidth:1}
      } else if (l03 && sign && token.start===0 && identifierBoundary(sign.word,token.word,file.tokens[1])) {
        joinedEnd=token.word.length
        expanded[expanded.length-1] = {...sign,word:sign.word+token.word,physicalWidth:sign.physicalWidth ?? sign.word.length}
      } else {
        expanded.push(token)
        if (expanded.length > 100000) throw Error('解析対象が大きすぎます')
      }
    }
    stack.delete(path)
  }
  await expand(root, {path:root,start:0,line:1})
  const generation = diagnostics.some(n=>n.level==='エラー') ? null : profiles.get(root)?.effective ?? null
  const complete = !notes.length && generation !== null
  // A header belongs to its root, not to a shared include. A manual v1
  // dictionary remains authoritative for its old-generation documents.
  const context = generation===4 ? header ?? requested ?? 'common' :
    generation===3 ? (header ? (catalog.standard ? header : undefined) : requested) : undefined
  const registered = generation && context ? registry(generation,context) : undefined
  const l02 = generation===4 && syntax!=='L-01'
  const constants = l03 && generation===4
  const identifier = (word?:string)=>!(generation===4 && word==='do' || l02 && word==='continue' ||
    constants && (word==='const' || word==='enum')) && baseIdentifier(word)
  const {tokens,qualifiers} = qualify(expanded,root,generation,context,identifier,notes)
  const pairs = checkPairs(tokens,notes)
  const declarationsInOrder = declarations(tokens,pairs,l03 ? generation : null,identifier,root,includedAt,complete,notes)
  const {braces,keywords:constantHeads,initializers,constantSlots}=declarationsInOrder
  const events = new Set<string>()
  const loops = generation===4 ? doWhile(tokens,pairs,complete,notes) : []
  const bodiesByLoop = l02 ? loopBodies(tokens,pairs) : undefined
  const continues:Continuation[] = []
  const continueSlots:Slot[] = []
  if (registered) catalog = registered.names
  else if (generation !== 3) catalog = {builtin:[],constant:[]}
  const library = new Map<string, Kind>()
  for (const name of catalog.builtin) if (registered || !name.includes(':')) library.set(name, 'builtin')
  for (const name of catalog.constant) if (registered || !name.includes(':')) library.set(name, 'constant')
  const scopes: Scope[] = [{parent:-1, symbols:new Map()}]
  const occurrences: {token: Token, role: SymbolEntry['role'], scope: number, openParen?: number}[] = []
  const frames: [number,number][] = [[0,0]]
  const signatures = new Map<string,string[]>()
  const resultScopes = new Set<number>()
  let scope = 0
  const location = ({path,start,line,physicalWidth}:Token):Location=>
    ({path,start,line,...(physicalWidth && {physicalWidth})})
  const declare = (token: Token, kind: Kind, implicit = false) => {
    const symbols = scopes[scope].symbols
    if (symbols.has(token.word) || (!scope && library.has(token.word))) {
      notes.push({...token, level:'警告', message:'同名の宣言 → ' + token.word})
      kind = 'unresolved'
    }
    const symbol:Binding = {...location(token),kind}
    symbols.set(token.word, symbol)
    if (!implicit) occurrences.push({token, scope, role:'declaration'})
    return symbol
  }
  const bodies = new Map<number, { args: Token[], result?: Token }>()
  // parse_block treats the loop counter as an argument. Inside the
  // loop it can hide an outer constant, but it isn't a constant itself.
  const counters = new Map<number,Token>()
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    const {word} = token
    const next = tokens[i+1]
    if (braces.has(i)) continue
    if (constants && (word==='ascent' || word==='descent') && next?.word==='(') {
      const close=pairs.get(i+1)
      if (close!==undefined) {
        const open=tokens[close+1]?.word==='loop' ? close+2 : close+1
        if (bodiesByLoop?.get(open)===token && identifier(tokens[i+2]?.word) && tokens[i+3]?.word==='in') {
          counters.set(open,tokens[i+2])
          i+=2
          continue
        }
      }
    }
    const d=declarationsInOrder.names.get(i)
    if (d) {
      d.scope=scope
      occurrences.push({token,scope,role:'declaration'})
      continue
    }
    if (scopes[scope].loop) recordSlot(continueSlots,root,tokens[i-1],token,next)
    if (l02 && word==='continue') {
      continues.push(checkContinue(tokens,i,scopes[scope].loop,complete,notes))
    } else if (word === '{') {
      if (scopes.length > 10000) throw Error('ブロックが多すぎます')
      const body = bodies.get(i)
      // Only ordinary blocks pass the surrounding loop into the child.
      const loop = body ? undefined : bodiesByLoop?.get(i) ?? scopes[scope].loop
      scopes.push({parent:scope, loop, symbols:new Map()})
      scope = scopes.length-1
      if (token.path === root) frames.push([token.start+1,scope])
      else if (constants) frames.push([includedAt.get(token.path)!+1,scope])
      const counter=counters.get(i)
      if (counter) declare(counter,'variable')
      if (body?.result) resultScopes.add(scope)
      if (body?.result) declare({...body.result, word:'result'}, 'variable', true)
      for (const arg of body?.args ?? []) declare(arg, 'variable')
    } else if (word === '}') {
      if (scope) scope = scopes[scope].parent
      if (token.path === root) frames.push([token.start+1,scope])
      else if (constants) frames.push([includedAt.get(token.path)!+1,scope])
    } else if (['function','task','sub','@'].includes(word) && identifier(next?.word)) {
      if (word==='@') events.add(scope+':'+next.word)
      const routine = word !== '@' ? declare(next, word === 'task' ? 'task' : 'function') : undefined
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
      if (tokens[i+1]?.word === '{') {
        if (routine && word==='function') routine.arity = args.length
        bodies.set(i+1, {args, result: word === 'function' ? next : undefined})
      }
    } else if (['let','real','var'].includes(word) && identifier(next?.word)) {
      declare(next,'variable')
      i++
    } else if (identifier(word) || token.parts) {
      const end = generation===3 && word==='do' && next?.word==='{' ? pairs.get(i+1) : undefined
      if (end!==undefined && tokens[end+1]?.word==='while') {
        notes.push({...token,length:2,code:'do-while.generation',level:'参考',
          message:'この世代の do は識別子です。do-while は世代 4 と L-01 対応本体で使えます。'})
      }
      const call = next?.word==='('
      // Parent and include offsets are independent, even for one call.
      occurrences.push({token,scope,openParen:call && next.path===token.path ? next.start : undefined,
        role:call ? 'call' : 'reference'})
    }
  }
  if (scopes[scope].loop) recordSlot(continueSlots,root,tokens.at(-1))
  // Resolve after collecting declarations, including forward references in the same frame.
  const order = new Map<Token,number>()
  if (declarationsInOrder.names.size) tokens.forEach((t,i)=>order.set(t,i))
  const binding = (frame:number, name:string, at:Token) => {
    let depth = 0
    while (frame >= 0 && depth++ < 256) {
      const found = scopes[frame].symbols.get(name)
      // Before a later local constant, an outer name is still in scope.
      if (found && (!found.constant || found.constant.order <= order.get(at)!)) return found
      frame = scopes[frame].parent
    }
    // A bounded search that did not reach the root cannot prove a builtin.
    return frame < 0 ? undefined : null
  }
  resolveConstants(declarationsInOrder.names,tokens,binding,({scope,name,info})=>{
    const frame=scopes[scope].symbols
    if (frame.has(name.word) || events.has(scope+':'+name.word) ||
        !scope && (library.has(name.word) || internalOperations.has(name.word))) return false
    frame.set(name.word,{...location(name),kind:'constant',constant:info})
    return true
  },complete,notes)
  const entries: SymbolEntry[] = occurrences.map(({token,scope,role,openParen}) => {
    const {word:name, path, start, line} = token
    const found = token.parts ? undefined : binding(scope,name,token)
    const declaration = declarationsInOrder.names.get(order.get(token)!)
    if (declaration && declaration.info!==found?.constant)
      return {...location(token),name,scope,role,openParen,kind:'unresolved'}
    if (found) return {...location(token),name,scope,role,openParen,kind:found.kind,
      ...(found.constant && {constant:found.constant}),
      definition:found.kind === 'unresolved' ? undefined : found}
    const kind = found===undefined ? library.get(name) ?? 'unresolved' : 'unresolved'
    if (generation && complete && kind==='unresolved' && role==='call' && isMember(name,generation)) {
      notes.push({path,start,line,length:name.length,code:'namespace.unqualified',level:'エラー',
        message:'この名前だけでは組み込み関数を呼び出せません　'+name})
    }
    const api = found===undefined && registered?.available.get(name)
    return {...location(token),name,scope,role,openParen,kind,
      ...(token.parts && {parts:token.parts}),...(api && {api:api.table+'/'+api.kind+'/'+api.original})}
  })
  if (complete && catalog.arities) checkArguments(tokens,entries,catalog.arities,notes)
  const byToken=new Map(occurrences.map(({token},i)=>[token,entries[i]]))
  if (constants) checkConstantUses(tokens,pairs,byToken,declarationsInOrder.names,complete,notes)
  const assignments = indexedAssignments(tokens,pairs,root,l05 ? generation : null,
    complete,notes,byToken,binding)
  const punctuation = tokens.filter(t => t.path === root && '(),[];{}'.includes(t.word))
  return { root, generation, header, context, qualifiers, profiles, entries, loops, continues, continueSlots, constantHeads, initializers, constantSlots, ...assignments, edges, notes:diagnostics.concat(notes), frames, signatures, blocked, resultScopes, punctuation, parents: scopes.map(s => s.parent) }
}
export type Index = Awaited<ReturnType<typeof analyze>>

export function inCode(index: Index, offset: number) {
  return !index.blocked.some(([start,end]) => start < offset && offset <= end)
}

export function visibleNames(index: Index, offset: number, catalog: Catalog) {
  const names = new Map<string, Kind>()
  if (!inCode(index,offset)) return names
  const pure = inInitializer(index,offset)
  const qualifier = memberAt(index,offset)
  if (qualifier) {
    if (index.generation===4 && index.context && qualifier.scope) {
      for (const [name,item] of registry(4,index.context).available) {
        if (name.startsWith(qualifier.scope+'::') && (!pure || literals.has(name))) names.set(name,item.kind)
      }
    }
    return names
  }
  let scope = 0
  for (const [start,id] of index.frames) {
    if (start > offset) break
    scope = id
  }
  const chain:number[] = []
  for (let id = scope; id >= 0; id = index.parents[id]) chain.push(id)
  const declarations = new Map<number,SymbolEntry[]>()
  for (const entry of index.entries) {
    if (entry.role !== 'declaration') continue
    if (!declarations.has(entry.scope)) declarations.set(entry.scope,[])
    declarations.get(entry.scope)!.push(entry)
  }
  if (index.context && index.generation) catalog = registry(index.generation,index.context).names
  if (index.generation === 3 || index.context) {
    for (const name of catalog.builtin) if (index.context || !name.includes(':')) names.set(name,'builtin')
    for (const name of catalog.constant) if (index.context || !name.includes(':')) names.set(name,'constant')
  }
  const local=new Set<string>()
  for (const id of chain.reverse()) {
    if (index.resultScopes.has(id)) names.set('result','variable')
    for (const entry of declarations.get(id) ?? []) {
      if (entry.constant && offset<entry.constant.start) continue
      if (entry.kind==='unresolved' || entry.constant && (!entry.constant.value || offset<entry.constant.ready))
        names.delete(entry.name)
      else {
        names.set(entry.name,entry.kind)
        if (entry.constant) local.add(entry.name)
      }
    }
  }
  if (pure) {
    for (const [name,kind] of names)
      if (kind!=='constant' || !literals.has(name) && !local.has(name)) names.delete(name)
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
  const target = entryAt(index,offset)
  if (!target || !inCode(index, offset)) return
  const definition = target.definition
  if (!definition && target.kind !== 'builtin' && target.kind !== 'constant') {
    return { target, entries: [] }
  }
  const entries = index.entries.filter(e => {
    if (target.api) return target.api===e.api
    if (e.name !== target.name || e.kind !== target.kind) return false
    if (!definition) return !e.definition
    return e.definition?.path === definition.path && e.definition.start === definition.start
  })
  return { target, entries }
}
