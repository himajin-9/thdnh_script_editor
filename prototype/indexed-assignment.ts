import type {Binding, Index, Location, Note, SymbolEntry, Token} from './language.ts'

// #322 ScriptParser::compound_operation uses the same two-argument
// functions as a scalar assignment. The symbols are not API registrations.
export const indexedOps = new Map([
  ['+=', ['add','加算']], ['-=', ['subtract','減算']], ['*=', ['multiply','乗算']],
  ['/=', ['divide','除算']], ['%=', ['remainder','剰余']], ['^=', ['power','累乗']]
])
type Assignment = {head:Token, array:SymbolEntry, overload?:Location}
type Slot = {from:number, to:number, prefix?:string}
const boundary = (t?:Token)=>!t || [';','{','}'].includes(t.word)
const adjacent = (a:Token, b?:Token)=>a.path===b?.path && a.start+a.word.length===b.start

// A comma in f(x,y) or a slice inside a nested read does not turn the
// destination into a slice. Jump over balanced groups in the expanded stream.
function indexProblem(tokens:Token[], pairs:Map<number,number>, open:number, close:number) {
  if (close===open+1) return tokens[open]
  for (let j=open+1;j<close;j++) {
    const t = tokens[j]
    if (t.word===',' || t.word===';' ||
        (t.word==='.' && tokens[j+1].word==='.' && adjacent(t,tokens[j+1]))) return t
    j = pairs.get(j) ?? j
  }
}

// Look up declarations after collecting the entire scope, including forward
// declarations. Neither shared lexer tokens nor the reference index are edited.
export function indexedAssignments(tokens:Token[], pairs:Map<number,number>, root:string,
    generation:number|null, complete:boolean, notes:Note[], names:Map<Token,SymbolEntry>,
    binding:(scope:number,name:string,at:Token)=>Binding|null|undefined) {
  const assignments:Assignment[] = []
  const indexedSlots:Slot[] = []
  function warn(t:Token,code:string,message:string) {
    notes.push({path:t.path,line:t.line,start:t.start,length:t.physicalWidth ?? t.word.length,
      code:'index-assign.'+code,level:complete?'エラー':'警告',message})
  }
  if (generation) for (const [open,close] of pairs) {
    if (tokens[open].word!=='[') continue
    const base = tokens[open-1], op = tokens[close+1], next = tokens[close+2]
    const info = indexedOps.get(op?.word)
    const plain = op?.word==='=' && !(next?.word==='=' && adjacent(op,next))
    const postfix = (op?.word==='+' || op?.word==='-') && next?.word===op.word && adjacent(op,next)
    const prefix = op && indexedOps.has(op.word+'=') ? op.word : undefined
    const offer = generation===4 && tokens[close].path===root && (!op ||
      op.path===root && (boundary(op) || prefix && boundary(next)))
    if (!info && !plain && !postfix && !offer) continue

    if (postfix) {
      warn(op,'postfix','添字への ++・-- は使えません。世代 4 では += 1 または -= 1 を使えます。')
      continue
    }
    if (info && generation!==4) {
      warn(op,'generation',op.word+' で配列の要素を更新するには #ScriptVersion[4] と L-05 前半対応の本体が必要です。')
      continue
    }
    if (base?.word===']') {
      if (info || plain) warn(tokens[open],'multiple','多段の添字には書き込めません。代入先の添字は 1 段だけです。')
      continue
    }
    const problem = indexProblem(tokens,pairs,open,close)
    if (problem) {
      if (info || plain) warn(problem,'index','代入先の添字には式を 1 つ書きます。空欄・カンマ区切り・スライスは使えません。')
      continue
    }
    const array = names.get(base)
    if (array?.constant) continue // L-03 reports the read-only target.
    if (!array || array.parts || !['variable','unresolved'].includes(array.kind) || array.role!=='reference') {
      if (info) warn(base ?? tokens[open],'target','単添字複合代入の対象は変数です。関数や呼び出し結果、括弧で囲んだ式には書き込めません。')
      continue
    }
    if (!boundary(tokens[open-2])) {
      if (info) warn(op,'statement','単添字複合代入は独立した文として書きます。式の中では使えません。')
      continue
    }
    if (!info) {
      if (offer && complete) {
        const from = tokens[close].start+1
        indexedSlots.push({from,to:op?.start ?? Infinity})
        if (prefix) indexedSlots.push({from:op.start+1,to:op.start+1,prefix})
      }
      continue
    }
    const assignment:Assignment = {head:op,array}
    assignments.push(assignment)
    if (!next || [';', '}', ')', ']', ','].includes(next.word)) {
      warn(op,'operand',op.word+' の後に右辺の式が必要です。')
      continue
    }
    const [name] = info
    const local = binding(array.scope,name,op)
    if (!local || local.kind==='unresolved') continue
    if (local.kind!=='function' || local.arity===undefined) {
      warn(op,'binding',op.word+' に必要な関数 '+name+' と同名の変数・task・sub があります。')
    } else if (local.arity!==2) {
      warn(op,'arity',op.word+' に使う関数 '+name+' の引数は 2 個必要です。')
    } else assignment.overload = local
  }
  return {assignments,indexedSlots}
}

export function indexedAt(index:Index, offset:number) {
  return index.assignments.find(({head})=>head.path===index.root && offset>=head.start &&
    offset<head.start+(head.physicalWidth ?? head.word.length))
}

export function indexedCompletions(index:Index, offset:number) {
  const slot = index.indexedSlots.find(s=>s.from<=offset && offset<=s.to)
  if (!slot) return []
  const prefix = slot.prefix ?? ''
  return [...indexedOps].filter(([label])=>label.startsWith(prefix)).map(([label,[,detail]])=>
    ({label,detail,insertText:label.slice(prefix.length)+' '}))
}
