import { setupContextHelp } from './context-help'
import { readMode, conversionHelp } from './encoding'
import { version as appVersion } from './package.json'
import { setupEngine, type EngineCandidate } from './engine-panel'
import { diagnosticFile } from './engine-log'
import { rangeOn, type Origin } from './diagnostics'
import { setupAssets } from './asset-preview'
import { setupExport } from './export-panel'
import type { Input } from './export-core'
import { catalog } from './catalog'
import 'monaco-editor/nls/lang/ja.js'
import 'monaco-editor/features/codicon/register.js'
import * as monaco from 'monaco-editor/editor/editor.api.js'
import { setupColorPicker } from './color-picker'
import { setupVector } from './vector-panel'
import 'monaco-editor/editor/browser/coreCommands.js'
import 'monaco-editor/editor/contrib/find/browser/findController.js'
import 'monaco-editor/editor/contrib/comment/browser/comment.js'
import 'monaco-editor/editor/contrib/linesOperations/browser/linesOperations.js'
import 'monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching.js'
import 'monaco-editor/editor/contrib/folding/browser/folding.js'
import 'monaco-editor/editor/contrib/multicursor/browser/multicursor.js'
import 'monaco-editor/editor/contrib/clipboard/browser/clipboard.js'
import 'monaco-editor/editor/contrib/indentation/browser/indentation.js'
import { readSource, exportBytes, type Source } from './document'
import { setupSettings } from './settings'
import { setupTree } from './workspace'
import { storeDraft, listDrafts } from './drafts'
import { setupSearch } from './grep'
import { setupSemantics } from './semantic'
import { inspectVersion, resolveVersion } from './script-version.cjs'
import { setupSnippets } from './snippets'
import { setupComparison } from './comparison'
import { setupMigration } from './migration-panel'
import { checkChild } from './migration'
import { setupNavigation } from './navigation'
import sample from './sample.txt'

const editorWorkerUrl = URL.createObjectURL(new Blob([EDITOR_WORKER], { type: 'text/javascript' }))
self.MonacoEnvironment = { getWorker: () => new Worker(editorWorkerUrl) }

declare const TAURI_VERSION: string

// Only the native picker grants access. No path crosses the IPC boundary.
async function invoke<T>(command:string, payload:object, options?:{headers:Record<string,string>}):Promise<T> {
  const host = (window as Window & {
    __TAURI_INTERNALS__?: { invoke<T>(command:string, payload:object, options?:object): Promise<T> }
  }).__TAURI_INTERNALS__
  if (!host) throw Error('Windows 保存機能を利用できません。')
  return options ? host.invoke(command,payload,options) : host.invoke(command,payload)
}

function outputPayload(bytes:Uint8Array,ids:string[],versions:{id:string,version:string}[] = []) {
  const header = new TextEncoder().encode(JSON.stringify([ids,versions.map(v=>[v.id,v.version])])+'\n')
  const payload = new Uint8Array(header.length+bytes.length)
  payload.set(header)
  payload.set(bytes,header.length)
  return payload
}

const windowsFiles = TAURI_VERSION ? {
  async saveCopy(bytes:Uint8Array,ids:string[]):Promise<{message:string,id?:string,stamp?:string,name?:string}> {
    const saved = await invoke<[string,string,string] | null>('save_new_copy',outputPayload(bytes,ids))
    if (!saved) return {message:'保存をキャンセルしました。'}
    const [id,stamp,name] = saved
    return {id,stamp,name,message:'コピーを保存しました。編集対象を '+name+' に切り替えました。'}
  },
  async exportAnalysis(bytes:Uint8Array,ids:string[],versions:{id:string,version:string}[]) {
    return await invoke<boolean>('export_analysis',outputPayload(bytes,ids,versions))
      ? '解析用テキストを保存しました。' : '保存をキャンセルしました。'
  },
  async open(backup:boolean) {
    const result = await invoke<[string,string,string,number[]] | null>('open_document',{backup})
    if (!result) return
    const [id, stamp, name, data] = result
    return {id, stamp, name, bytes:new Uint8Array(data)}
  },
  async diagnostic(id:string,path:string) {
    const result = await invoke<[string,string,string,number[],string|null] | null>('diagnostic_source',{id,path})
    if (!result) return
    const [key,stamp,name,data,digest] = result
    return {id:key,stamp,name,bytes:new Uint8Array(data),digest}
  },
  stamp: (id:string) => invoke<string>('document_stamp',{id}),
  reload: (id:string) => invoke<[string,number[]]>('reload_document',{id}),
  async overwrite(id:string, original:Uint8Array, bytes:Uint8Array, keep:number, stamp:string) {
    const payload = new Uint8Array(original.length + bytes.length)
    payload.set(original)
    payload.set(bytes,original.length)
    const [next, clean] = await invoke<[string,boolean]>('overwrite_document',payload,{headers:{
      'document-id':id, 'document-stamp':stamp, 'original-length':String(original.length), 'history-limit':String(keep)
    }})
    return {stamp:next, message:clean ? '保存しました' : '保存しました（古い履歴の整理に失敗）'}
  }
} : undefined
const disk = windowsFiles ?? window.ph3

