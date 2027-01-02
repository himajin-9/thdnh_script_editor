import type {Binding, Index, Note, SymbolEntry, Token} from './language.ts'
import {fold, literals, operator, type Scalar} from './constant-expression.ts'
import {compare,real} from './constant-real.ts'
import {indexedOps} from './indexed-assignment.ts'

export type Constant = {
  form:'const'|'enum'
  order:number // index in the expanded stream
  start:number // visibility boundaries in the physical root
  ready:number
  value?:Scalar
}
type Declaration = {
  name:Token, head:Token, info:Constant, scope:number, from:number, to:number
}
type BindingAt = (scope:number,name:string,at:Token)=>Binding|null|undefined
type Range = [number,number]
const boundary = (w?:string)=>!w || w===';' || w==='{' || w==='}'
const reserved = (w?:string)=>w==='const' || w==='enum'
const issue = (notes:Note[],complete:boolean)=>(t:Token,code:string,message:string)=>{
  notes.push({path:t.path,line:t.line,start:t.start,length:t.physicalWidth ?? t.word.length,
    level:complete && code!=='depth'?'エラー':'警告',code:'constant.'+code,message})
}

// Collect names without treating enum braces as a lexical scope. Resolution
// waits until all variables, parameters and forward routines have been seen.
export function declarations(tokens:Token[], pairs:Map<number,number>, generation:number|null,
    identifier:(w?:string)=>boolean, root:string, includedAt:Map<string,number>,
    complete:boolean, notes:Note[]) {
  const names = new Map<number,Declaration>()
  const braces = new Set<number>(), keywords:Token[] = []
  const initializers:Range[] = []
  const constantSlots:Range[]=[]
  const warn = issue(notes,complete)
  const at = (t?:Token)=>!t ? Infinity : t.path===root ? t.start : includedAt.get(t.path) ?? Infinity
  const after = (t:Token)=>at(t)+(t.path===root ? t.physicalWidth ?? t.word.length : 1)
  if (generation) for (let i=0;i<tokens.length;i++) {
    const head=tokens[i]
    const form=head.word
    if (generation===4 && !braces.has(i-1) && boundary(tokens[i-1]?.word)) {
      const prev=tokens[i-1]
      constantSlots.push([prev ? after(prev) : 0,at(head)])
    }
    if (form!=='const' && form!=='enum') continue
    const start = boundary(tokens[i-1]?.word)
    const next=tokens[i+1]?.word
    if (generation===3) {
      if (start && (form==='const' ? identifier(next) : next==='{'))
        warn(head,'generation',form+' の宣言には #ScriptVersion[4] と L-03 対応の本体が必要です。')
      continue
    }
    keywords.push(head)
    if (reserved(tokens[i-1]?.word)) continue
    if (!start || braces.has(i-1) || reserved(next)) {
      warn(head,'reserved','世代 4 の '+form+' は予約語です。定数の宣言に使ってください。')
      continue
    }
    let j=i+1
    if (form==='enum') {
      if (next!=='{') {
        warn(head,'enum','enum は無名です。enum { Off, On }; の形で書いてください。')
        continue
      }
      const close=pairs.get(j)
      braces.add(j)
      if (close!==undefined) {
        braces.add(close)
        if (![';', '}', undefined].includes(tokens[close+1]?.word))
          warn(tokens[close],'separator','列挙の後を ; で区切ってください。')
      }
      j++
    }
    // Each initializer ends at its comma, a statement boundary or EOF.
    for (;;) {
      const name=tokens[j]
      if (!name || !identifier(name.word) || name.parts) {
        warn(name ?? head,'name','定数名が必要です。無名列挙には 1 項目以上を並べ、最後のコンマは省きます。')
        break
      }
      const order=j++
      const equals = operator(tokens,j)==='=' ? tokens[j++] : undefined
      const from=j
      if (equals) {
        while (j<tokens.length && !boundary(tokens[j].word) && tokens[j].word!==',') {
          const close = pairs.get(j)
          j = (close ?? j)+1
        }
        initializers.push([after(equals),at(tokens[j])])
      } else if (form==='const') {
        warn(name,'initializer','const の定数名の後に = と初期値が必要です。')
        break
      }
      const end = tokens[j]
      const info:Constant = {form,order,start:at(name),ready:end ? after(end) : Infinity}
      names.set(order,{name,head,scope:0,info,from,to:j})
      if (form==='const') {
        if (end && ![';', '}'].includes(end.word))
          warn(end,'separator','定数宣言の後を ; で区切ってください。')
        break
      }
      if (end?.word!==',') {
        if (end?.word!=='}') warn(end ?? name,'separator','列挙子の後に , または } が必要です。')
        break
      }
      j++
    }
  }
  const last=tokens.at(-1)
  if (generation===4 && boundary(last?.word) && !braces.has(tokens.length-1))
    constantSlots.push([last ? after(last) : 0,Infinity])
  return {names,braces,keywords,initializers,constantSlots}
}

