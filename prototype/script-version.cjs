// 10-A. Scan a physical, decoded LF model before expanding includes. Keep the
// cached result independent of the parent that happens to read this file first.
function inspectVersion(text, onHeader) {
  const issues = []
  let declared = null, first = null, rejected = false
  let block = false, quote = '', start = 0, line = 0
  const note = (code, at, message, warning = false) => {
    issues.push({...at, code, level:warning ? '警告' : 'エラー', message})
    return warning
  }
  function declaration(header, at) {
    const match = /^#[ \t]*ScriptVersion[ \t]*\[[ \t]*([0-9]+)[ \t]*\]/.exec(header)
    const digits = match?.[1].replace(/^0+/, '')
    if (!digits || !trailingTrivia(header, match[0].length))
      return note('version.invalid', at, '#ScriptVersion[正の整数] の形式と末尾を確認してください。')
    if (digits.length > 1 || digits > '4')
      return note('version.unsupported', at, '#ScriptVersion['+digits+'] は未対応です。対応は 3・4（1・2 は 3 互換）です。')
    const value = Number(digits)
    if (first) {
      const previous = '最初の指定は '+first.line+' 行目の '+declared+' です。'
      if (declared !== value)
        return note('version.conflict', at, '世代 '+value+' が先の指定と矛盾します。'+previous)
      return note('version.duplicate', at, '世代 '+value+' が重複しています。'+previous, value < 4)
    }
    first = at
    declared = value
    if (value < 3) note('version.legacy', at, '旧指定 '+value+' を世代 3 互換で扱います。', true)
    return true
  }
  while (start < text.length) {
    const end = text.indexOf('\n',start)
    const row = text.slice(start,end < 0 ? text.length : end)
    line++
    let leading = !quote
    for (let i=0;i<row.length;i++) {
      const ch = row[i]
      if (block) {
        const end = row.indexOf('*/',i)
        if (end < 0) break
        block = false
        i = end+1
      } else if (quote) {
        if (ch === '\\') i++
        else if (ch === quote) quote = ''
      } else if (row.startsWith('//',i)) break
      else if (row.startsWith('/*',i)) { block = true; i++ }
      else if (ch !== ' ' && ch !== '\t') {
        if (ch === '"' || ch === "'") quote = ch
        if (ch === '#') {
          const header = row.slice(i)
          const isVersion = leading && /^#[ \t]*ScriptVersion\b/.test(header)
          onHeader?.(start+i,isVersion,leading)
          if (isVersion && !rejected) rejected = !declaration(header,{line,start:start+i})
        }
        leading = false
      }
    }
    start += row.length+1
  }
  return {declared,first,issues}
}

function trailingTrivia(row, i) {
  while (i < row.length) {
    if (row[i] === ' ' || row[i] === '\t') i++
    else if (row.startsWith('//',i)) return true
    else if (row.startsWith('/*',i)) {
      const end = row.indexOf('*/',i+2)
      if (end < 0) return true
      i = end+2
    } else return false
  }
  return true
}

// undefined denotes an independent root. null denotes a rejected parent.
function resolveVersion({declared,first,issues}, parent) {
  let effective = declared === null ? parent ?? 3 : declared === 4 ? 4 : 3
  if (parent === null || issues.some(note=>note.level==='エラー')) effective = null
  else if (parent !== undefined && effective !== parent) {
    issues = [...issues,{...first,code:'version.include',level:'エラー',
      message:'include の世代が異なります。親の世代は '+parent+'、このファイルの指定は '+declared+' です。'}]
    effective = null
  }
  return {declared,line:first?.line ?? null,effective,issues}
}

module.exports = {inspectVersion,resolveVersion}
