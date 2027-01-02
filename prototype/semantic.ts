import { readMode } from './encoding'
import { catalog, setupDictionary } from './catalog'
import * as monaco from 'monaco-editor/editor/editor.api.js'
import type { Request } from './semantic-worker'
import { referencesAt, type Index } from './language'
import { setupReferences } from './references'
import { readSource } from './document'
import { setupAssistance } from './assistance'
import { categories } from './preferences'
import { contexts,source,type Context } from './generation-api'
import { entryAt, ranges, spacingEdits } from './qualified'
import { loopAt } from './do-while'
import { continueAt } from './loop-continue'
import { indexedAt, indexedOps } from './indexed-assignment'

type Tab = { key: string, label: HTMLButtonElement, file?: File, model: monaco.editor.ITextModel, external?:string }
type Pane = monaco.editor.IStandaloneCodeEditor
type Result = { revision: number, root: string, index?: Index, error?: string }

export function setupSemantics(panes: Pane[], active: () => Pane, tabs: Tab[], open: (file: File) => Promise<void>) {
  const references = setupReferences()
  const button = document.querySelector<HTMLButtonElement>('#symbols')!
  const generation = document.getElementById('generation')!
  const dialog = document.querySelector<HTMLDialogElement>('#symbols-panel')!
  const list = document.getElementById('symbols-list')!
  const context = document.querySelector<HTMLSelectElement>('#symbols-context')!
  const contextHint = document.getElementById('symbols-context-hint')!
  const requested = new WeakMap<monaco.editor.ITextModel,Context>()
  for (const [id,title] of Object.entries(contexts)) context.add(new Option(title,id))
  context.onchange = ()=>{
    const model = active().getModel()
    if (!model || context.disabled) return
    if (context.value) requested.set(model,context.value as Context)
    else requested.delete(model)
    schedule()
  }
  const encoding = document.querySelector<HTMLSelectElement>('#encoding')!
  const annotated = new Set<monaco.editor.ITextModel>()
  const severity = {エラー:monaco.MarkerSeverity.Error, 警告:monaco.MarkerSeverity.Warning, 参考:monaco.MarkerSeverity.Info}
  const marks = panes.map(p => p.createDecorationsCollection())
  let moduleRoot:string|undefined
  const paths = new Map<File,string>()
  const results = new Map<string,Result>()
  const url = URL.createObjectURL(new Blob([SEMANTIC_WORKER], {type:'text/javascript'}))
  let worker: Worker | undefined
  let pending = 0, revision = 0, timer = 0
  const pathOf = (tab: Tab) => (tab.file && paths.get(tab.file)) || ':' + tab.key
  function root(pane: Pane) {
    const tab = tabs.find(t => t.model === pane.getModel())
    return tab && pathOf(tab)
  }
  const waiting = new Set<() => void>()
  function wake() {
    for (const resolve of waiting) resolve()
    waiting.clear()
  }
  async function lookup(model: monaco.editor.ITextModel) {
    const tab = tabs.find(t => t.model === model)
    if (!tab || !panes.some(p => p.getModel() === model)) return
    const key = pathOf(tab)
    const version = revision
    if (!results.has(key)) await new Promise<void>(resolve => waiting.add(resolve))
    if (version === revision) return results.get(key)?.index
  }
  setupDictionary(schedule)
  for (const id of ['dict-panel','api-panel','symbols-panel','migration']) {
    document.getElementById(id)!.addEventListener('close', () => active().focus())
  }
  const showAPI = setupAssistance(lookup)
  const api = document.querySelector<HTMLButtonElement>('#api')!
  api.onclick = () => showAPI(results.get(root(active()) ?? '')?.index)
  async function jump(pane: Pane, index: Index, target: {path:string,start:number,physicalWidth?:number}, name?: string) {
    if (target.path !== index.root) {
      const file = Array.from(paths).find(([,path]) => path === target.path)?.[0]
      if (!file) return
      await open(file)
    }
    const model = pane.getModel()
    if (!model || pane !== active() || root(pane) !== target.path) return
    const pos = model.getPositionAt(target.start)
    if (target.physicalWidth) name=name?.slice(0,target.physicalWidth)
    if (name && (indexedOps.has(name) || indexedOps.has(name+'=')
        ? model.getLineContent(pos.lineNumber).slice(pos.column-1,pos.column-1+name.length)
        : model.getWordAtPosition(pos)?.word) !== name) {
      document.getElementById('status')!.textContent = '位置が変わりました。再解析後にお試しください。'
      return
    }
    pane.setPosition(pos)
    pane.revealPositionInCenter(pos)
    pane.focus()
  }
  async function readText(path: string) {
    const tab = tabs.find(t => pathOf(t) === path)
    if (tab) return tab.model.getValue(monaco.editor.EndOfLinePreference.LF)
    const file = Array.from(paths).find(([,p]) => p === path)?.[0]
    if (!file || file.size > 4 * 1024 * 1024) return
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      return readSource(bytes, readMode()).text.replace(/\r\n?/g, '\n')
    } catch { return }
  }
  async function findReferences(pane: Pane) {
    const model = pane.getModel()
    const pos = pane.getPosition()
    const tab = tabs.find(t => t.model === model)
    if (!model || !pos || !tab) return
    const version = revision
    const index = await lookup(model)
    if (version !== revision || pane !== active() || pane.getModel() !== model ||
        !pane.getPosition()?.equals(pos) || document.querySelector('dialog[open]')) return
    const result = index && referencesAt(index, model.getOffsetAt(pos))
    if (!index || !result?.entries.length) {
      document.getElementById('status')!.textContent = !index ? '解析結果を取得できません。' :
        !result ? '参照を調べる名前にカーソルを置いてください。' :
        '定義を特定できないため参照を検索できません。'
      return
    }
    references.show(result.target, result.entries, index.root, tab.label.title, readText,
      row => { void jump(pane, index, row, row.name.split('::')[0]) })
  }
  async function definition(pane: Pane) {
    const model = pane.getModel()
    const pos = pane.getPosition()
    if (!model || !pos) return
    const offset = model.getOffsetAt(pos)
    const index = await lookup(model)
    if (!index || pane !== active() || pane.getModel()!==model || !pane.getPosition()?.equals(pos)) return
    const assignment = indexedAt(index,offset)
    if (assignment) {
      const {head,array,overload} = assignment
      if (overload) return jump(pane,index,overload,indexedOps.get(head.word)![0])
      if (array.definition) return jump(pane,index,array.definition,array.name==='result'?undefined:array.name)
    }
    const loop = continueAt(index,offset) ?? loopAt(index,offset)
    if (loop?.target) return jump(pane,index,loop.target,loop.target.word)
    const entry = entryAt(index,offset)
    if (entry?.definition) {
      await jump(pane,index,entry.definition,entry.name === 'result' && !entry.constant ? undefined : entry.name)
    } else if (entry?.api) {
      showAPI(index,entry.name)
    } else {
      document.getElementById('status')!.textContent = entry?.kind === 'builtin' || entry?.kind === 'constant'
        ? '本体の組み込み名です' : '定義元を特定できません'
    }
  }
  for (const pane of panes) pane.onKeyDown(event => {
    if (event.keyCode !== monaco.KeyCode.F12 || event.browserEvent.isComposing) return
    event.preventDefault()
    if (event.shiftKey) void findReferences(pane)
    else void definition(pane)
  })
  document.getElementById('references')!.onclick = () => findReferences(active())
  document.getElementById('references-panel')!.addEventListener('close', () => active().focus())
  document.getElementById('definition')!.onclick = () => definition(active())
  function refresh() {
    const key = root(active())
    const result = results.get(key ?? '')
    api.disabled = !!key && !result
    const index = result?.index
    button.disabled = !index
    generation.textContent = !index ? '' : index.context && index.context!=='common' ?
      '世代 '+index.generation+'・'+contexts[index.context] : index.generation === 3 ? '世代 3' :
      index.generation === 4 ? '世代 4（辞書未照合）・共通のみ' : '世代を確認'
    generation.title = index?.context ? '辞書 v2　'+contexts[index.context]+'　'+source.commit+
      '\n本体への照会は別途必要です。原稿の種類は「識別子」で確認できます。' :
      'このタブの実効世代です。include 先は親の世代を継承します。'
    if (index?.generation===4) generation.title += '\n本体連携の照会で do-while は L-01、continue は L-02、単添字複合代入は L-05 前半、const・enum は L-03、Random::Real・Random::Int は A-01、Move::SetVelocity は A-02、Render::SetTransform は A-03、プレイモードと攻撃終了は B1、タスクグループ（Task::）は B2、演出待機（Attack::WaitForEffect）は B3 の対応を確認してください。'
    button.textContent = index ? '識別子 ' + index.entries.length +
      (index.notes.length ? '  ·  要確認 ' + index.notes.length : '') : result?.error || '解析中…'
  }
  button.onclick = () => {
    const pane = active()
    const index = results.get(root(pane) ?? '')?.index
    if (!index) return
    const model = pane.getModel()
    if (!model) return
    context.disabled = !!index.header || !index.generation
    context.value = index.header ?? requested.get(model) ?? ''
    contextHint.textContent = index.context ?
      '本体辞書 v2　世代 '+index.generation+'　'+contexts[index.context]+'　'+source.commit.slice(0,8)+
        (index.header ? '（ヘッダーから判定）' : '（このタブの解析のみ）') :
      !index.generation ? '世代を確認してください。' : '選択中の従来辞書を使います。'
    showSpacing(pane,model,index)
    list.replaceChildren()
    const rows = [
      ...index.notes.map(note => ({...note, label:note.level + '　' + note.message + (note.code ? '　'+note.code : '')})),
      ...index.entries.filter(e => e.role === 'declaration' || e.kind === 'unresolved' || e.parts)
        .map(e => ({...e, label:(e.kind === 'unresolved' ? '参考　' : '') + (e.constant?.form==='enum'?'列挙子':categories[e.kind]) + '  ' + e.name})),
      ...index.loops.flatMap(({head,test})=>test ? [
        {...head,label:'do-while　本文',expected:head.word},
        {...test,label:'do-while　条件',expected:test.word}
      ] : []),
      ...index.continues.flatMap(({head,target})=>target ? [
        {...head,label:'continue → '+target.word+'（'+(target.path===head.path?'':target.path+' ')+target.line+' 行）',expected:head.word}
      ] : []),
      ...index.assignments.map(({head,array})=>({
        ...head,label:'単添字複合代入　'+array.name+'[…] '+head.word,expected:head.word.slice(0,head.physicalWidth)
      }))
    ]
    for (const row of rows.slice(0,500)) {
      const local = row.path === index.root
      const item = document.createElement('button')
      item.textContent = (local ? '' : row.path + '  ') + row.line + ' 行　' + row.label
      item.onclick = () => {
        dialog.close()
        void jump(pane,index,row,'expected' in row ? row.expected : undefined)
      }
      list.append(item)
    }
    if (!rows.length) list.append('宣言・未解決の識別子・確認項目はありません。')
    if (rows.length > 500) list.append('先頭500件を表示しています。')
    dialog.showModal()
  }
  function showSpacing(pane:Pane,model:monaco.editor.ITextModel,index:Index) {
    const preview = document.getElementById('spacing-preview')!
    const apply = document.querySelector<HTMLButtonElement>('#spacing-apply')!
    const group = document.querySelector<HTMLDetailsElement>('#symbols-spacing')!
    group.open = false
    group.hidden = index.generation!==4
    apply.onclick = null
    if (group.hidden) return
    const tab = tabs.find(t=>t.model===model)
    const version = model.getVersionId()
    const changes = spacingEdits(index,model.getValue(monaco.editor.EndOfLinePreference.LF))
    const blocked = ()=>!tab || !!tab.external || pane.getOption(monaco.editor.EditorOption.readOnly)
    const message = blocked() ? '読み取り専用または外部変更のため適用できません。' :
      index.notes.some(n=>n.level==='エラー') ? '先にエラーを確認してください。' :
      !changes.length ? '整形できる空白はありません。' : ''
    apply.disabled = !!message
    preview.textContent = message || changes.map(c=>c.line+' 行　'+c.before+' → '+c.after).join('\n')
    apply.textContent = 'このタブに適用（'+changes.length+' 件）'
    apply.onclick = ()=>{
      if (apply.disabled || blocked() || active()!==pane || pane.getModel()!==model ||
          model.getVersionId()!==version || results.get(index.root)?.index!==index) return
      const edits = changes.map(c=>({range:monaco.Range.fromPositions(model.getPositionAt(c.from),
        model.getPositionAt(c.to)),text:c.after}))
      // A shifted range can point at an identical name inside a string.
      if (model.getEOL()!=='\n' || edits.some(({range},i)=>model.getValueInRange(range)!==changes[i].before)) {
        apply.disabled = true
        preview.textContent = '本文がプレビューと一致しないため、整形をすべて中止しました。'
        return
      }
      dialog.close()
      pane.pushUndoStop()
      pane.executeEdits('ph3-spacing',edits)
      pane.pushUndoStop()
      pane.focus()
    }
  }
  function receive({data}: MessageEvent<Result>) {
    if (data.revision !== revision) return
    const start = performance.now()
    pending--
    results.set(data.root,data)
    if (!pending) wake()
    const index = data.index
    panes.forEach((pane,i) => {
      const model = pane.getModel()
      if (!index || !model || root(pane) !== data.root) return
      if (!annotated.has(model)) {
        const diagnostics = index.notes.filter(n => n.path === data.root).slice(0,500).map(note => {
          const pos = model.getPositionAt(note.start)
          return {severity:severity[note.level], message:note.message, source:'ph3',
            startLineNumber:pos.lineNumber, startColumn:pos.column,
            endLineNumber:pos.lineNumber, endColumn:pos.column+(note.length ?? 1)}
        })
        monaco.editor.setModelMarkers(model,'ph3',diagnostics)
        annotated.add(model)
      }
      const decorations = index.entries.filter(e => e.path === data.root).flatMap(e => ranges(e).map(([from,to])=>({
        range: monaco.Range.fromPositions(model.getPositionAt(from),model.getPositionAt(to)),
        options: {inlineClassName:'ph3-sem-' + e.kind}
      })))
      const heads = [...index.loops,...index.continues,...index.assignments].map(row=>row.head)
      for (const head of [...index.constantHeads,...heads]) {
        if (head.path!==data.root) continue
        decorations.push({
          range:monaco.Range.fromPositions(model.getPositionAt(head.start),model.getPositionAt(head.start+(head.physicalWidth ?? head.word.length))),
          options:{inlineClassName:'ph3-sem-keyword'}
        })
      }
      marks[i].set(decorations)
    })
    refresh()
    performance.clearMeasures('ph3-symbols')
    performance.measure('ph3-symbols', {start})
  }
  function analysisRequest(roots:string[]):Request {
    return {
      catalog:catalog.names, revision, roots, moduleRoot, encoding:readMode(),
      contexts:new Map(tabs.flatMap(tab=>{
        const id = requested.get(tab.model)
        return id ? [[pathOf(tab),id] as const] : []
      })),
      open: tabs.filter(t => roots.includes(pathOf(t)) || (t.file && paths.has(t.file))).map(t => ({
        path:pathOf(t), version:t.key + ':' + t.model.getVersionId(),
        text:t.model.getValueLength() > 250000 ? null : t.model.getValue(monaco.editor.EndOfLinePreference.LF)
      }))
    }
  }

  // Run the same indexer in a disposable worker. Its hypothetical version and
  // cached include profiles must never reach normal editing or diagnostics.
  function migration() {
    const path = root(active())
    const index = path && results.get(path)?.index
    if (!index) throw Error('原稿の解析が終わってから、もう一度お試しください。')
    if (index.generation===3 && !catalog.names.standard)
      throw Error('世代 3 の移行には「辞書」で標準辞書を選んでください。')
    const current = () => path===root(active()) && results.get(path)?.index===index
    const analyze = (text:string, signal:AbortSignal) => new Promise<Index>((resolve,reject)=>{
      const data = analysisRequest([path])
      data.open.find(file=>file.path===path)!.text=text
      data.folder=Array.from(paths, ([file,path])=>({file,path}))
      const preview = new Worker(url)
      function finish(error?:string, result?:Index) {
        preview.terminate()
        clearTimeout(timer)
        signal.removeEventListener('abort',abort)
        if (result && current()) resolve(result)
        else reject(Error(error || '原稿が変わりました。もう一度開いてください。'))
      }
      const abort = ()=>finish()
      const timer = window.setTimeout(()=>finish('解析時間の上限を超えました。'),15000)
      signal.addEventListener('abort',abort)
      preview.onmessage = ({data}:MessageEvent<Result>)=>finish(data.error,data.index)
      preview.onerror = ()=>finish('移行後の原稿を解析できません。')
      preview.postMessage(data)
    })
    const manual=requested.get(active().getModel()!)
    function inherit(model:monaco.editor.ITextModel) {
      if (manual) requested.set(model,manual)
    }
    return {index,current,analyze,inherit}
  }

  function schedule() {
    revision++
    references.close()
    wake()
    clearTimeout(timer)
    if (dialog.open) dialog.close()
    if (pending) {
      worker?.terminate()
      worker = undefined
      pending = 0
    }
    for (const model of annotated) {
      if (!model.isDisposed()) monaco.editor.setModelMarkers(model,'ph3',[])
    }
    annotated.clear()
    results.clear()
    marks.forEach(m => m.clear())
    refresh()
    timer = window.setTimeout(() => {
      const roots = [...new Set(panes.map(root).filter((p): p is string => !!p))]
      if (!roots.length) return
      const request = analysisRequest(roots)
      if (!worker) {
        request.folder = Array.from(paths, ([file,path]) => ({file,path}))
        worker = new Worker(url)
        worker.onmessage = receive
        worker.onerror = event => {
          if (event.currentTarget !== worker) return
          worker.terminate()
          worker = undefined
          for (const pane of panes) {
            const path = root(pane)
            if (path && !results.has(path)) results.set(path, {
              revision, root: path, error: '解析を開始できませんでした'
            })
          }
          pending = 0
          refresh()
          wake()
        }
      }
      pending = roots.length
      worker.postMessage(request)
    },120)
  }
  panes.forEach(p => p.onDidChangeModel(schedule))
  encoding.addEventListener('change', schedule)
  function dependencies() {
    const used = new Set(Array.from(results.values()).flatMap(r => r.index?.edges.map(e => e.to) ?? []))
    return Array.from(paths).filter(([,path]) => used.has(path)).map(([file]) => file)
  }
  return {schedule, refresh, dependencies, migration, setFolder(files: File[], base?:string) {
    moduleRoot = base
    paths.clear()
    for (const file of files) paths.set(file,file.webkitRelativePath.split('/').slice(1).join('/'))
    worker?.terminate()
    worker = undefined
    schedule()
  }}
}
