// #323's Windows GNU parser reads and folds long double (64 significant
// bits). A JS Number alone rounds 2147483647.00000001 to an integer. Keep
// the wider value during analysis, with just a Number for the UI and IPC.
type NumberValue = {value:number}
type Binary = {n:bigint, e:number} // n * 2^e
const precision = new WeakMap<NumberValue,Binary>()
export const real = (value:number)=>({type:'real' as const,value})
const bits = (n:bigint)=>n.toString(2).length

const binary64=new DataView(new ArrayBuffer(8))
function binary(x:NumberValue) {
  const value=precision.get(x)
  if (value) return value
  if (!Number.isFinite(x.value)) return
  if (Number.isInteger(x.value)) return {n:BigInt(x.value),e:0}
  // log2 can round up just below a power of two and leave a fractional
  // significand. Use the stored exponent, including the subnormal case.
  binary64.setFloat64(0,Math.abs(x.value))
  const e=Math.max(1,binary64.getUint32(0)>>>20)-1023-52
  return {n:BigInt(x.value/2**e),e}
}

// Round the exact quotient once, ties to even. The exponent and significand
// stay bounded even for maliciously long inputs or repeated multiplication.
function round(n:bigint,e:number,d=1n) {
  if (!n) return real(0)
  const negative=(n<0n)!==(d<0n)
  if (n<0n) n=-n
  if (d<0n) d=-d
  let shift=bits(d)-bits(n)
  if (shift>=0 ? (n<<BigInt(shift))<d : n<(d<<BigInt(-shift))) shift++
  if (e-shift < -16446) return real(0)
  shift=Math.min(shift+63,e+16445)
  if (shift>=0) n<<=BigInt(shift)
  else d<<=BigInt(-shift)
  e-=shift
  let q=n/d
  const tail=(n%d)*2n
  if (tail>d || tail===d && q%2n) q++
  if (!q) return real(0)
  if (q===(1n<<64n)) { q>>=1n; e++ }
  if (e>16320) return real(negative?-Infinity:Infinity)
  if (negative) q=-q
  const item=real(Number(q)*2**Math.max(e,-1022)*2**Math.min(0,e+1022))
  precision.set(item,{n:q,e})
  return item
}

export function compare(a:NumberValue,b:NumberValue) {
  const x=binary(a), y=binary(b)
  if (!x || !y) return a.value===b.value?0:a.value<b.value?-1:1
  const e=Math.min(x.e,y.e)
  const delta=(x.n<<BigInt(x.e-e))-(y.n<<BigInt(y.e-e))
  return delta===0n?0:delta<0n?-1:1
}

export function arithmetic(op:string,a:NumberValue,b:NumberValue) {
  const x=binary(a), y=binary(b)
  const left=a.value, right=b.value
  if (!x || !y || (op==='/' || op==='%') && !y.n)
    return real(op==='+'?left+right:op==='-'?left-right:op==='*'?left*right:
      op==='/'?left/right:op==='%'?NaN:Math.pow(left,right))
  if (op==='*') return round(x.n*y.n,x.e+y.e)
  if (op==='/') return round(x.n,x.e-y.e,y.n)
  if (op==='^') {
    if (Number.isInteger(right) && Math.abs(right)<=64 && (x.n || right>=0) && compare(b,real(right))===0) {
      const n=x.n**BigInt(Math.abs(right))
      return right<0 ? round(1n,x.e*right,n) : round(n,x.e*right)
    }
    return real(Math.pow(left,right))
  }
  const e=Math.min(x.e,y.e)
  const m=x.n<<BigInt(x.e-e), n=y.n<<BigInt(y.e-e)
  // Script.cpp::fmodl2 adds the divisor when the signs differ.
  return round(op==='+'?m+n:op==='-'?m-n:m%n+((m<0n)!==(n<0n)?n:0n),e)
}

export function decimal(text:string) {
  if (text.length<16 && !text.includes('.')) return real(Number(text))
  const ten=real(10)
  let result=real(0), scale:ReturnType<typeof real>|undefined
  for (const digit of text) {
    if (digit==='.') { scale=real(1); continue }
    if (scale) {
      scale=arithmetic('/',scale,ten)
      if (compare(scale,real(0))===0) break
      result=arithmetic('+',result,arithmetic('*',scale,real(Number(digit))))
    } else {
      result=arithmetic('+',arithmetic('*',result,ten),real(Number(digit)))
      if (!Number.isFinite(result.value) && !precision.has(result)) break
    }
  }
  return result
}
