import { qualifiedOnly, qualifiedNames, type Context, registry } from './generation-api.ts'
import type { Token, Note, Index, SymbolEntry } from './language.ts'
import type { Generation } from './script-version.cjs'

// The lexer has already removed comments, strings and directives. Never join
// the two colons across skipped text or mutate the worker's cached tokens.
type Range = [number,number]
// A name spanning files has only a physical anchor in the first file.
// Never highlight, complete or format over an include directive.
export type Parts = [Range] | [Range,Range,Range]
export type Qualifier = {scope:string, from:number, to:number}
const span = (token:Token):Range => [token.start,token.start+(token.physicalWidth ?? token.word.length)]
const declaration = new Set(['let','real','var','function','sub','task','@'])
const statement = (word?:string)=>word===undefined || word==='{' || word==='}' || word===';'
const separator = (token?:Token)=>token?.word==='::' || token?.word===':'

export function qualify(input:Token[], root:string, generation:Generation|null, context:Context|undefined,
    identifier:(word?:string)=>boolean, notes:Note[]) {
  const tokens:Token[] = [], qualifiers:Qualifier[] = []
  const available = context && generation ? registry(generation,context).available : undefined
  for (let i=0;i<input.length;i++) {
    const first = input[i], prev = input[i-1], next = input[i+1]
    const warn = (code:string,message:string,level:Note['level']='エラー') => {
      notes.push({path:first.path,line:first.line,start:first.start,length:first.physicalWidth ?? first.word.length,
        code:'namespace.'+code,level,message})
    }
    if (statement(prev?.word) && ['import','namespace','using'].includes(first.word) && identifier(next?.word)) {
      warn('unsupported','利用者定義の名前空間、import、using は使えません。')
    }
    const across = generation===4 && next?.word==='::' &&
      qualifiedOnly.has(first.word+'::'+input[i+2]?.word)
    const prefix = identifier(first.word) && separator(next) && (first.path===next.path || across)
    if (!prefix && !separator(first)) { tokens.push(first); continue }

    const op = prefix ? next : first
    const right = input[i+(prefix ? 2 : 1)]
    const member = (right?.path===first.path || across) && identifier(right.word) ? right : undefined
    const valid = prefix && op.word==='::' && member && !separator(input[i+3])
    if (!valid || !member) {
      warn('syntax','修飾名は「名前空間::名前」の 2 識別子です。コロンは 2 個続けてください。')
      // Consume only the malformed chain. In particular, do not re-resolve
      // its tail as a local variable or as an unrelated unqualified builtin.
      if (prefix) i++
      const partial = prefix && op.word==='::' && !member && !separator(right)
      while (true) {
        if (identifier(input[i+1]?.word) && input[i+1].path===first.path) i++
        if (!separator(input[i+1]) || input[i+1].path!==first.path) break
        i++
      }
      if (first.path===root) {
        const end = input[i], next = input[i+1]
        const to = separator(end) ? (next?.path===root ? next.start : Infinity) : span(end)[1]
        qualifiers.push({scope:partial ? first.word : '',from:span(op)[1],to})
      }
      tokens.push({...first,word:'<invalid>'})
      continue
    }
    const split = across && (first.path!==op.path || first.path!==member.path ||
      first.physicalWidth || op.physicalWidth || member.physicalWidth)
    if (!split && first.path===root) qualifiers.push({scope:first.word,from:span(op)[1],to:span(member)[1]})
    i+=2
    const word = first.word+'::'+member.word
    const after = input[i+1]?.word
    const parts:Parts = split ? [span(first)] : [span(first),span(op),span(member)]
    const item = available?.get(word)
    if (generation===3) warn('generation',word+' は #ScriptVersion[4] で使えます。')
    // A const declaration has its own name diagnostic, including Math::Pi.
    else if (generation===4 && !(prev?.word==='const' && !identifier(prev.word))) {
      if (declaration.has(prev?.word)) warn('declaration','修飾名は宣言できません。')
      else if (!qualifiedNames.has(word)) warn('unknown','未登録の修飾名です。大文字・小文字と組み合わせを確認してください　'+word)
      else if (!item) warn('context',word+' の登録先と原稿の種類を確認してください。',context==='common'?'参考':'エラー')
      else if (item.kind==='constant' && (statement(prev?.word) || after==='(' || after==='=' && input[i+2]?.word!=='=' ||
          (after==='+' || after==='-') && after===input[i+2]?.word &&
            input[i+1].path===input[i+2].path && input[i+1].start+1===input[i+2].start)) {
        warn('constant',word+' は読み取り専用の定数です。値として使ってください。')
      } else if (item.kind==='builtin' && after!=='(') warn('function',word+' は関数です。引数が 0 個でも括弧が必要です。')
    }
    tokens.push({...first,word,parts})
  }
  return {tokens,qualifiers}
}

export function ranges(entry:SymbolEntry):Range[] {
  return entry.parts ?? [[entry.start,entry.start+(entry.physicalWidth ?? entry.name.length)]]
}

export function entryAt(index:Index,offset:number,caret=true) {
  return index.entries.find(e=>e.path===index.root && ranges(e).some(([from,to])=>
    offset>=from && (caret ? offset<=to : offset<to)))
}

export function matchesEntry(text:string,entry:SymbolEntry) {
  if (entry.physicalWidth) return text.startsWith(entry.name.slice(0,entry.physicalWidth)+'#',entry.start)
  if (!entry.parts) return text.startsWith(entry.name,entry.start)
  const [scope,member] = entry.name.split('::')
  return entry.parts.every(([from,to],i)=>text.slice(from,to)===[scope,'::',member][i])
}

export function memberAt(index:Index,offset:number) {
  return index.qualifiers.find(q=>q.from<=offset && offset<=q.to)
}

// Only ordinary horizontal spacing in a verified name is eligible for an
// explicit edit. Do not cross a line, a file or a comment.
export function spacingEdits(index:Index,text:string) {
  const edits:{from:number,to:number,before:string,after:string,line:number}[] = []
  if (index.generation!==4) return edits
  for (const entry of index.entries) {
    if (entry.path!==index.root || entry.parts?.length!==3 || entry.kind==='unresolved' || !matchesEntry(text,entry)) continue
    const [[from,a],[b,c],[d,to]] = entry.parts
    if (a===b && c===d || !/^[ \t]*$/.test(text.slice(a,b)) || !/^[ \t]*$/.test(text.slice(c,d))) continue
    edits.push({from,to,before:text.slice(from,to),after:entry.name,line:entry.line})
  }
  return edits
}
