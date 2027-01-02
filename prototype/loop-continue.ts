import type { Index, Note, Token } from './language.ts'

export type Continuation = { head:Token, target?:Token }
const headers = new Set(['while','loop','times','ascent','descent'])
const separator = (token?:Token)=>!token || ['{','}',';'].includes(token.word)

// Key by the opening brace in the expanded token stream. An optional "loop"
// after a parenthesized header belongs to that header, not to a second loop.
export function loopBodies(tokens:Token[], pairs:Map<number,number>) {
  const bodies = new Map<number,Token>()
  for (const [i,head] of tokens.entries()) {
    const {word} = head
    if (word!=='do' && !headers.has(word)) continue
    let open = i+1
    if (word!=='do' && tokens[open]?.word==='(') {
      const end = pairs.get(open)
      if (end===undefined) continue
      open = end+1
      if (word!=='loop' && tokens[open]?.word==='loop') open++
    } else if (word!=='do' && word!=='loop') continue
    if (tokens[open]?.word==='{' && !bodies.has(open)) bodies.set(open,head)
  }
  return bodies
}

export function checkContinue(tokens:Token[], i:number, target:Token|undefined,
    complete:boolean, notes:Note[]):Continuation {
  const head = tokens[i]
  const previous = tokens[i-1]
  const warn = (code:string,message:string) => notes.push({...head, length:head.word.length,
    code:'continue.'+code, level:complete?'エラー':'警告', message})
  if (!separator(previous)) {
    warn('reserved','世代 4 の continue は予約語です。識別子や値には使えません。')
    return {head}
  }
  if (!target) warn('target','continue は同じ実行単位のループ内でのみ使えます。関数・task・sub・イベントの外には戻れません。')
  else if (tokens[i+1]?.word!==';') warn('terminator','continue の直後に ; が必要です。引数は取りません。')
  return {head,target}
}

// Only statement starts in a loop can offer completion. An existing
// terminator may be separated by a comment or even be in another file.
export type Slot = { from:number, to:number, terminator:boolean }
export function recordSlot(slots:Slot[], root:string, previous:Token|undefined, token?:Token, next?:Token) {
  if (!previous || !separator(previous) || (token && token.path!==root)) return
  const to = token?.start ?? Infinity
  const from = previous.path===root ? previous.start+1 : to
  slots.push({from,to,terminator:token?.word===';' ||
    !!token && 'continue'.startsWith(token.word) && next?.word===';'})
}

export function continueText(index:Index, start:number) {
  const slot = index.continueSlots.find(s=>start>=s.from && start<=s.to)
  if (slot) return slot.terminator ? 'continue' : 'continue;'
}

export function continueAt(index:Index, offset:number, caret=true) {
  return index.continues.find(({head})=>head.path===index.root && offset>=head.start &&
    (caret ? offset<=head.start+head.word.length : offset<head.start+head.word.length))
}