// Lexical colors remain available during analysis.
monaco.languages.register({ id: 'ph3' })
monaco.languages.setMonarchTokensProvider('ph3', {
  tokenizer: {
    root: [
      [/\/\/.*/, 'comment'],
      [/\/\*/, 'comment', '@block'],
      [/"(?:[^"\\]|\\.)*"?/, 'string'],
      [/'(?:[^'\\]|\\.)*'?/, 'string'],
      [/[#@][\w\u3000-\u9fff]+/, 'type.identifier'],
      [/\b(?:function|task|sub|let|var|local|return|if|else|loop|yield|while|alternative|case|others|break|times|ascent|descent|in|real)\b/, 'keyword'],
      [/\b\d+(?:\.\d+)?\b/, 'number']
    ],
    block: [[/\*\//, 'comment', '@pop'], [/[^*]+/, 'comment'], [/\*/, 'comment']]
  }
})

const byId = (id: string) => document.getElementById(id)!
const file = byId('file') as HTMLInputElement
const status = byId('status')
const replace = byId('replace') as HTMLButtonElement
monaco.languages.setLanguageConfiguration('ph3', {
  wordPattern: /[\p{L}_][\p{L}\p{Nd}_]*/gu,
  comments: { lineComment: '//', blockComment: ['/*', '*/'] },
  brackets: [['{','}'], ['(',')'], ['[',']']],
  autoClosingPairs: [
    {open:'{', close:'}'}, {open:'(', close:')'}, {open:'[', close:']'},
    {open:'"', close:'"', notIn:['string', 'comment']}
  ]
})

const createPane = (id: string) => monaco.editor.create(byId(id), {
  // In Monaco 0.58, EditContext can retain duplicate preedit text. Let WebView2
  // use the textarea's native selection for both composition and reconversion.
  ...(TAURI_VERSION ? { editContext: false } : {}),
  wordBasedSuggestions: "off", quickSuggestionsDelay: 180,
  suggest: { selectionMode: 'never' },
  model: null, detectIndentation: false, theme: 'vs-dark', automaticLayout: true,
  minimap: { enabled: false }, fontSize: 16, lineHeight: 26,
  padding: { top: 16 }, tabSize: 2, ariaLabel: 'スクリプト'
})
const left = createPane('left')
const right = createPane('right')
let editor = left

type Tab = {
  model: monaco.editor.ITextModel
  name: string
  file?: File
  source: Source
  saved: string | null
  key: string
  timer?: number
  recorded?: boolean
  id?: string
  stamp?: string
  external?: string
  views: Map<typeof left, monaco.editor.ICodeEditorViewState | null>
  item: HTMLDivElement
  label: HTMLButtonElement
}

const tabs: Tab[] = []
// Store only user-selected files, never models, edits, or persistent paths.
let recent: File[] = []
function remember(file: File) {
  if (stale.has(file) || (file.webkitRelativePath && !folder.includes(file))) return
  const id = identities.get(file)?.id
  recent = [file,...recent.filter(f => f !== file && (!id || identities.get(f)?.id !== id))].slice(0,20)
}
let current: Tab | undefined
let busy = false
let untitled = 0
const indent = setupSettings([left, right], () => tabs.map(tab => tab.model), () => editor.focus())
setupSnippets(() => editor)
setupColorPicker(() => editor, () => busy)
setupVector(() => editor.focus())
const semantics = setupSemantics([left, right], () => editor, tabs, async file => { await openFiles([file]) })
const value = (tab: Tab) => tab.model.getValue(monaco.editor.EndOfLinePreference.LF)
const dirty = (tab: Tab) => value(tab) !== tab.saved

if (TAURI_VERSION) {
  // A wrapping footer changes pane height and Monaco ends the drag. Reserve
  // space for line, column and line count (up to 7 digits each at 4 MiB).
  const position = byId('position')
  position.style.minWidth = 'min(100%, calc(8em + 21ch))'
  position.style.textAlign = 'right'
}

function updatePosition() {
  const pos = editor.getPosition()
  if (!pos || !current) return
  document.querySelector('output')!.textContent =
    pos.lineNumber + ' 行 ' + pos.column + ' 列  ·  全 ' + current.model.getLineCount() + ' 行'
}

const reload = byId('reload') as HTMLButtonElement
function updateReload(tab: Tab) {
  if (windowsFiles) byId('mode').textContent = tab.id ? 'Windows · 上書き対応' : 'Windows · 初回は別名保存'
  reload.hidden = !tab.file && !tab.id
  reload.textContent = tab.external ? tab.external + (dirty(tab) ? '・競合' : '・再読込') : '再読込'
  reload.title = dirty(tab) ? '編集を保護中。先に別名保存してください。' :
    windowsFiles && tab.id ? '開いた原稿を再読込' : '同じ原稿を選び直して確認'
  reload.disabled = dirty(tab)
}

function updateName(tab: Tab) {
  if (tab === current) updateReload(tab)
  tab.label.textContent = tab.name + (dirty(tab) ? ' ●' : '') + (tab.external ? ' ⚠' : '')
}

function attach(pane: typeof left, tab?: Tab) {
  const old = tabs.find(t => t.model === pane.getModel())
  if (old === tab && pane.getModel() === (tab?.model ?? null)) return
  if (old) old.views.set(pane, pane.saveViewState())
  pane.setModel(tab?.model ?? null)
  if (tab) {
    pane.updateOptions({ readOnly: tab.source.newline === '混在' })
    const state = tab.views.get(pane)
    if (state) pane.restoreViewState(state)
  }
}

function selectPane(pane: typeof left) {
  const tab = tabs.find(t => t.model === pane.getModel())
  if (!tab) return
  editor = pane
  current?.item.classList.remove('active')
  current?.label.removeAttribute('aria-current')
  current = tab
  updateReload(tab)
  semantics.refresh()
  tab.item.classList.add('active')
  tab.label.setAttribute('aria-current', 'page')
  tab.item.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  for (const [side, view] of [['left', left], ['right', right]] as const) {
    byId(side).classList.toggle('focused', pane === view)
    byId(side + '-title').textContent = tabs.find(t => t.model === view.getModel())?.name || ''
  }
  replace.disabled = tab.source.newline === '混在'
  byId('path').textContent = tab.label.title
  byId('format').textContent = tab.source.format + '  ·  改行 ' + tab.source.newline
  status.textContent = replace.disabled ? '混在改行のため読み取り専用' : ''
  updatePosition()
}

function activate(tab: Tab) {
  attach(editor, tab)
  selectPane(editor)
  editor.focus()
}

for (const pane of [left, right]) {
  if (TAURI_VERSION) pane.onDidCompositionStart(() => pane.trigger('ime', 'hideSuggestWidget', {}))
  pane.onDidFocusEditorText(() => { if (pane !== editor) selectPane(pane) })
  pane.onDidChangeCursorPosition(() => { if (pane === editor) updatePosition() })
}
byId('split').onclick = () => {
  if (!current) return
  const split = byId('panes').classList.toggle('split')
  byId('split').textContent = split ? '分割解除' : '左右分割'
  byId('split').setAttribute('aria-pressed', String(split))
  if (split) {
    attach(right, current)
    selectPane(right)
  } else {
    attach(left, current)
    attach(right)
    selectPane(left)
  }
  editor.focus()
}

function closeTab(tab: Tab) {
  if (busy || (dirty(tab) && !confirm(tab.name + ' の変更を破棄しますか？'))) return
  if (tab.file && !tab.external) remember(tab.file)
  snapshot(tab, true)
  const index = tabs.indexOf(tab)
  tabs.splice(index, 1)
  tab.item.remove()
  if (current === tab) {
    current = undefined
    if (tabs.length) activate(tabs[Math.min(index, tabs.length - 1)])
    else newDocument()
  }
  for (const pane of [left, right]) {
    if (pane.getModel() === tab.model) attach(pane, current)
  }
  selectPane(editor)
  tab.model.dispose()
  invalidate()
}

function show(source: Source, name: string, input?: File, restored = false) {
  const saved = source.text.replace(/\r\n?/g, '\n')
  const model = monaco.editor.createModel(saved, 'ph3')
  // With no line breaks Monaco defaults to the OS ending. Keep offsets in
  // sync with the LF analysis text. Source still owns the file's line endings.
  model.setEOL(monaco.editor.EndOfLineSequence.LF)
  model.updateOptions({ tabSize: indent() })
  const item = document.createElement('div')
  const label = document.createElement('button')
  const close = document.createElement('button')
  const tab: Tab = { views: new Map(), source, model, saved: restored ? null : saved, key: crypto.randomUUID(), name, file: input, item, label }
  if (input) {
    Object.assign(tab, identities.get(input))
    tab.file = folderFile(tab) ?? input
    recent = recent.filter(f => f !== tab.file && (!tab.id || identities.get(f)?.id !== tab.id))
  }
  label.title = tab.file?.webkitRelativePath || name
  label.onclick = () => activate(tab)
  close.textContent = '×'
  close.setAttribute('aria-label', name + ' を閉じる')
  close.onclick = () => closeTab(tab)
  item.append(label, close)
  document.querySelector('nav')!.append(item)
  tabs.push(tab)
  model.onDidChangeContent(() => {
    semantics.schedule()
    schedule(tab)
    updateName(tab)
    if (tab === current) {
      status.textContent = ''
      updatePosition()
    }
  })
  updateName(tab)
  activate(tab)
  return tab
}

function newDocument() {
  const name = ++untitled === 1 ? '新規.txt' : '新規 ' + untitled + '.txt'
  show(readSource(new Uint8Array([255,254]), 'UTF-8'), name)
}

byId('new').onclick = () => { if (!busy) newDocument() }
byId('find').onclick = () => editor.trigger('toolbar', 'actions.find', null)
replace.onclick = () => editor.trigger('toolbar', 'editor.action.startFindReplaceAction', null)
if (windowsFiles) byId('open').title = 'Ctrl+O　原稿を開く / Shift+クリック　複数選択（初回は別名保存）'
byId('open').onclick = async event => {
  if (busy) return
  if (!windowsFiles || event.shiftKey) return file.click()
  busy = true
  try {
    const input = await windowsFiles.open(false)
    if (!input) return
    const existing = tabs.find(t => t.id === input.id)
    if (existing) return activate(existing)
    const tab = show(readSource(input.bytes, readMode()), input.name)
    tab.id = input.id
    tab.stamp = input.stamp
    const match = folderFile(tab)
    if (match) {
      tab.file = match
      tab.label.title = match.webkitRelativePath
      byId('path').textContent = tab.label.title
      refreshSnapshot(tab,input.bytes)
      invalidate()
    }
    updateReload(tab)
  } catch (error) { status.textContent = error instanceof TypeError ? conversionHelp : String(error) }
  finally { busy = false }
}

type Identity = { id: string, stamp: string }
const identities = new WeakMap<File, Identity>()
let folder: File[] = []
let nativeRoot: string | undefined
const mediaReaders = new WeakMap<File, () => Promise<ArrayBuffer>>()

function folderFileFrom(path:string, parts:BlobPart[]) {
  const item = new File(parts,path.split('/').at(-1)!)
  Object.defineProperty(item,'webkitRelativePath',{value:path})
  return item
}

// Supply real File snapshots to Monaco, search and export workers. Never send
// paths from the UI to the host, even for includes and media previews.
async function pickFolder() {
  if (busy) return
  busy = true
  try {
    if (!await invoke<boolean>('choose_folder',{})) return
    status.textContent = 'フォルダを確認中…'
    type Entry = [string,string,string,number]
    const [root,entries,skipped,engine] = await invoke<[string,Entry[],number,EngineCandidate | null]>('scan_folder',{})
    const selected:File[] = []
    for (let i=0; i<entries.length; i+=8) {
      const batch = await Promise.all(entries.slice(i,i+8).map(async ([relative,id,stamp,size]) => {
        const path = root.split('/').at(-1) + '/' + relative
        const load = async () => {
          const data = await invoke<ArrayBuffer>('folder_bytes',{id,stamp})
          if (data.byteLength !== size) throw Error('ファイルが変更されました。フォルダを選択し直してください。')
          return data
        }
        if (/\.(txt|dnh|dat)$/i.test(relative)) {
          const item = folderFileFrom(path,[await load()])
          identities.set(item,{id,stamp})
          return item
        }
        const item = folderFileFrom(path,[])
        Object.defineProperty(item,'size',{value:size})
        mediaReaders.set(item,load)
        return item
      }))
      selected.push(...batch)
    }
    return {selected,root,skipped,engine}
  } catch (error) {
    status.textContent = 'フォルダを開けません。' + String(error)
  } finally { busy = false }
}

// File objects are immutable. Replace the snapshot after a successful save
// or reload so closing and reopening the tab cannot restore obsolete bytes.
function refreshSnapshot(tab:Tab, bytes:Uint8Array) {
  if (!tab.file || !tab.id || !tab.stamp) return
  const index = folder.indexOf(tab.file)
  if (index < 0) return
  const next = folderFileFrom(tab.file.webkitRelativePath,[new Uint8Array(bytes)])
  identities.set(next,{id:tab.id,stamp:tab.stamp})
  stale.add(tab.file)
  folder[index] = tab.file = next
}
const moduleEnabled = byId('module-enabled') as HTMLInputElement
const modulePath = byId('module-path') as HTMLInputElement
function includeBase() {
  return moduleEnabled.checked ? modulePath.value : undefined
}
function updateIncludeBase() {
  byId('module-options').hidden = !moduleEnabled.checked
  byId('module-help').textContent = /^[a-z]:[\\/]/i.test(modulePath.value)
    ? 'このパスを選択フォルダに対応付けます。範囲外は読み込みません。'
    : '選択フォルダが基準です。ドライブ付き指定には本体の絶対パスを入力してください。'
}
moduleEnabled.onchange = modulePath.oninput = () => {
  updateIncludeBase()
  refreshIncludes()
}
const stale = new WeakSet<File>()
const folderFile = (tab: Tab) => tab.id ? folder.find(f => identities.get(f)?.id === tab.id) : undefined
async function identify(file: File) {
  if (!window.ph3 || identities.has(file)) return
  const identity = await window.ph3.identify(file)
  if (!identity) throw Error('通常の txt / dnh / dat ファイルを選んでください。')
  identities.set(file, identity)
}
function refreshIncludes() {
  const available = folder.filter(file => !stale.has(file) || findTab(file))
  semantics.setFolder(available,includeBase())
  return available
}
function invalidate() {
  changeFolder(refreshIncludes())
  byId('folder').textContent = folder.some(f => stale.has(f) && !findTab(f)) ?
    '変更あり・フォルダ再選択' : 'フォルダを開く'
}

async function openFiles(inputs: File[]) {
  if (busy) return
  busy = true
  const failures: string[] = []
  const encoding = readMode()
  try {
    for (const input of inputs) {
      try {
        await identify(input)
        const existing = findTab(input)
        if (existing) {
          activate(existing)
          continue
        }
        const identity = identities.get(input)
        if (windowsFiles && identity && await windowsFiles.stamp(identity.id) !== identity.stamp) {
          stale.add(input)
          invalidate()
        }
        if (stale.has(input)) throw Error('フォルダを選択し直してください。')
        if (input.size > 4 * 1024 * 1024) throw Error('4 MiB を超えています。')
        const bytes = new Uint8Array(await input.arrayBuffer())
        show(readSource(bytes, encoding), input.name, input)
      } catch (error) {
        failures.push(input.name + ' ' + (error instanceof TypeError ? conversionHelp : String(error)))
      }
    }
    if (failures.length) status.textContent = failures.length + ' 件を開けません。' + failures[0]
  } finally {
    busy = false
  }
}
const findTab = (file: File) => tabs.find(tab => tab.file === file || (tab.id && tab.id === identities.get(file)?.id))
const version = (tab: Tab) => tab.key + ':' + tab.model.getVersionId()
const changeFolder = setupSearch({
  getOpen(file) {
    const tab = findTab(file)
    if (tab) return { text: value(tab), version: version(tab), mixed: tab.source.newline === '混在' }
  },
  async jump(file, hit) {
    await openFiles([file])
    if (!current || current.file !== file) return
    const start = current.model.getPositionAt(hit.start)
    editor.setSelection(monaco.Range.fromPositions(start, current.model.getPositionAt(hit.end)))
    editor.revealPositionInCenter(start)
  },
  async apply(changes, replacement, persist) {
    if (busy) return
    busy = true
    const edited: Tab[] = []
    try {
      // Resolve every target and validate its preview before touching any model.
      const pending = []
      for (const change of changes) {
        const tab = findTab(change.file)
        const fallback = readMode()
        const source = tab?.source ?? readSource(new Uint8Array(await change.file.arrayBuffer()),
          fallback)
        const text = tab ? value(tab) : source.text.replace(/\r\n?/g, '\n')
        if (source.newline === '混在' || change.hits.some(h => text.slice(h.start,h.end) !== h.match)) {
          throw Error('差分が変わりました。再検索してください。')
        }
        const pieces: string[] = []
        let offset = 0
        for (const hit of change.hits) {
          pieces.push(text.slice(offset, hit.start), replacement)
          offset = hit.end
        }
        pieces.push(text.slice(offset))
        const next = pieces.join('')
        if (exportBytes(source, next, false).length > 4 * 1024 * 1024) {
          throw Error('置換後のサイズが 4 MiB を超えます。')
        }
        pending.push({ change, tab, source, next, text })
      }
      if (pending.some(({change, tab}) => (tab && version(tab)) !== change.version)) {
        throw Error('タブに変更があります。再検索してください。')
      }
      for (const {change, tab, source, next, text} of pending) {
        if (next === text) continue
        const target = tab ?? show(source, change.file.name, change.file)
        target.model.pushStackElement()
        target.model.pushEditOperations(null, [{ range: target.model.getFullModelRange(), text: next }], () => null)
        target.model.pushStackElement()
        edited.push(target)
      }
    } catch (error) {
      status.textContent = String(error)
      return
    } finally {
      busy = false
    }
    if (edited.length) activate(edited[0])
    if (persist && window.ph3) {
      for (const tab of edited) {
        activate(tab)
        await save(false)
        if (dirty(tab)) {
          status.textContent += ' 残りの保存を中止しました。各タブを確認してください。'
          return
        }
      }
    }
    status.textContent = edited.length + ' ファイルを変更しました。' + (persist ? '' : ' 保存は各タブで行ってください。')
  }
})
const changeAssets = setupAssets(() => editor, () =>
  current?.file && folder.includes(current.file) ? current.file : undefined,
  file => mediaReaders.get(file)?.())
setupTree(input => {
  const identity = identities.get(input)
  const latest = windowsFiles && identity && folder.find(f => identities.get(f)?.id === identity.id)
  void openFiles([latest || input])
}, async (files, {selected,root,skipped,engine}) => {
  if (busy) return false
  busy = true
  try {
    if (window.ph3) {
      for (let i = 0; i < files.length; i += 32) {
        await Promise.allSettled(files.slice(i, i + 32).map(identify))
      }
    }
    recent = []
    nativeRoot = root
    if (windowsFiles) detectEngine(engine)
    if (root) status.textContent = skipped ? 'リンク・上限超過・読込不可など ' + skipped + ' 件を除外しました。' : ''
    changeAssets(selected)
    folder = files.filter(f => !window.ph3 || identities.has(f))
    if (files.length !== folder.length) status.textContent = '確認できないファイルを除外しました。'
    files.length = 0
    for (const file of folder) files.push(file)
    for (const tab of tabs) {
      const match = folderFile(tab)
      if (match) {
        tab.file = match
        tab.label.title = match.webkitRelativePath
        if (tab === current) byId('path').textContent = tab.label.title
      }
    }
    byId('include-settings').hidden = !folder.length
    moduleEnabled.checked = !!root && !!folder.length
    modulePath.value = folder.length ? root ?? window.ph3?.pickerRoot?.(folder[0]) ?? '' : ''
    updateIncludeBase()
    invalidate()
    return true
  } finally { busy = false }
}, TAURI_VERSION ? pickFolder : undefined)

// Check metadata only. Never replace an open model in the background.
async function monitor() {
  if (!disk || busy) return
  const watched = new Map<string, Identity>()
  for (const file of semantics.dependencies()) {
    const item = identities.get(file)
    if (item && !stale.has(file)) watched.set(item.id, item)
  }
  for (const {id, stamp} of tabs) if (id && stamp) watched.set(id, {id, stamp})
  const initial = folder
  for (const {id, stamp} of watched.values()) {
    const now = await disk.stamp(id)
    if (busy || folder !== initial) return
    const tab = tabs.find(t => t.id === id)
    if (tab && tab.stamp !== stamp) continue
    const state = now === stamp ? undefined :
      now === 'missing' ? '外部削除' : now === 'error' ? '確認不能' : '外部変更'
    if (state === tab?.external) continue
    for (const file of folder) if (identities.get(file)?.id === id) stale.add(file)
    if (tab) {
      tab.external = state
      updateName(tab)
    }
    invalidate()
  }
}
if (disk) {
  const poll = async () => {
    try { await monitor() }
    catch { status.textContent = '外部変更の確認に失敗しました。' }
    finally { window.setTimeout(poll, 2000) }
  }
  window.setTimeout(poll, 2000)
}

function replaceSource(tab: Tab, source: Source) {
  tab.source = source
  tab.saved = source.text.replace(/\r\n?/g, '\n')
  tab.model.setValue(tab.saved)
  // setValue infers the line ending again, even on a previously LF model.
  tab.model.setEOL(monaco.editor.EndOfLineSequence.LF)
  for (const pane of [left, right]) {
    if (pane.getModel() === tab.model) pane.updateOptions({readOnly:source.newline === '混在'})
  }
  updateName(tab)
  selectPane(editor)
  invalidate()
}

const encodingPanel = byId('encoding-panel') as HTMLDialogElement
byId('encoding-help').onclick = () => {
  const tab = current
  const message = byId('encoding-result')
  byId('encoding-info').textContent = tab ? tab.name+'　'+tab.source.format : '原稿を開いてください。'
  const blocked = !tab || busy || dirty(tab) || tab.external || tab.source.detached
  const bom = tab?.source.format.endsWith(' BOM')
  message.textContent = blocked ? '未保存の編集や外部変更がある原稿は読み直せません。' :
    bom ? 'BOM 付きのため、記録された文字コードを優先します。' : ''
  for (const mode of ['CP932','UTF-8'] as const) {
    const button = byId(mode==='CP932' ? 'as-ansi' : 'as-utf') as HTMLButtonElement
    button.disabled = !!blocked || !!bom || tab?.source.format===mode
    button.onclick = ()=>{
      if (!tab || busy || tab!==current || dirty(tab) || tab.external) return
      try {
        const source = readSource(tab.source.bytes, mode)
        const position = editor.getPosition()
        replaceSource(tab,source)
        if (position) editor.setPosition(tab.model.validatePosition(position))
        encodingPanel.close()
        editor.focus()
      } catch { message.textContent = mode+' では読み取れません。下の変換方法を確認してください。' }
    }
  }
  const convert = byId('convert-copy') as HTMLButtonElement
  convert.disabled = !tab || busy || tab.source.newline==='混在' || !!tab.external
  convert.onclick = ()=>{
    if (!tab || busy || tab!==current || tab.external) return
    if (!confirm(tab.name+' の文字が正しく表示されていますか？ UTF-16LE BOM 付きのコピーを保存します。')) return
    encodingPanel.close()
    void save(true,true)
  }
  encodingPanel.showModal()
}

const fresh = byId('fresh') as HTMLInputElement
reload.onclick = async () => {
  const tab = current
  if (!tab || busy || dirty(tab)) return
  const before = version(tab)
  if (windowsFiles && tab.id) {
    busy = true
    try {
      const [stamp,data] = await windowsFiles.reload(tab.id)
      const source = readSource(new Uint8Array(data),readMode())
      if (current !== tab || dirty(tab) || version(tab) !== before) throw Error('編集中のため中止しました。')
      if (!confirm(tab.name + ' を再読込し、取り消し履歴を消去しますか？')) return
      tab.stamp = stamp
      refreshSnapshot(tab,source.bytes)
      tab.external = undefined
      replaceSource(tab,source)
    } catch (error) { status.textContent = error instanceof TypeError ? conversionHelp : String(error) }
    finally { busy = false }
    return
  }
  fresh.value = ''
  fresh.onchange = async () => {
    const input = fresh.files?.[0]
    if (!input || busy) return
    busy = true
    try {
      await identify(input)
      const identity = identities.get(input)
      if (tab.id ? identity?.id !== tab.id : input.name !== tab.name) throw Error('同じ原稿を選択してください。')
      if (input.size > 4 * 1024 * 1024) throw Error('4 MiB を超えています。')
      const bytes = new Uint8Array(await input.arrayBuffer())
      const source = readSource(bytes, readMode())
      if (current !== tab || dirty(tab) || version(tab) !== before) throw Error('編集中のため中止しました。')
      const notice = tab.id ? '' : 'ブラウザではパスを確認できません。同名の別ファイルにご注意ください。'
      if (!confirm(notice + tab.name + ' を再読込し、取り消し履歴を消去しますか？')) return
      if (tab.file) stale.add(tab.file)
      tab.stamp = identity?.stamp
      tab.external = undefined
      replaceSource(tab,source)
    } catch (error) { status.textContent = error instanceof TypeError ? conversionHelp : String(error) }
    finally { busy = false }
  }
  fresh.click()
}

file.onchange = () => {
  const inputs = Array.from(file.files || [])
  file.value = ''
  void openFiles(inputs)
}

const drafts = byId('drafts') as HTMLSelectElement
const recovery = byId('recovery') as HTMLDialogElement
byId('save').hidden = !disk
byId('backup').hidden = !disk
byId('history-options').hidden = !disk
byId('mode').textContent = window.ph3 ? '' : TAURI_VERSION ? 'Windows · 初回は別名保存' : 'ダウンロード保存'

function cancelDraft(tab: Tab) {
  clearTimeout(tab.timer)
  tab.timer = undefined
}

function snapshot(tab: Tab, clear = false) {
  cancelDraft(tab)
  if (drafts.value !== 'on' && !tab.recorded) return
  try {
    if (clear || !dirty(tab)) {
      storeDraft(tab.key, null)
      tab.recorded = false
    } else if (drafts.value === 'on') {
      storeDraft(tab.key, { name: tab.name, text: value(tab), time: Date.now(),
        format: tab.source.format, newline: tab.source.newline })
      tab.recorded = true
    }
  } catch {
    status.textContent = '下書きを保存できません。空き容量と設定を確認してください。'
  }
}

function schedule(tab: Tab) {
  cancelDraft(tab)
  if (drafts.value === 'on') tab.timer = window.setTimeout(() => snapshot(tab), 1500)
}
drafts.onchange = () => tabs.forEach(schedule)

function flushDrafts() {
  if (drafts.value !== 'on') return
  for (const tab of tabs) if (tab.timer !== undefined) snapshot(tab)
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) flushDrafts()
})
window.addEventListener('pagehide', flushDrafts)

