import { readMode } from './encoding'
import { catalog, setupDictionary } from './catalog'
import * as monaco from 'monaco-editor/editor/editor.api.js'
import type { Request } from './semantic-worker'
import { referencesAt, type Index } from './language'
import { setupReferences } from './references'
import { readSource } from './document'
import { setupAssistance } from './assistance'
import { categories } from './preferences'

type Tab = { key: string, label: HTMLButtonElement, file?: File, model: monaco.editor.ITextModel }
type Pane = monaco.editor.IStandaloneCodeEditor
type Result = { revision: number, root: string, index?: Index, error?: string }

export function setupSemantics(panes: Pane[], active: () => Pane, tabs: Tab[], open: (file: File) => Promise<void>) {
  const references = setupReferences()
  const button = document.querySelector<HTMLButtonElement>('#symbols')!
  const dialog = document.querySelector<HTMLDialogElement>('#symbols-panel')!
  const list = document.getElementById('symbols-list')!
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
  for (const id of ['dict-panel','api-panel']) {
    document.getElementById(id)!.addEventListener('close', () => active().focus())
  }
  setupAssistance(lookup)
  async function jump(pane: Pane, index: Index, target: {path:string,start:number}, name?: string) {
    if (target.path !== index.root) {
      const file = Array.from(paths).find(([,path]) => path === target.path)?.[0]
      if (!file) return
      await open(file)
    }
    const model = pane.getModel()
    if (!model || pane !== active() || root(pane) !== target.path) return
    const pos = model.getPositionAt(target.start)
    if (name && model.getWordAtPosition(pos)?.word !== name) {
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
      row => { void jump(pane, index, row, row.name) })
  }
  async function definition(pane: Pane) {
    const model = pane.getModel()
    const pos = pane.getPosition()
    if (!model || !pos) return
    const offset = model.getOffsetAt(pos)
    const index = await lookup(model)
    if (!index || pane !== active() || !pane.getPosition()?.equals(pos)) return
    const entry = index.entries.find(e => e.path === index.root && e.start <= offset && offset <= e.start + e.name.length)
    if (entry?.definition) {
      await jump(pane,index,entry.definition,entry.name === 'result' ? undefined : entry.name)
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
    const result = results.get(root(active()) ?? '')
    const index = result?.index
    button.disabled = !index
    button.textContent = index ? '識別子 ' + index.entries.length +
      (index.notes.length ? '  ·  要確認 ' + index.notes.length : '') : result?.error || '解析中…'
  }
  button.onclick = () => {
    const pane = active()
    const index = results.get(root(pane) ?? '')?.index
    if (!index) return
    list.replaceChildren()
    const rows = [
      ...index.notes.map(note => ({...note, label:note.level + '　' + note.message})),
      ...index.entries.filter(e => e.role === 'declaration' || e.kind === 'unresolved')
        .map(e => ({...e, label:(e.kind === 'unresolved' ? '参考　' : '') + categories[e.kind] + '  ' + e.name}))
    ]
    for (const row of rows.slice(0,500)) {
      const local = row.path === index.root
      const item = document.createElement('button')
      item.textContent = (local ? '' : row.path + '  ') + row.line + ' 行　' + row.label
      item.onclick = () => {
        dialog.close()
        void jump(pane,index,row)
      }
      list.append(item)
    }
    if (!rows.length) list.append('宣言・未解決の識別子・確認項目はありません。')
    if (rows.length > 500) list.append('先頭500件を表示しています。')
    dialog.showModal()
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
      marks[i].set(index.entries.filter(e => e.path === data.root).map(e => ({
        range: monaco.Range.fromPositions(model.getPositionAt(e.start), model.getPositionAt(e.start+e.name.length)),
        options: {inlineClassName:'ph3-sem-' + e.kind}
      })))
    })
    refresh()
    performance.clearMeasures('ph3-symbols')
    performance.measure('ph3-symbols', {start})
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
      const request: Request = {
        catalog:catalog.names, revision, roots, moduleRoot, encoding:readMode(),
        open: tabs.filter(t => roots.includes(pathOf(t)) || (t.file && paths.has(t.file))).map(t => ({
          path:pathOf(t), version:t.key + ':' + t.model.getVersionId(),
          text:t.model.getValueLength() > 250000 ? null : t.model.getValue(monaco.editor.EndOfLinePreference.LF)
        }))
      }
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
  return {schedule, refresh, dependencies, setFolder(files: File[], base?:string) {
    moduleRoot = base
    paths.clear()
    for (const file of files) paths.set(file,file.webkitRelativePath.split('/').slice(1).join('/'))
    worker?.terminate()
    worker = undefined
    schedule()
  }}
}
