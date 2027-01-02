import type { Index, Note, Token } from './language.ts'

// L-01 is syntax, not a dictionary entry. Use the expanded stream and the
// existing delimiter pairs so that nested loops cost one pass. Keep each
// token's physical source even when the next token is back in the parent.
type Loop = { head:Token, test?:Token }
const nameOrValue = new Set(['let','var','real','function','task','sub','@', '(', ',', '=', '::'])

export function doWhile(tokens:Token[], pairs:Map<number,number>, complete:boolean, notes:Note[]) {
  const loops:Loop[] = []
  function warn(token:Token, code:string, message:string) {
    const {path,line,start,word} = token
    notes.push({path,line,start,length:word.length,code:'do-while.'+code,
      level:complete?'エラー':'警告',message})
  }
  for (let i=0;i<tokens.length;i++) {
    const head = tokens[i]
    if (head.word!=='do') continue
    const loop:Loop = {head}
    loops.push(loop)
    if (nameOrValue.has(tokens[i-1]?.word)) {
      warn(head,'reserved','世代 4 の do は予約語です。識別子や値には使えません。')
      continue
    }
    if (tokens[i+1]?.word!=='{') {
      warn(head,'body','do の直後に { … } が必要です。')
      continue
    }
    const end = pairs.get(i+1)
    if (end===undefined) {
      warn(head,'body','do の本文を } で閉じてください。')
      continue
    }
    const test = tokens[end+1]
    if (test?.word!=='while') {
      warn(head,'while','do のブロックの後に while が必要です。')
      continue
    }
    loop.test = test
    const close = pairs.get(end+2)
    if (tokens[end+2]?.word!=='(' || close===undefined) {
      warn(test,'parentheses','do に続く while の条件は ( ) で囲んでください。')
    } else if (close===end+3) {
      warn(test,'condition','while の ( ) の中に条件が必要です。')
    } else if (tokens[close+1]?.word!==';') {
      warn(tokens[close],'terminator','do-while の末尾には ; が必要です。')
    }
  }
  return loops
}

export function loopAt(index:Index, offset:number, caret=true) {
  const on = (t:Token)=>t.path===index.root && offset>=t.start &&
    (caret ? offset<=t.start+t.word.length : offset<t.start+t.word.length)
  for (const {head,test} of index.loops) {
    if (on(head)) return {target:test}
    if (test && on(test)) return {target:head}
  }
}