export function resolveConstants(decls:Map<number,Declaration>, tokens:Token[],
    binding:BindingAt, insert:(d:Declaration)=>boolean,
    complete:boolean, notes:Note[]) {
  const warn=issue(notes,complete)
  const invalid = Symbol()
  const fail = (at:Token,code:string,message:string):never=>{
    warn(at,code,message)
    throw invalid
  }
  let previous:Declaration|undefined
  for (const d of decls.values()) {
    const {name,head,scope,info,from,to}=d
    const last=previous
    previous=d
    if (!insert(d)) {
      warn(name,'duplicate','同じスコープで既に使われている名前です　'+name.word)
      continue
    }
    try {
      let value:Scalar
      if (from===to && tokens[from-1].word!=='=') {
        if (last?.head===head && !last.info.value) continue
        value=real(last?.head===head ? last.info.value!.value+1 : 0)
      } else {
        value=fold(tokens,from,to,t=>{
          const found=t.parts ? undefined : binding(scope,t.word,t)
          if (found?.constant===info) fail(t,'self','定数の初期値で自分自身は参照できません。')
          if (found?.constant?.value) return found.constant.value
          if (found===undefined) {
            const literal=literals.get(t.word)
            if (literal) return literal
          }
          return fail(t,'reference','初期値にはスカラーリテラル、先に値が決まった定数・列挙子だけを使えます。')
        },(name,t)=>!!binding(scope,name,t),fail)
      }
      if (info.form==='enum' && (value.type!=='real' || !Number.isInteger(value.value) ||
          value.value < -2147483648 || value.value > 2147483647 || compare(value,real(value.value))!==0))
        fail(name,'range','列挙子には −2147483648 から 2147483647 までの整数が必要です。')
      info.value=value
    } catch (error) {
      if (error!==invalid) throw error
    }
  }
}

export function checkConstantUses(tokens:Token[], pairs:Map<number,number>, entries:Map<Token,SymbolEntry>,
    decls:Map<number,Declaration>, complete:boolean, notes:Note[]) {
  const warn=issue(notes,complete)
  const known=new Set([...decls.values()].map(d=>d.name.word))
  const operands=new Set<Token>()
  for (const {from,to} of decls.values())
    for (let n=from;n<to;n++) operands.add(tokens[n])
  for (let i=0;i<tokens.length;i++) {
    const t=tokens[i], e=entries.get(t)
    if (!e || e.role==='declaration' || t.parts || operands.has(t)) continue
    const statement=boundary(tokens[i-1]?.word)
    if (e.kind==='unresolved' &&
        (known.has(e.name) || statement && entries.has(tokens[i+1]) && operator(tokens,i+2)==='=')) {
      warn(t,'scope','この位置から参照できる宣言がありません。宣言順・スコープと名前を確認してください。')
    }
    if (e.kind!=='constant' && e.kind!=='builtin') continue
    const next=operator(tokens,i+1)
    const prefix=i>=2 && ['++','--'].includes(operator(tokens,i-2)) && boundary(tokens[i-3]?.word)
    const end = tokens[i+1]?.word==='[' ? pairs.get(i+1) : undefined
    const op=end===undefined ? next : operator(tokens,end+1)
    if (prefix || op==='=' || indexedOps.has(op) || op==='++' || op==='--') {
      warn(t,'write','定数や組み込み名は書き換えられません。変更する値は let で宣言してください。')
    } else if (e.constant && (next==='(' || statement)) {
      warn(t,'call','定数や列挙子は呼び出せません。式の中で値として使ってください。')
    }
  }
}

export function inInitializer(index:Index,offset:number) {
  return index.initializers.some(([a,b])=>a<=offset && offset<=b)
}
export function constantKeyword(index:Index,offset:number) {
  return index.constantHeads.find(t=>t.path===index.root && offset>=t.start &&
    offset<t.start+(t.physicalWidth ?? t.word.length))
}