byId('recover').onclick = () => {
  flushDrafts()
  listDrafts(draft => {
    recovery.close()
    // A draft has no trusted file association. Encode its text afresh on Save As.
    show({ detached: true, text: draft.text, format: draft.format, newline: draft.newline, bytes: new Uint8Array() },
      draft.name + ' (復旧)', undefined, true)
  })
  recovery.showModal()
}

byId('backup').onclick = async () => {
  if (busy || !disk) return
  recovery.close()
  busy = true
  try {
    const copy = windowsFiles ? await windowsFiles.open(true) : await window.ph3!.backup()
    if (!copy) return
    const fallback = readMode()
    show(readSource(copy.bytes, fallback), copy.name)
    status.textContent = 'バックアップを開きました。別名保存で復元できます。'
  } catch {
    status.textContent = 'バックアップを開けません。'+conversionHelp
  } finally {
    busy = false
  }
}

async function save(asCopy: boolean, convertCopy = false) {
  if (busy || !current) return
  const tab = current
  const { source } = tab
  const content = value(tab)
  busy = true
  try {
    let bytes: Uint8Array
    try {
      bytes = exportBytes(source, content, asCopy && convertCopy)
    } catch (error) {
      if (source.format !== 'CP932' || !asCopy || convertCopy) throw error
      if (!confirm(String(error) + '\nUTF-16LE BOM に変換したコピーを保存しますか？')) return
      bytes = exportBytes(source, content, true)
    }
    if (bytes.length > 4 * 1024 * 1024) throw Error('保存上限は 4 MiB です。')
    if (disk) {
      const updated = readSource(bytes, source.format === 'CP932' ? 'CP932' : 'UTF-8')
      if (!asCopy && tab.id) {
        if (!dirty(tab)) {
          status.textContent = '変更はありません。'
          return
        }
        if (tab.external || !tab.stamp || await disk.stamp(tab.id) !== tab.stamp) {
          throw Error('外部で変更または削除されました。別名保存してください。')
        }
        const keep = Number((byId('keep') as HTMLSelectElement).value)
        const result = windowsFiles
          ? await windowsFiles.overwrite(tab.id,source.bytes,bytes,keep,tab.stamp)
          : await window.ph3!.overwrite(tab.id,source.bytes,bytes,keep)
        status.textContent = result.message
        if (!result.message.startsWith('保存しました')) return
        tab.stamp = result.stamp
        if (windowsFiles) refreshSnapshot(tab,bytes)
        else if (tab.file) stale.add(tab.file)
      } else {
        const result = await disk.saveCopy(bytes, tabs.flatMap(t => t.id ? [t.id] : []))
        status.textContent = result.message
        if (!result.id || !result.name) return
        tab.stamp = result.stamp
        tab.id = result.id
        tab.file = undefined
        semantics.schedule()
        tab.name = tab.label.title = result.name
        if (windowsFiles && current===tab && !document.querySelector('dialog[open]')) editor.focus()
        tab.item.lastElementChild!.setAttribute('aria-label', tab.name + ' を閉じる')
        if (left.getModel() === tab.model) byId('left-title').textContent = tab.name
        if (right.getModel() === tab.model) byId('right-title').textContent = tab.name
      }
      tab.external = undefined
      invalidate()
      tab.source = updated
      tab.saved = content
      snapshot(tab)
      updateName(tab)
      if (tab === current) {
        byId('path').textContent = tab.label.title
        byId('format').textContent = updated.format + '  ·  改行 ' + updated.newline
      }
    } else {
      const link = document.createElement('a')
      link.download = 'script-copy.txt'
      link.href = URL.createObjectURL(new Blob([new Uint8Array(bytes)]))
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 60000)
      status.textContent = 'ダウンロード先をご確認ください'
    }
  } catch (error) {
    status.textContent = String(error)
  } finally {
    busy = false
  }
}

