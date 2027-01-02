import { createRunLog, parseLog, type Position, type Row } from './engine-log'

export type EngineCandidate = [number,string]
type Registered = [string,string]
type Runner = Pick<Linked,'start'|'poll'|'stop'|'canRun'>
type ProbeHost = {
  chooseLog():Promise<[number,string]|null>
  pollLog(id:number):Promise<Uint8Array>
  closeLog(id:number):Promise<void>
  history():Promise<[number|null,[number,string,string|null][]]>
  remember(id:number|null,player:string|null,remove:boolean):Promise<void>
  discover(id:number):Promise<[[string,string,string][],Registered|null,boolean]>
  chooseInput(player:boolean):Promise<Registered|null>
  start(id:number,drafts:Registered[],check:boolean,game:[Registered,Registered]|null,generationHash?:string,diagnosticHash?:string):Promise<[string,string,[string,string][]?]>
  poll:Runner['poll']
  stop:Runner['stop']
  choose():Promise<EngineCandidate | null>
  inspect(id:number,probe:boolean,diagnostics:boolean):Promise<string|[string,string|null,(string|null)?]>
}
type Linked = NonNullable<NonNullable<Window['ph3']>['linked']>
export function setupEngine(jump:(position:Position,run?:string)=>Promise<string|undefined>, focus:()=>void,
    launch:(linked:Runner,check:boolean,folderId:string,verified:boolean)=>ReturnType<Linked['start']>, host?:ProbeHost) {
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
    if (host && !active) void discover()
    if (linked?.folders && !initialized) void configure('list')
  }
  if (!host && !window.ph3?.inspectEngine) {
    check.hidden = true
    info.textContent = '本体ファイルの照合は Windows 版で利用できます。'
  }
  query.hidden = !host && !window.ph3?.queryEngine
  // Selection is session-local. The native host repeats the complete check
  // after approval, while holding the files open, on every actual launch.
  const diagnostics = el('diagnostics') as HTMLInputElement
  el('diagnostics-label').hidden = !host
  let selection:{folder:string,hash?:string,diagnostic?:string}|undefined
  const requireQuery = '診断 2 は「起動して照会」で対応を確認してください。従来のログを使うには診断 2 をオフにしてください。'
  diagnostics.onchange = () => {
    if (selection) selection.diagnostic = undefined
    info.textContent = diagnostics.checked ? requireQuery : '従来のログ（v1）を使用します。'
  }
  async function inspect(probe:boolean) {
    if (host) {
      selection = undefined
      lockOperations(true)
      try {
        if (!folders.value && !await choose()) return
        info.textContent = probe ? '照合・照会中…' : '照合中…'
        const folder = folders.value
        const requested = probe && diagnostics.checked
        const result = await host.inspect(Number(folder),probe,requested)
        if (folder !== folders.value || requested !== (probe && diagnostics.checked)) return
        if (typeof result === 'string') info.textContent = result
        else {
          const [message,hash,diagnostic] = result
          info.textContent = message
          const valid = (s:unknown):s is string => typeof s==='string' && /^[0-9a-f]{64}$/.test(s)
          if (probe) selection = {
            folder, hash:valid(hash) ? hash : undefined,
            diagnostic:requested && valid(diagnostic) && (!hash || hash===diagnostic) ? diagnostic : undefined
          }
        }
      } catch (error) { info.textContent = String(error) }
      finally { lockOperations(false) }
      return
    }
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
  follow.hidden = !host && !window.ph3?.readLogUpdate
  let releaseLog:(()=>void)|undefined
  let session = 0, following = false, timer = 0
  function stop(message?:string) {
    if (!following) return
    session++
    following = false
    window.clearTimeout(timer)
    releaseLog?.()
    releaseLog = undefined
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
  follow.onclick = async () => {
    if (following) return stop('追記の表示を終了しました。本体は停止していません。')
    if (open.disabled) return
    if (!host) return live.click()
    const request = ++session
    lockOperations(true)
    try {
      const selected = await host.chooseLog()
      if (!selected) return
      const [key,name] = selected
      const release = () => { void host.closeLog(key).catch(()=>{}) }
      if (!panel.open || session!==request) return release()
      watch(name,()=>host.pollLog(key),release)
    } catch (error) { status.textContent = String(error) }
    finally { lockOperations(false) }
  }
  live.onchange = () => {
    const file = live.files?.[0]
    live.value = ''
    if (host || !file || following || open.disabled || !panel.open) return
    let cursor:unknown
    watch(file.name, async () => {
      const update = await window.ph3!.readLogUpdate(file,cursor)
      if (update) cursor = update.cursor
      return update?.bytes
    })
  }
  function watch(name:string,read:()=>Promise<Uint8Array|undefined>,release?:()=>void) {
    resetLog()
    const run = createRunLog()
    const id = ++session
    following = true
    releaseLog = release
    follow.textContent = '追記の表示を終了'
    status.textContent = name+'　追記待ち'
    async function poll() {
      try {
        const bytes = await read()
        if (session !== id) return
        if (bytes?.length) {
          const atEnd = offset === rows.length && list.scrollTop+list.clientHeight >= list.scrollHeight-8
          const parsed = run.append(bytes)
          rows = parsed.rows
          if (atEnd) {
            more()
            if (offset === rows.length) list.scrollTop = list.scrollHeight
          } else el('more').hidden = offset >= rows.length
          status.textContent = name+'　'+parsed.status
          if (parsed.code !== undefined) {
            stop(name+'　'+run.finish().status+'　プロセス未照合')
            return
          }
        }
        timer = window.setTimeout(()=>void poll(),500)
      } catch (error) {
        if (session === id) stop(error instanceof Error && /UTF-8|上限|万行|4 MiB/.test(error.message)
          ? error.message : '追記の表示を中止しました。ログの差し替え・変更・容量・読み取り権限を確認してください。')
      }
    }
    void poll()
  }
  const linked = window.ph3?.linked
  const runner:Runner|undefined = host ? {
    canRun:true, poll:host.poll, stop:host.stop,
    async start(drafts,check,folderId) {
      if (!folderId) return '本体フォルダを選択してください。'
      try {
        let game:[Registered,Registered]|null = null
        if (!check) {
          const player = inputs.get(players.value) ?? await host.chooseInput(true)
          if (!player) return '自機の選択を取り消しました。'
          const config = configuration ?? await host.chooseInput(false)
          if (!config) return 'config.dat の選択を取り消しました。本体の config.exe で設定を保存したら「再検索」を押してください。'
          game = [player,config]
        }
        if (folders.value!==folderId) return '本体が変わりました。選び直してください。'
        const verified = selection?.folder===folderId ? selection : undefined
        const diagnostic = diagnostics.checked ? verified?.diagnostic : undefined
        if (diagnostics.checked && !diagnostic) return requireQuery
        const [id,log,aliases] = await host.start(Number(folderId),drafts.map(d=>[d.id,d.version]),check,game,
          verified?.hash,diagnostic)
        return {id,log,aliases}
      } catch (error) { selection = undefined; return '実行中止　'+String(error) }
    }
  } : linked
  const start = el('start') as HTMLButtonElement
  const halt = el('stop') as HTMLButtonElement
  const close = panel.querySelector('form button') as HTMLButtonElement
  const inspectScript = el('static') as HTMLButtonElement
  start.hidden = !runner?.canRun
  inspectScript.hidden = !runner
  const settings = el('settings') as HTMLFieldSetElement
  const folders = el('folders') as HTMLSelectElement
  const players = el('players') as HTMLSelectElement
  const refresh = el('refresh') as HTMLButtonElement
  const remove = el('remove') as HTMLButtonElement
  const summary = el('summary')
  const configStatus = (found:boolean) => found ? '設定ファイル config.dat を自動検出' :
    '設定ファイル config.dat が見つかりません。本体の config.exe で設定を保存し、「再検索」を押してください。別の場所にある場合は実行時に選べます。'
  // Keep hints inside the dialog so they do not cover the next control.
  const hints = Array.from(el('help').children) as HTMLElement[]
  let hovered:HTMLElement|undefined, focused:HTMLElement|undefined
  function showHint() {
    const current = hovered ?? focused ?? hints[0]
    for (const hint of hints) hint.hidden = hint !== current
  }
  for (const hint of hints) {
    const control = el(hint.id.slice('help-'.length))
    const area = control.closest('label') ?? control
    control.setAttribute('aria-describedby',hint.id)
    area.addEventListener('mouseenter',()=>{ hovered = hint; showHint() })
    area.addEventListener('mouseleave',()=>{ hovered = undefined; showHint() })
    control.addEventListener('focus',()=>{ hovered = undefined; focused = hint; showHint() })
    control.addEventListener('blur',()=>{ focused = undefined; showHint() })
  }
  panel.addEventListener('close',()=>{ hovered = focused = undefined; showHint() })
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
        notes.push('本体 th_dnh.exe',configStatus(!!data.config))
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
  const inputs = new Map<string,Registered>()
  const previous = new Map<string,string>()
  let configuration: Registered|null = null
  let changed = false
  async function remember(drop=false) {
    if (!host) return
    const key = folders.value
    const option = folders.selectedOptions[0]
    try {
      await host.remember(key ? Number(key) : null,drop ? null : players.value || null,drop)
      if (drop) {
        previous.delete(key)
        option.remove()
        folders.value = ''
        folders.title = folders.selectedOptions[0].text
      } else if (key && option.index>1) {
        folders.add(option,1)
        folders.value = key
      }
    } catch (error) { info.textContent = String(error) }
  }
  async function discover() {
    if (!host) return
    lockOperations(true)
    try {
      if (!initialized) {
        const [selected,items] = await host.history()
        const key = changed ? folders.value : selected===null ? '' : String(selected)
        folders.replaceChildren(new Option('毎回手動で選択',''))
        for (const [id,root,name] of items) {
          folders.add(new Option(root,String(id)))
          if (name!==null) previous.set(String(id),name)
        }
        folders.value = key
        folders.title = folders.selectedOptions[0]?.text ?? ''
        initialized = true
      }
      await scanInputs()
      if (changed) await remember()
      changed = false
    } catch (error) { summary.textContent = String(error) }
    finally { lockOperations(false) }
  }
  async function scanInputs() {
    if (!host) return
    const key = folders.value
    inputs.clear()
    configuration = null
    players.replaceChildren(new Option('実行時にファイルを選択…',''))
    remove.disabled = refresh.disabled = !key
    el('player-row').hidden = !key
    if (!key) {
      summary.textContent = '本体のあるフォルダを選択してください。履歴は最大8件です。'
      return
    }
    summary.textContent = '自機と設定を確認中…'
    try {
      const [list,config,partial] = await host.discover(Number(key))
      configuration = config
      for (const [id,stamp,name] of list) {
        inputs.set(id,[id,stamp])
        players.add(new Option(name,id))
      }
      const last = previous.get(key)
      const choice = last===undefined ? (list.length===1 && !partial ? list[0] : undefined)
        : list.find(item=>item[2]===last)
      players.value = choice?.[0] ?? ''
      previous.set(key,choice?.[2] ?? '')
      summary.textContent = '自機 '+list.length+' 件　'+configStatus(!!config)+
        (partial ? '　一部の候補を検索できませんでした。' : '')+
        (last && !players.value ? '　前回の自機が見つかりません。選び直してください。' : '')
    } catch (error) { summary.textContent = String(error); changed = false }
  }
  const prompt = info.textContent
  function selectCandidate(candidate?: EngineCandidate | null) {
    if (!host) return
    selection = undefined
    changed = !!candidate
    if (candidate) {
      const [id,root] = candidate
      const value = String(id)
      Array.from(folders.options).find(option=>option.value===value)?.remove()
      folders.add(new Option(root,value),1)
      if (folders.length > 9) { previous.delete(folders.options[9].value); folders.remove(9) }
      folders.value = value
    } else folders.value = ''
    folders.title = folders.selectedOptions[0].text
    if (!active) info.textContent = prompt
  }
  async function choose() {
    const candidate = await host!.choose()
    if (!candidate) {
      info.textContent = '選択を取り消しました。'
      return false
    }
    selectCandidate(candidate)
    await discover()
    lockOperations(true)
    return true
  }
  if (host) {
    settings.hidden = false
    settings.querySelector('legend')!.textContent = '本体・実行設定'
    remove.onclick = async () => {
      selection = undefined
      lockOperations(true)
      try { info.textContent = prompt; await remember(true); await scanInputs() }
      finally { lockOperations(false) }
    }
    refresh.onclick = () => discover()
    players.onchange = async () => {
      previous.set(folders.value,players.value ? players.selectedOptions[0].text : '')
      lockOperations(true)
      try { await remember() } finally { lockOperations(false) }
    }
    summary.textContent = 'フォルダ直下の th_dnh.exe が対象です。履歴は最大8件保持します。'
    check.textContent = '照合（起動なし）'
    query.textContent = '起動して照会…'
    folders.onchange = () => {
      selection = undefined
      changed = true
      folders.title = folders.selectedOptions[0].text
      info.textContent = prompt
      void discover()
    }
    el('add').onclick = async () => {
      lockOperations(true)
      try { await choose() }
      catch (error) { info.textContent = String(error) }
      finally { lockOperations(false) }
    }
  }
  let active:string|undefined
  panel.addEventListener('cancel',event=>{ if (close.disabled) event.preventDefault() })
  halt.onclick = async()=>{
    const id = active
    if (!runner || !id) return
    halt.disabled = true
    const sent = await runner.stop(id).catch(()=>false)
    if (active===id) info.textContent = sent ? '停止を要求しました。終了待ち…' : '停止を確認できません。本体を確認してください。'
  }
  start.onclick = ()=>begin(false)
  inspectScript.onclick = ()=>begin(true)
  function lockOperations(locked:boolean) {
    settings.disabled = locked
    for (const button of [open,follow,check,query,inspectScript,start,close]) button.disabled = locked
  }
  async function begin(staticOnly:boolean) {
    if (!runner || active || open.disabled || check.disabled) return
    stop()
    lockOperations(true)
    info.textContent = staticOnly ? '静的検査の準備中…' : '実行準備中…'
    try {
      if (host && !folders.value && !await choose()) return
      const verified = selection?.folder===folders.value ? selection : undefined
      const detailed = !!host && diagnostics.checked
      if (detailed && !verified?.diagnostic) { info.textContent = requireQuery; return }
      const result = await launch(runner,staticOnly,folders.value,!!verified?.hash)
      if (typeof result==='string') { info.textContent = result; return }
      active = result.id
      close.disabled = halt.disabled = false
      halt.hidden = staticOnly
      resetLog()
      logRun = result.id
      status.textContent = 'ログ作成待ち…'
      const location = detailed ? '診断 2　'+(staticOnly ? '静的検査' : '実行') : (staticOnly ? '静的検査ログ　' : '実行ログ　')+result.log
      const log = createRunLog(staticOnly,result.aliases,detailed ? 2 : 1)
      const converted = result.aliases?.length ?? 0
      const mode = converted ? 'UTF-16LE 一時変換 '+converted+' 件　' : ''
      info.textContent = mode+location
      let invalid = false
      for (;;) {
        const update = await runner.poll(result.id).catch(()=>null)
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
              if (detailed && final.verified) {
                // Jump links become available only with the verified process exit.
                list.replaceChildren()
                offset = 0
                more()
              }
              status.textContent = final.status+(final.verified ? '　終了コード照合済み' : '　未確認')
            }
          } catch { invalid = true }
          if (end) {
            more()
            if (offset===rows.length) list.scrollTop = list.scrollHeight
          } else el('more').hidden = offset>=rows.length
          if (invalid) status.textContent = 'ログ読込中止　'+(finished ? '終了コード '+(code ?? '不明') : '実行中')
          if (finished) {
            const failed = code===4 || code===3 || (!staticOnly && code===5)
            const hint = failed && !converted ? '文字コードの確認　原稿・include 先・自機が UTF-8 の場合は'+
              (host ? '「UTF-16LE に一時変換」をオンにして再試行してください。' : 'UTF-16LE（BOM 付き）のコピーを試してください。')+'　' : ''
            info.textContent = hint+mode+location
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
  return selectCandidate
}
