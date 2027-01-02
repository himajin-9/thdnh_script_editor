import type {Token} from './language.ts'
import {arithmetic,compare,decimal,real} from './constant-real.ts'

// L-03, #323 ScriptParser and Script.cpp::fold_scalar. This parser only
// reads tokens. It never evaluates script code or invokes host functions.
export type Scalar = {type:'real'|'char'|'boolean', value:number}
const zero=real(0)
const bool = (value:boolean):Scalar=>({type:'boolean',value:value?1:0})
export const literals = new Map<string,Scalar>([
  ['true',bool(true)],['false',bool(false)],['pi',real(Math.PI)],['Math::Pi',real(Math.PI)]
])

const comparison = ['==','!=','<','>','<=','>=']
const level = new Map([
  ['&&',1],['||',1],...comparison.map(w=>[w,2] as const),
  ['+',3],['-',3],['~',3],['*',4],['/',4],['%',4],['^',6]
])
const operations = new Map([
  ['+','add'],['-','subtract'],['*','multiply'],['/','divide'],['%','remainder'],['^','power']
])
const joined = new Set(['==','!=','>=','<=','&&','||','(|','|)','++','--'])
export function operator(tokens:Token[], i:number) {
  const a=tokens[i], b=tokens[i+1]
  if (!a) return ''
  if (b && a.word.length===1 && b.word.length===1 && a.path===b.path &&
      a.start+1===b.start && joined.has(a.word+b.word)) return a.word+b.word
  return a.word
}

export function fold(tokens:Token[], begin:number, end:number,
    resolve:(token:Token)=>Scalar, shadowed:(name:string,token:Token)=>boolean,
    fail:(at:Token, code:string, message:string)=>never):Scalar {
  let i=begin
  function peek() { return i<end ? operator(tokens,i) : '' }
  function builtin(name:string,t:Token) {
    if (shadowed(name,t)) fail(t,'operator','定数式には上書きした演算子を使えません　'+name)
  }
  function expression(min:number, skip:boolean, depth:number):Scalar {
    const token = tokens[i] ?? tokens[i-1]
    if (depth>192) fail(token,'depth','定数式がエディタの解析の深さ上限を超えました。本体の静的検査で確認してください。')
    const op = peek()
    if (!op) fail(token,'expression','定数の初期値に式が必要です。')
    i++
    let left:Scalar
    if (op==='(' || op==='(|') {
      if (op==='(|') i++
      left = expression(1,skip,depth+1)
      const close = op==='(' ? ')' : '|)'
      if (peek()!==close) fail(token,'expression',close+' で定数式を閉じてください。')
      i+=close.length
      if (op==='(|') {
        builtin('absolute',token)
        left = compare(left,zero)<0 ? arithmetic('-',zero,left) : arithmetic('+',zero,left)
      }
    } else if (min<=5 && ['+','-','!'].includes(op)) {
      left = expression(5,skip,depth+1)
      if (op!=='+') {
        builtin(op==='-'?'negative':'not',token)
        left = op==='-'?arithmetic('-',zero,left):bool(compare(left,zero)===0)
      }
    } else if (/^\d+(\.\d+)?$/.test(op)) {
      left = decimal(op)
    } else if (token.character!==undefined) {
      left = {type:'char',value:token.character}
    } else if (op==='[' || op==='<literal>') {
      fail(token,'scalar','初期値は数値・文字・真偽値に限ります。配列や文字列は使えません。')
    } else if (peek()==='(') {
      fail(token,'call','定数式で関数は呼び出せません。')
    } else if (token.parts || /^[\p{L}_]/u.test(op)) {
      left = resolve(token)
    } else fail(token,'expression','定数式に使えない記号です。')
    let compared = false
    while (i<end) {
      const sign = peek(), priority = level.get(sign)
      if (!priority || priority<min) break
      const t = tokens[i]
      if (sign==='~') fail(t,'scalar','定数式で連結は使えません。')
      if (priority===2 && compared) fail(t,'expression','比較を続ける場合は括弧で区切ってください。')
      i+=sign.length
      // && and || associate left at the same precedence and preserve the
      // selected operand. A skipped subtree still has to resolve every name.
      const short = sign==='&&' && compare(left,zero)===0 || sign==='||' && compare(left,zero)!==0
      const right = expression(sign==='^'?priority:priority+1,skip || short,depth+1)
      if (priority===1) {
        if (!short) left=right
        compared=false
        continue
      }
      builtin(operations.get(sign) ?? 'compare',t)
      compared = priority===2
      if (skip) continue
      if (compared) {
        if (left.type!==right.type) fail(t,'type','比較する 2 つの値の型をそろえてください。')
        const order = compare(left,right)
        left = bool(sign==='=='?order===0:sign==='!='?order!==0:sign==='<'?order<0:
          sign==='<='?order<=0:sign==='>'?order>0:order>=0)
      } else left = arithmetic(sign,left,right)
    }
    return left
  }
  const value = expression(1,false,0)
  if (i!==end) fail(tokens[i],'expression','定数式と文の区切りを確認してください。添字は使えません。')
  return value
}