byId('save').onclick = () => save(false)
byId('copy').onclick = () => save(true)
window.addEventListener('beforeunload', event => {
  if (tabs.some(dirty) || busy) {
    event.preventDefault()
    event.returnValue = true
  }
})
window.addEventListener('keydown', event => {
  if (!event.ctrlKey || event.isComposing) return
  if (document.querySelector('dialog[open]')) return
  if (current && (event.key === 'PageUp' || event.key === 'PageDown')) {
    event.preventDefault()
    const step = event.key === 'PageUp' ? -1 : 1
    activate(tabs[(tabs.indexOf(current) + step + tabs.length) % tabs.length])
    return
  }
}, true)
function quickFiles() {
  const opened = new Set(tabs.map(t => t.file))
  const ids = new Set(tabs.map(t => t.id).filter(Boolean))
  const candidates = tabs.map((tab,i) => ({
    name:tab.label.title,
    hint:(tab.external ? '⚠ ' : '') + (dirty(tab) ? '● ' : '') + (tab === current ? '編集中' : 'タブ ' + (i+1)),
    run:() => { if (!busy && tabs.includes(tab)) activate(tab) }
  }))
  const seen = new Set<File>()
  function add(file: File, hint: string) {
    const id = identities.get(file)?.id
    if (seen.has(file) || opened.has(file) || stale.has(file) || (id && ids.has(id))) return
    seen.add(file)
    candidates.push({name:file.webkitRelativePath || file.name, hint, run:() => { void openFiles([file]) }})
  }
  recent.forEach(file => add(file,'最近'))
  folder.forEach(file => add(file,'フォルダ'))
  return candidates
}
setupNavigation(() => editor, tabs, activate, quickFiles, () => { recent = [] })
// Capture model identities up front, but read only files requested by the export worker.
function exportSession() {
  if (!current || busy) throw Error('原稿を開いて処理の終了を待ってください。')
  const tab = current
  const initial = folder
  const relative = (file: File) => file.webkitRelativePath.split('/').slice(1).join('/')
  const scoped = tab.file && initial.includes(tab.file)
  const available = new Map(scoped ? initial.map(file => [relative(file),file] as const) : [])
  const root = scoped ? relative(tab.file!) : tab.name
  const moduleRoot = scoped ? includeBase() : undefined
  const context = scoped ? (moduleRoot === undefined ? '' : '（本体基準）') + tab.file!.webkitRelativePath.split('/')[0] : 'なし（依存先はフォルダ一覧から原稿を開いてください）'
  const encoding = readMode()
  const models = new Map(tabs.map(t => [t,t.model.getVersionId()]))
  const checked = new Map<string, {file?:File, model?:Tab, id?:string, stamp?:string}>()
  function unchanged() {
    if ((scoped && moduleRoot !== includeBase()) || busy || initial !== folder || current !== tab || tabs.length !== models.size ||
        (byId('encoding') as HTMLSelectElement).value !== encoding) return false
    for (const [t,v] of models) if (!tabs.includes(t) || t.model.isDisposed() || t.model.getVersionId() !== v) return false
    for (const {file,model,stamp} of checked.values()) {
      if (model ? model.external || model.stamp !== stamp : file && stale.has(file)) return false
    }
    return true
  }
  async function verify(checkDisk:boolean) {
    if (!unchanged()) return false
    if (checkDisk) for (const {file,id,stamp} of checked.values()) {
      if (disk && id) {
        if (await disk.stamp(id) !== stamp) return false
        if (file && window.ph3 && !await window.ph3.verifyExportFile(file,id)) return false
      } else if (file) {
        // Chromium rejects a stale picker snapshot when the backing file has changed.
        await file.slice(0,1).arrayBuffer()
      }
    }
    return unchanged()
  }
  async function read(path:string):Promise<Input | undefined> {
    const file = available.get(path) ?? (path === root ? tab.file : undefined)
    const model = path === root ? tab : file && findTab(file)
    const identity = file && identities.get(file)
    const id = model?.id ?? identity?.id
    const stamp = model?.stamp ?? identity?.stamp
    if (!unchanged() || (!model && (!file || stale.has(file)))) return
    if (window.ph3 && file && (!id || !await window.ph3.verifyExportFile(file,id))) return
    checked.set(path,{file,model,id,stamp})
    if (!model) return {file:file!}
    const source = model.source
    return {text:value(model),version:models.get(model)!,dirty:dirty(model),
      bytes:source.detached || (!model.file && !model.id) ? undefined : source.bytes,
      format:source.format,newline:source.newline}
  }
  const versions = () => Array.from(checked.values()).flatMap(c => c.id && c.stamp ? [{id:c.id,version:c.stamp}] : [])
  return {root,moduleRoot,context,encoding,versions,paths:[...available.keys()],read,verify,
    ids:tabs.flatMap(t=>t.id ? [t.id] : []),dictionary:catalog.doc.revision}
}
setupExport(exportSession, () => editor.focus(), disk?.exportAnalysis)
setupMigration(()=>{
  // Reuse the exporter's read-only snapshot and conflict checks. The copy
  // gets neither the original's file identity nor any overwrite capability.
  const session=exportSession()
  const tab=current!
  const text=value(tab)
  const {index,analyze,inherit,current:isCurrent}=semantics.migration()
  return {
    index,analyze,text,source:tab.source,name:tab.name,
    async verify(generation) {
      try {
        for (const path of index.profiles.keys()) {
          const input=await session.read(path===index.root ? session.root : path)
          if (!input) return false
          if (generation===4 && path!==index.root) {
            try { await checkChild(input,session.encoding) }
            catch (e) { throw Error(path+'　'+(e instanceof Error ? e.message : '参照先を確認できません。')) }
          }
        }
        return await session.verify(true) && isCurrent()
      } catch (e) {
        if (e instanceof DOMException) return false
        throw e
      }
    },
    open(copy:Source,initial:string) {
      const name=tab.name.replace(/(\.[^.]+)?$/,' (移行コピー)$1')
      const result=copy.text.replace(/\r\n?/g,'\n')
      const next=show({...copy,detached:true,text:initial,bytes:new Uint8Array()},name,undefined,true)
      inherit(next.model)
      if (result!==initial) {
        const model=next.model
        model.pushEditOperations(null,[{range:model.getFullModelRange(),text:result}],()=>null)
        model.pushStackElement()
      }
      schedule(next)
      status.textContent=index.edges.length
        ? '未保存のコピーです。同じフォルダーに別名で保存し、「フォルダを開く」で読み直すと include 先も解析できます。'
        : '未保存のコピーです。別名で保存し、対応本体を照会して静的検査してください。'
    }
  }
})
setupComparison(tabs, () => busy ? undefined : current, () => editor, dirty)
show(readSource(new TextEncoder().encode(sample), 'UTF-8'), 'sample.txt')
requestAnimationFrame(() => requestAnimationFrame(() => {
  document.title = '弾幕風 ph3 · 編集可能'
}))

