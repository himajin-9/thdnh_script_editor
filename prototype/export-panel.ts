import type { ExportResult, ExportSettings, Input } from './export-core'

type Session = Omit<ExportSettings,'mode'> & {
  context:string, ids:string[], versions:()=>{id:string,version:string}[],
  read:(path:string)=>Promise<Input|undefined>, verify:(disk:boolean)=>Promise<boolean>
}

export function setupExport(start:()=>Session, focus:()=>void, saveAnalysis?:NonNullable<Window['ph3']>['exportAnalysis']) {
  const el = (id:string) => document.getElementById('ai-'+id)!
  const panel = el('panel') as HTMLDialogElement
  const mode = el('mode') as HTMLSelectElement
  const accept = el('accept') as HTMLInputElement
  const copy = el('copy') as HTMLButtonElement
  const save = el('save') as HTMLButtonElement
  const cancel = el('cancel') as HTMLButtonElement
  const status = el('status')
  const page = el('page') as HTMLSelectElement
  let worker:Worker|undefined
  let session:Session|undefined
  let result:ExportResult|undefined
  let timer:number|undefined
  let writing = false
  const changed = '原稿・フォルダまたはファイルに変更があります。再確認して再生成してください。'

  function buttons() {
    copy.disabled = save.disabled = writing || !result || (!!result.unresolved.length && !accept.checked)
    cancel.disabled = !worker
  }
  function reset(message:string) {
    worker?.terminate()
    worker = session = result = undefined
    clearInterval(timer)
    writing = accept.checked = false
    el('consent').hidden = true
    page.hidden = true
    page.onchange = null
    page.replaceChildren()
    el('files').textContent = el('preview').textContent = ''
    status.textContent = message
    buttons()
  }
  async function valid(current:Session,disk:boolean) {
    if (current !== session || !panel.open) return false
    const ok = await current.verify(disk).catch(()=>false)
    if (current !== session || !panel.open) return false
    if (!ok) reset(changed)
    return ok
  }
  function show(data:ExportResult) {
    worker?.terminate()
    worker = undefined
    result = data
    const partial = data.unresolved.length > 0
    el('consent').hidden = !partial
    status.textContent = (partial ? '不完全：未解決 ' + data.unresolved.length + ' 件' : '生成完了') +
      '　' + data.files.length + ' ファイル　' + data.size.toLocaleString() + ' バイト　省略 ' +
      data.omitted.length + ' 件　警告 ' + data.warnings.length + ' 件'
    el('files').textContent = [
      ...data.files.map(f => f.id + ' ' + f.path + '　' + f.format + ' / ' + f.newline + '　' +
        f.bytes + ' B　世代 '+(f.profile.effective ?? '要確認') + (f.dirty ? '　未保存の編集を含む' : '')),
      ...data.warnings,
      ...[...data.unresolved,...data.omitted].map(i => i.from + ':' + i.line + ' ' + i.reason + ' ' + (i.target ?? '')),
      '出力 SHA-256 ' + data.sha256
    ].join('\n')
    // Bound DOM layout even for a multi-megabyte manifest or long single line.
    const offsets = [0]
    while (offsets[offsets.length-1] < data.text.length) {
      let end = Math.min(data.text.length,offsets[offsets.length-1]+65536)
      if (/[\uD800-\uDBFF]/.test(data.text[end-1])) end--
      page.add(new Option('プレビュー ' + offsets.length,String(offsets.length-1)))
      offsets.push(end)
    }
    page.hidden = offsets.length <= 2
    const preview = () => {
      const at = Number(page.value)
      el('preview').textContent = data.text.slice(offsets[at],offsets[at+1])
      el('preview').scrollTop = el('preview').scrollLeft = 0
    }
    page.onchange = preview
    preview()
    el('files').scrollTop = 0
    buttons()
  }
  function generate() {
    reset('生成中…')
    try {
      const current = session = start()
      const {root,context,encoding,dictionary,paths} = current
      el('root').textContent = 'ルート ' + root + '　フォルダ ' + context + '　BOM なし ' + (encoding==='auto' ? '自動判別' : encoding)
      const url = URL.createObjectURL(new Blob([EXPORT_WORKER],{type:'text/javascript'}))
      try { worker = new Worker(url) } finally { URL.revokeObjectURL(url) }
      const task = worker
      task.onerror = () => { if (task === worker) reset('生成処理に失敗しました。') }
      task.onmessage = async ({data}) => {
        if (task !== worker) return
        if (data.error) { reset(data.error); return }
        if (data.path !== undefined) {
          const input = await current.read(data.path).catch(()=>undefined)
          if (task === worker) task.postMessage({input})
        } else if (await valid(current,true)) show(data.result)
      }
      timer = window.setInterval(()=>void valid(current,false),400)
      task.postMessage({settings:{moduleRoot:current.moduleRoot,root,encoding,dictionary,paths,mode:mode.value}})
      buttons()
    } catch (error) { reset(String(error)) }
  }
  async function output(clipboard:boolean) {
    const current = session, data = result
    if (!current || !data || writing || (data.unresolved.length && !accept.checked)) return
    writing = true
    buttons()
    try {
      if (!await valid(current,true) || (data.unresolved.length && !accept.checked)) return
      let message:string
      if (clipboard) {
        await navigator.clipboard.writeText(data.text)
        message = 'コピーしました。'
      } else if (saveAnalysis) {
        message = await saveAnalysis(new TextEncoder().encode(data.text),current.ids,current.versions())
      } else {
        const link = document.createElement('a')
        link.href = URL.createObjectURL(new Blob([data.text],{type:'text/plain;charset=utf-8'}))
        link.download = 'ph3-analysis-' + crypto.randomUUID() + '.txt'
        link.click()
        setTimeout(()=>URL.revokeObjectURL(link.href),60000)
        message = 'ダウンロード先を確認してください。'
      }
      if (session === current) status.textContent = (data.unresolved.length ? '不完全　' : '') + message
    } catch (error) {
      if (session === current) status.textContent = typeof error==='string' ? error : '出力できません。権限や保存先を確認してください。'
    } finally {
      if (session === current) { writing = false; buttons() }
    }
  }
  el('export').onclick = () => {
    mode.value = 'expand'
    panel.showModal()
    generate()
  }
  mode.onchange = el('generate').onclick = generate
  cancel.onclick = () => reset('生成を中止しました。')
  accept.onchange = buttons
  copy.onclick = () => void output(true)
  save.onclick = () => void output(false)
  panel.onclose = () => { if (!panel.open) { reset(''); focus() } }
}
