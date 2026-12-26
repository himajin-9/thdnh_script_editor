import { createRunLog, parseLog, type Position, type Row } from './engine-log'

type Linked = NonNullable<NonNullable<Window['ph3']>['linked']>
export function setupEngine(jump:(position:Position,run?:string)=>Promise<string|undefined>, focus:()=>void,
    launch:(linked:Linked,check:boolean,folderId:string)=>ReturnType<Linked['start']>) {
  const el = (name:string) => document.getElementById('engine-'+name)!
  const panel = el('panel') as HTMLDialogElement
  const encoding = document.querySelector<HTMLSelectElement>('#encoding')!
  const targetEncoding = el('encoding') as HTMLSelectElement
  for (const option of Array.from(encoding.options)) targetEncoding.add(new Option(option.text,option.value))
  targetEncoding.onchange = ()=>{
    encoding.value = targetEncoding.value
    encoding.dispatchEvent(new Event('change'))
  }
  const check = el('check') as HTMLButtonElement
  const query = el('query') as HTMLButtonElement
  const info = el('info')
  const picker = el('file') as HTMLInputElement
  const open = el('open') as HTMLButtonElement
  const status = el('status')
  const list = el('log')
  let rows:Row[] = [], offset = 0
  document.getElementById('engine')!.onclick = () => {
    targetEncoding.value = encoding.value
    panel.showModal()
    if (linked?.folders && !initialized) void configure('list')
  }
  if (!window.ph3?.inspectEngine) {
    check.hidden = true
    info.textContent = '本体ファイルの照合は Windows 版で利用できます。'
  }
  query.hidden = !window.ph3?.queryEngine
  async function inspect(probe:boolean) {
    check.disabled = query.disabled = true
    info.textContent = probe ? '照合・照会中…' : '照合中…'
    try { info.textContent = await (probe ? window.ph3!.queryEngine() : window.ph3!.inspectEngine()) }
    catch { info.textContent = '本体を確認できませんでした。' }
    finally { check.disabled = query.disabled = false }
  }
  check.onclick = () => inspect(false)
  query.onclick = () => inspect(true)
  const follow = el('follow') as HTMLButtonElement
  const live = el('live') as HTMLInputElement
  follow.hidden = !window.ph3?.readLogUpdate
  let session = 0, following = false, timer = 0
  function stop(message?:string) {
    if (!following) return
    session++
    following = false
    window.clearTimeout(timer)
    follow.textContent = 'ログの追記を表示'
    if (message) status.textContent = message
  }
  let logRun:string|undefined
  function resetLog() {
    logRun = undefined
    rows = []
    offset = 0
    list.replaceChildren()
    el('more').hidden = true
    status.textContent = '読み込み中…'
  }
  panel.addEventListener('close',()=>stop('追記の表示を終了しました。'))
  follow.onclick = () => {
    if (following) stop('追記の表示を終了しました。本体は停止していません。')
    else if (!open.disabled) live.click()
  }
  live.onchange = () => {
    const file = live.files?.[0]
    live.value = ''
    if (!file || following || open.disabled || !panel.open) return
    resetLog()
    const run = createRunLog()
    const id = ++session
    following = true
    follow.textContent = '追記の表示を終了'
    let cursor:unknown
    async function poll(file:File) {
      try {
        const update = await window.ph3!.readLogUpdate(file,cursor)
        if (session !== id) return
        if (update) {
          cursor = update.cursor
          const atEnd = offset === rows.length && list.scrollTop+list.clientHeight >= list.scrollHeight-8
          const parsed = run.append(update.bytes)
          rows = parsed.rows
          if (atEnd) {
            more()
            if (offset === rows.length) list.scrollTop = list.scrollHeight
          } else el('more').hidden = offset >= rows.length
          status.textContent = file.name+'　'+parsed.status
          if (parsed.code !== undefined) {
            stop(file.name+'　'+run.finish().status+'　プロセス未照合')
            return
          }
        }
        timer = window.setTimeout(()=>void poll(file),500)
      } catch (error) {
        if (session === id) stop(error instanceof Error && /UTF-8|上限|万行/.test(error.message)
          ? error.message : '追記の表示を中止しました。ログの差し替え・変更・容量・読み取り権限を確認してください。')
      }
    }
    void poll(file)
  }
  const linked = window.ph3?.linked
  const start = el('start') as HTMLButtonElement
  const halt = el('stop') as HTMLButtonElement
  const close = panel.querySelector('form button') as HTMLButtonElement
  const inspectScript = el('static') as HTMLButtonElement
  start.hidden = !linked?.canRun
  inspectScript.hidden = !linked
  const settings = el('settings') as HTMLFieldSetElement
  const folders = el('folders') as HTMLSelectElement
  const players = el('players') as HTMLSelectElement
  const refresh = el('refresh') as HTMLButtonElement
  const remove = el('remove') as HTMLButtonElement
  const summary = el('summary')
  settings.hidden = !linked?.folders
  let initialized = false
  async function configure(action:string,id?:string) {
    if (!linked?.folders || settings.disabled) return
    lockOperations(true)
    summary.textContent = '本体と自機を確認中…'
    try {
      const data = await linked.folders(action,id)
      initialized = true
      folders.replaceChildren(new Option('毎回手動で選択',''),
        ...data.folders.map(item=>new Option(item.root,item.id)))
      folders.value = data.selected
      players.replaceChildren(...data.players.map(item=>new Option(item.name,item.id)),
        new Option('実行時にファイルを選択…',''))
      players.value = data.player
      folders.title = folders.selectedOptions[0].text
      players.title = players.selectedOptions[0].text
      remove.disabled = refresh.disabled = !data.selected
      el('player-row').hidden = !data.selected || data.unavailable || !linked.canRun
      const notes = [data.message]
      if (data.unavailable) notes.push('本体を確認できません。再検索するか履歴から削除してください。')
      else if (data.selected) {
        notes.push('本体 th_dnh.exe',data.config ? '設定 config.dat' : 'config.dat がないため実行時に選択します。')
        if (!data.manifest) notes.push('th_dnh.exe.editor.json がありません。対応版を確認してください。')
        if (!data.players.length) notes.push('script/player に自機が見つかりません。')
        if (data.partial) notes.push('一部のフォルダや自機は検索できませんでした。')
      } else notes.push('th_dnh.exe のあるフォルダを選ぶと設定と自機を検索します。履歴はこの PC に最大8件保存します。')
      summary.textContent = notes.filter(Boolean).join('　')
    } catch {
      summary.textContent = '設定を取得できませんでした。再度本体フォルダを選択してください。'
      folders.value = ''
    } finally { lockOperations(false) }
  }
  el('add').onclick = ()=>configure('add')
  folders.onchange = ()=>configure('use',folders.value)
  players.onchange = ()=>configure('player',players.value)
  refresh.onclick = ()=>configure('use',folders.value)
  remove.onclick = ()=>configure('remove',folders.value)
  let active:string|undefined
  panel.addEventListener('cancel',event=>{ if (close.disabled) event.preventDefault() })
  halt.onclick = async()=>{
    const id = active
    if (!linked || !id) return
    halt.disabled = true
    const sent = await linked.stop(id).catch(()=>false)
    if (active===id) info.textContent = sent ? '停止を要求しました。終了待ち…' : '停止を確認できません。本体を確認してください。'
  }
  start.onclick = ()=>begin(false)
  inspectScript.onclick = ()=>begin(true)
  function lockOperations(locked:boolean) {
    settings.disabled = locked
    for (const button of [open,follow,check,query,inspectScript,start,close]) button.disabled = locked
  }
  async function begin(staticOnly:boolean) {
    if (!linked || active || open.disabled || check.disabled) return
    stop()
    lockOperations(true)
    info.textContent = staticOnly ? '静的検査の準備中…' : '実行準備中…'
    try {
      const result = await launch(linked,staticOnly,folders.value)
      if (typeof result==='string') { info.textContent = result; return }
      active = result.id
      close.disabled = halt.disabled = false
      halt.hidden = staticOnly
      resetLog()
      logRun = result.id
      status.textContent = 'ログ作成待ち…'
      const location = (staticOnly ? '静的検査ログ　' : '実行ログ　')+result.log
      info.textContent = location
      const log = createRunLog(staticOnly)
      let invalid = false
      for (;;) {
        const update = await linked.poll(result.id).catch(()=>null)
        if (!update) {
          status.textContent = '実行状態を再確認しています…'
        } else {
          const {bytes,finished,code} = update
          invalid ||= update.failed
          const end = offset===rows.length && list.scrollTop+list.clientHeight >= list.scrollHeight-8
          try {
            if (!invalid && bytes) {
              const parsed = log.append(bytes)
              rows = parsed.rows
              status.textContent = parsed.status+(staticOnly ? '　検査中' : '　実行中')
            }
            if (!invalid && finished && !update.hasLog) {
              const reason = code===1 && !staticOnly ? '開始前に停止' : code===2 ? '引数不正' : code===3 ? '入出力失敗' : '終了記録なし'
              status.textContent = reason+'（プロセス '+(code ?? '不明')+'）　ログなし・未照合'
            } else if (!invalid && finished) {
              const final = log.finish(code ?? undefined)
              rows = final.rows
              status.textContent = final.status+(final.verified ? '　終了コード照合済み' : '　未確認')
            }
          } catch { invalid = true }
          if (end) {
            more()
            if (offset===rows.length) list.scrollTop = list.scrollHeight
          } else el('more').hidden = offset>=rows.length
          if (invalid) status.textContent = 'ログ読込中止　'+(finished ? '終了コード '+(code ?? '不明') : '実行中')
          if (finished) {
            info.textContent = location
            if (update.launchError) status.textContent = '本体の起動に失敗しました。'
            if (update.helperError) status.textContent += '　停止ヘルパー異常'
            break
          }
        }
        await new Promise(resolve=>window.setTimeout(resolve,500))
      }
    } catch { info.textContent = '実行を開始できませんでした。' }
    finally {
      active = undefined
      halt.hidden = true
      lockOperations(false)
    }
  }
  function more() {
    const next = rows.slice(offset,offset+100)
    for (const {text,position} of next) {
      const item = document.createElement('div')
      item.textContent = text
      if (position) {
        const button = document.createElement('button')
        button.textContent = '元の行へ'
        button.onclick = async () => {
          if (open.disabled) return
          open.disabled = true
          try {
            const error = await jump(position,logRun)
            if (error) status.textContent = error
            else { panel.close(); focus() }
          } catch { status.textContent = '原稿に移動できませんでした。' }
          finally { open.disabled = false }
        }
        item.append(button)
      }
      list.append(item)
    }
    offset += next.length
    el('more').hidden = offset >= rows.length
  }
  el('more').onclick = more
  open.onclick = () => picker.click()
  picker.onchange = async () => {
    const file = picker.files?.[0]
    picker.value = ''
    if (!file || open.disabled) return
    stop()
    open.disabled = true
    resetLog()
    try {
      if (file.size > 4*1024**2) throw Error('ログは 4 MiB までです。')
      const parsed = parseLog(new Uint8Array(await file.arrayBuffer()))
      status.textContent = file.name+'　'+parsed.status
      rows = parsed.rows
      more()
    } catch (e) { status.textContent = String(e) }
    finally { open.disabled = false }
  }
}