byId('engine-editor-version').textContent = 'エディタ '+(TAURI_VERSION || appVersion)
const stageRun = byId('engine-stage') as HTMLInputElement
byId('engine-stage-label').hidden = !TAURI_VERSION
let stagedRun:string|undefined
let stagedVersions = new Map<string,number>()
async function jumpOrigin(origin:Origin,run?:string) {
  const unavailable = '今回の診断と一致する原稿を確認できません。変更や文字コードを確認してください。'
  if (!windowsFiles || !run || run!==stagedRun) return unavailable
  const {sourceId,line} = origin
  let target:File
  let text:string
  let range:ReturnType<typeof rangeOn>
  busy = true
  try {
    // Never search the selected folder or open a path supplied by a log.
    const result = await windowsFiles.diagnostic(run,sourceId)
    if (!result?.digest) return unavailable
    const tab = tabs.find(t=>t.id===result.id)
    const version = tab && stagedVersions.get(tab.key)
    if (tab && (tab.external || tab.stamp!==result.stamp ||
      (version===undefined ? dirty(tab) : version!==tab.model.getVersionId()))) return unavailable
    const modelVersion = tab?.model.getVersionId()
    const mode = readMode()
    text = tab ? value(tab) : readSource(result.bytes,mode).text.replace(/\r\n?/g,'\n')
    if (/[\ud800-\udfff]/u.test(text)) return unavailable
    const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))
    const hash = Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('')
    if (hash!==result.digest || await windowsFiles.stamp(result.id)!==result.stamp) return unavailable
    if (run!==stagedRun || (!tab && mode!==readMode()) ||
        (tab && (tab.external || tab.model.getVersionId()!==modelVersion))) return unavailable
    let offset=0
    for (let n=1;n<line;n++) {
      offset=text.indexOf('\n',offset)+1
      if (!offset) return '診断行が原稿の範囲外です。'
    }
    const next=text.indexOf('\n',offset)
    const sourceLine=text.slice(offset,next<0 ? text.length : next)
    range = rangeOn(sourceLine,origin)
    if (origin.start && !range) return '原稿の列と診断の位置が一致しません。'
    target = new File([new Uint8Array(result.bytes)],result.name)
    identities.set(target,{id:result.id,stamp:result.stamp})
  } catch { return unavailable }
  finally { busy = false }
  await openFiles([target])
  if (run!==stagedRun || !current || current!==findTab(target) || current.external || value(current)!==text)
    return unavailable
  const {from,to} = range ?? {from:1,to:1}
  editor.setSelection({selectionStartLineNumber:line,selectionStartColumn:to,positionLineNumber:line,positionColumn:from})
  editor.revealPositionInCenter({lineNumber:line,column:from})
}
const detectEngine = setupEngine(async (diagnosticPosition,run) => {
  if (busy) return '処理の終了を待ってください。'
  if ('sourceId' in diagnosticPosition) return jumpOrigin(diagnosticPosition,run)
  const {path,line,column} = diagnosticPosition
  const nativeBase = folder.length ? nativeRoot ?? window.ph3?.pickerRoot?.(folder[0]) : undefined
  let target = diagnosticFile(folder,nativeBase,path)
  const diagnostic = windowsFiles?.diagnostic ?? window.ph3?.linked?.diagnostic
  if (!target && run && diagnostic) {
    busy = true
    try {
      const result = await diagnostic(run,path)
      if (result) {
        const existing = tabs.find(t=>t.id===result.id)
        if (existing && existing.stamp!==result.stamp) return '外部変更があります。原稿を確認してください。'
        target = new File([new Uint8Array(result.bytes)],result.name)
        identities.set(target,{id:result.id,stamp:result.stamp})
      }
    } finally { busy = false }
  }
  if (!run || !nativeBase) target ??= diagnosticFile(folder,includeBase(),path)
  if (!target) return '原稿を特定できません。「フォルダを開く」で対象の原稿を含むフォルダを選択してください。'
  const tab = findTab(target)
  const snapshot = run && run===stagedRun && tab ? stagedVersions.get(tab.key) : undefined
  if (stale.has(target) || tab?.external || (tab && (snapshot===undefined ? dirty(tab) : snapshot!==tab.model.getVersionId())))
    return '未保存または外部変更があります。原稿を確認してください。'
  await openFiles([target])
  if (!current || current !== findTab(target)) return status.textContent || conversionHelp
  const model = current.model
  if (line > model.getLineCount() || (column ?? 1) > model.getLineMaxColumn(line))
    return '診断位置が原稿の範囲外です。'
  const position = {lineNumber:line,column:column ?? 1}
  editor.setPosition(position)
  editor.revealPositionInCenter(position)
},()=>editor.focus(),async (linked,check,folderId,verified)=>{
  const tab = current
  if (!tab || busy) return '原稿を開いて処理の終了を待ってください。'
  // Check the current buffer before offering to save it. The native host
  // checks the actual source, dependencies and player again before launch.
  const profile = resolveVersion(inspectVersion(value(tab)))
  if (profile.effective === 4 && !verified) return '本体の世代 4 対応を確認できないため、静的検査・実行はできません。対応本体と辞書を選び「起動して照会」を行ってください。原稿は変更していません。'
  if (profile.effective === null) return '#ScriptVersion を確認してください。「識別子」から該当行へ移動できます。'
  const temporary = TAURI_VERSION && stageRun.checked
  if (tabs.some(t=>t.external || (!temporary && t!==tab && dirty(t)))) return '他の未保存原稿や外部変更を確認してください。'
  if (TAURI_VERSION && !temporary && tab.id && dirty(tab)) return '未保存の変更があります。一時変換をオンにするか、先に保存してください。'
  if (!tab.id || (!temporary && dirty(tab))) {
    if (!confirm(check ? '現在の原稿を保存して静的検査に進みますか？' : '現在の原稿を保存して実行準備に進みますか？')) return '実行を取り消しました。'
    await save(false)
  }
  if (current!==tab || busy || tabs.some(t=>(!temporary && dirty(t)) || t.external) || !tab.id)
    return '保存状態を確認してください。実行を中止しました。'
  const drafts = [tab,...tabs.filter(t=>t!==tab && t.id)].map(t=>({id:t.id!,version:t.stamp ?? ''}))
  busy = true
  showEngineSource()
  try { return await linked.start(drafts,check,folderId) }
  finally { busy = false }
}, TAURI_VERSION ? {
  chooseLog: () => invoke('choose_log',{}),
  pollLog: async id => new Uint8Array(await invoke<ArrayBuffer>('poll_log',{id})),
  closeLog: id => invoke('close_log',{id}),
  history: () => invoke('engine_history',{}),
  remember: (id,player,remove) => invoke('remember_engine',{id,player,remove}),
  discover: id => invoke('discover_inputs',{id}),
  chooseInput: player => invoke('choose_input',{player}),
  start: async (id,drafts,check,game,generationHash,diagnosticHash) => {
    const versions = new Map<string,number>()
    const texts = stageRun.checked ? drafts.map(([key])=>{
      const t = tabs.find(tab=>tab.id===key)
      if (!t || t.external) throw Error('原稿を確認してください。')
      versions.set(t.key,t.model.getVersionId())
      return t.model.getValue()
    }) : null
    const result = await invoke<[string,string,[string,string][]]>('start_run',{id,drafts,check,game,texts,
      ...(generationHash ? {generationHash} : {}),...(diagnosticHash ? {diagnosticHash} : {})})
    stagedRun = result[0]
    stagedVersions = versions
    return result
  },
  stop: id => invoke('stop_run',{id}),
  async poll(id) {
    const [data,failed,hasLog,finished,code] = await invoke<[number[],boolean,boolean,boolean,number|null]>('poll_run',{id})
    return {bytes:data.length ? new Uint8Array(data) : undefined,failed,hasLog,finished,code,launchError:false,helperError:false}
  },
  choose: () => invoke<EngineCandidate | null>('choose_engine',{}),
  inspect: (id,probe,diagnostics) => invoke<string|[string,string|null,string|null]>('inspect_engine',
    {id,probe,...(diagnostics ? {diagnostics} : {})})
} : undefined)


setupContextHelp()

// Version 1 of the engine protocol reads raw files, not the editor's decoded model.
function showEngineSource() {
  const tab = current
  byId('engine-source').textContent = tab ? '対象の原稿　'+tab.name+'　'+tab.source.format : ''
  byId('engine-risk').hidden = !tab || !tab.source.format.startsWith('UTF-8') ||
    (tab.source.format==='UTF-8' && !/[^\x00-\x7f]/.test(tab.model.getValue()))
}
byId('engine').addEventListener('click',showEngineSource)
byId('engine-convert').onclick = ()=>{
  if (busy) return
  const panel = byId('engine-panel') as HTMLDialogElement
  panel.close()
  byId('encoding-help').click()
}
