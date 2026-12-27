export type Position = {path:string, line:number, column:number|null}
export type Row = {text:string, position?:Position}
const runOutcomes = ['正常終了','利用者停止','引数不正','入出力失敗','コンパイル失敗','実行時失敗']
const positive = (n:unknown) => Number.isSafeInteger(n) && Number(n) > 0

// Log entries cannot supply file handles. Only match an absolute path in the selected tree.
export function diagnosticFile(files:File[], base:string|undefined, path:string) {
  const normalize = (s:string) => s.replaceAll('\\','/').toLowerCase()
  if (!base || !/^[a-z]:[\\/]/i.test(base)) return
  const prefix = normalize(base).replace(/\/+$/,'') + '/'
  const name = normalize(path)
  if (!name.startsWith(prefix)) return
  const relative = name.slice(prefix.length)
  if (relative.split('/').some(p=>!p || p==='.' || p==='..' || p.includes(':'))) return
  const matches = files.filter(f=>normalize(f.webkitRelativePath.split('/').slice(1).join('/')) === relative)
  if (matches.length === 1) return matches[0]
}

// One decoder per run. Only completed records are visible until finish().
export function createRunLog(staticOnly=false, aliases:[string,string][] = []) {
  const key = (path:string) => path.replaceAll('\\','/').toLowerCase()
  const original = new Map(aliases.map(([temporary,source])=>[key(temporary),source]))
  const outcomes = staticOnly ? ['検査成功','','引数不正','入出力失敗','コンパイル失敗','検査の内部エラー'] : runOutcomes
  const decoder = new TextDecoder('utf-8',{fatal:true})
  const rows:Row[] = []
  let code:number|undefined, ready = false, invalid = 0, diagnostics = 0
  let bytes = 0, count = 0, pending = '', closed = false
  function record(line:string) {
    const index = count++
    if (count > 10000) throw Error('ログは 1 万行までです。')
    try {
      const e = JSON.parse(line)
      if (code !== undefined || (index === 0) !== (e.event === 'start')) throw Error()
      if (staticOnly && (e.event==='ready' || e.event==='WriteLog')) throw Error()
      switch (e.event) {
        case 'start': rows.push({text:staticOnly ? '静的検査開始' : '起動'}); break
        case 'ready':
          if (ready) throw Error()
          ready = true
          rows.push({text:'準備完了'})
          break
        case 'WriteLog':
          if (typeof e.message !== 'string') throw Error()
          rows.push({text:'WriteLog　' + e.message})
          break
        case 'diagnostic': {
          if (!['warning','error'].includes(e.severity) || typeof e.code !== 'string' ||
              typeof e.message !== 'string' || !(e.path === null || typeof e.path === 'string') ||
              !(e.line === null || positive(e.line)) || !(e.column === null || positive(e.column)) ||
              !(e.vmLine === null || positive(e.vmLine))) throw Error()
          diagnostics++
          if (e.path) e.path = original.get(key(e.path)) ?? e.path
          const position = e.path && e.line ? {path:e.path,line:e.line,column:e.column} : undefined
          const where = (e.path || '元ファイル不明') + '　' + (e.line ? e.line+' 行' : '行不明') +
            (e.column ? ' '+e.column+' 列' : '') + (e.vmLine ? '（VM '+e.vmLine+'）' : '')
          let hint = ''
          if (e.code==='script.compile' && e.message==='Expected a Single script') {
            hint = '\n本体が原稿を Single と認識できませんでした。コンパイル前の形式判定のため行番号はありません。'+
              '実行対象のファイルとヘッダーを確認してください。'+
              (aliases.length ? '' : '日本語の UTF-8 原稿は「文字化け？」から UTF-16LE（BOM 付き）のコピーを試してください。')
          } else if (e.code==='script.compile' && e.message==='Expected a Player script') {
            hint = '\n本体が自機を Player と認識できませんでした。自機のファイルとヘッダー、文字コードを確認してください。'
          }
          rows.push({text:e.severity+'　'+e.code+'　'+e.message+'\n'+where+hint,position})
          break
        }
        case 'exit':
          if (!Number.isInteger(e.exitCode) || !outcomes[e.exitCode]) throw Error()
          code = e.exitCode
          rows.push({text:outcomes[e.exitCode]+'（'+e.exitCode+'）'})
          break
        default: throw Error()
      }
    } catch {
      invalid++
      rows.push({text:'未認識 '+(index+1)+' 行目　'+line})
    }
  }
  function decode(chunk:Uint8Array, final:boolean) {
    if (closed) throw Error('読込終了済みです。')
    bytes += chunk.length
    closed = true
    if (bytes > 4*1024**2) throw Error('ログは 4 MiB までです。')
    let text:string
    try { text = decoder.decode(chunk,{stream:!final}) }
    catch { throw Error('UTF-8 のログを選んでください。') }
    const lines = (pending+text).split(/\r?\n/,10002)
    pending = lines.pop()!
    for (const line of lines) record(line)
    if (final && pending) record(pending)
    closed = final
  }
  function result(processCode?:number) {
    const mismatch = processCode !== undefined && code !== processCode
    const outcome = code === undefined ? (closed ? '終了記録なし' : '追記待ち') : outcomes[code]+'（'+code+'）'
    const status = (invalid ? '不正・未対応 '+invalid+' 行　' : '') +
      (mismatch ? '終了コード不一致（プロセス '+processCode+'）　' : '') +
      outcome + '　診断 '+diagnostics+' 件'
    return {rows,status,code,verified:closed && processCode !== undefined && !mismatch && !invalid}
  }
  return {
    append(chunk:Uint8Array) { decode(chunk,false); return result() },
    finish(processCode?:number) { decode(new Uint8Array(),true); return result(processCode) }
  }
}

export function parseLog(bytes:Uint8Array) {
  const run = createRunLog()
  run.append(bytes)
  return run.finish()
}
