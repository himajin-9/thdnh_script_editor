import { readMode, conversionHelp } from './encoding'
import { version as appVersion } from './package.json'
import { setupEngine } from './engine-panel'
import { diagnosticFile } from './engine-log'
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
import { setupSnippets } from './snippets'
import { setupComparison } from './comparison'
import { setupNavigation } from './navigation'
import sample from './sample.txt'

const editorWorkerUrl = URL.createObjectURL(new Blob([EDITOR_WORKER], { type: 'text/javascript' }))
self.MonacoEnvironment = { getWorker: () => new Worker(editorWorkerUrl) }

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
  wordBasedSuggestions: "off", quickSuggestionsDelay: 180,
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

function updatePosition() {
  const pos = editor.getPosition()
  if (!pos || !current) return
  document.querySelector('output')!.textContent =
    pos.lineNumber + ' 行 ' + pos.column + ' 列  ·  全 ' + current.model.getLineCount() + ' 行'
}

const reload = byId('reload') as HTMLButtonElement
function updateReload(tab: Tab) {
  reload.hidden = !tab.file && !tab.id
  reload.textContent = tab.external ? tab.external + (dirty(tab) ? '・競合' : '・再読込') : '再読込'
  reload.title = dirty(tab) ? '編集を保護中。先に別名保存してください。' : '同じ原稿を選び直して確認'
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
byId('open').onclick = () => { if (!busy) file.click() }

type Identity = { id: string, stamp: string }
const identities = new WeakMap<File, Identity>()
let folder: File[] = []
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
  current?.file && folder.includes(current.file) ? current.file : undefined)
setupTree(input => openFiles([input]), async (files, selected) => {
  if (busy) return false
  busy = true
  try {
    if (window.ph3) {
      for (let i = 0; i < files.length; i += 32) {
        await Promise.allSettled(files.slice(i, i + 32).map(identify))
      }
    }
    recent = []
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
    moduleEnabled.checked = false
    modulePath.value = folder.length ? window.ph3?.pickerRoot?.(folder[0]) ?? '' : ''
    updateIncludeBase()
    invalidate()
    return true
  } finally { busy = false }
})

// Check metadata only. Never replace an open model in the background.
async function monitor() {
  if (!window.ph3 || busy) return
  const watched = new Map<string, Identity>()
  for (const file of semantics.dependencies()) {
    const item = identities.get(file)
    if (item && !stale.has(file)) watched.set(item.id, item)
  }
  for (const {id, stamp} of tabs) if (id && stamp) watched.set(id, {id, stamp})
  const initial = folder
  for (const {id, stamp} of watched.values()) {
    const now = await window.ph3.stamp(id)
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
if (window.ph3) {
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
reload.onclick = () => {
  const tab = current
  if (!tab || busy || dirty(tab)) return
  const before = version(tab)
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
byId('save').hidden = !window.ph3
byId('backup').hidden = !window.ph3
byId('history-options').hidden = !window.ph3
byId('mode').textContent = window.ph3 ? '' : 'ダウンロード保存'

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
  if (busy || !window.ph3) return
  recovery.close()
  busy = true
  try {
    const copy = await window.ph3.backup()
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
    if (window.ph3) {
      const updated = readSource(bytes, source.format === 'CP932' ? 'CP932' : 'UTF-8')
      if (!asCopy && tab.id) {
        if (!dirty(tab)) {
          status.textContent = '変更はありません。'
          return
        }
        if (tab.external || await window.ph3.stamp(tab.id) !== tab.stamp) {
          throw Error('外部で変更または削除されました。別名保存してください。')
        }
        const keep = Number((byId('keep') as HTMLSelectElement).value)
        const result = await window.ph3.overwrite(tab.id, source.bytes, bytes, keep)
        status.textContent = result.message
        if (!result.message.startsWith('保存しました')) return
        tab.stamp = result.stamp
        if (tab.file) stale.add(tab.file)
      } else {
        const result = await window.ph3.saveCopy(bytes, tabs.flatMap(t => t.id ? [t.id] : []))
        status.textContent = result.message
        if (!result.id || !result.name) return
        tab.stamp = result.stamp
        tab.id = result.id
        tab.file = undefined
        semantics.schedule()
        tab.name = tab.label.title = result.name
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
  async function verify(disk:boolean) {
    if (!unchanged()) return false
    if (disk) for (const {file,id,stamp} of checked.values()) {
      if (window.ph3 && id) {
        if (await window.ph3.stamp(id) !== stamp) return false
        if (file && !await window.ph3.verifyExportFile(file,id)) return false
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
setupExport(exportSession, () => editor.focus())
setupComparison(tabs, () => busy ? undefined : current, () => editor, dirty)
show(readSource(new TextEncoder().encode(sample), 'UTF-8'), 'sample.txt')
requestAnimationFrame(() => requestAnimationFrame(() => {
  document.title = '弾幕風 ph3 · 編集可能'
}))

byId('engine-editor-version').textContent = 'エディタ '+appVersion
setupEngine(async ({path,line,column},run) => {
  if (busy) return '処理の終了を待ってください。'
  const nativeBase = folder.length ? window.ph3?.pickerRoot?.(folder[0]) : undefined
  let target = diagnosticFile(folder,nativeBase,path)
  if (!target && run && window.ph3?.linked?.diagnostic) {
    busy = true
    try {
      const result = await window.ph3.linked.diagnostic(run,path)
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
  if (stale.has(target) || tab?.external || (tab && dirty(tab)))
    return '未保存または外部変更があります。原稿を確認してください。'
  await openFiles([target])
  if (!current || current !== findTab(target)) return status.textContent || conversionHelp
  const model = current.model
  if (line > model.getLineCount() || (column ?? 1) > model.getLineMaxColumn(line))
    return '診断位置が原稿の範囲外です。'
  const position = {lineNumber:line,column:column ?? 1}
  editor.setPosition(position)
  editor.revealPositionInCenter(position)
},()=>editor.focus(),async (linked,check,folderId)=>{
  const tab = current
  if (!tab || busy) return '原稿を開いて処理の終了を待ってください。'
  if (tabs.some(t=>t.external || (t!==tab && dirty(t)))) return '他の未保存原稿や外部変更を確認してください。'
  if (!tab.id || dirty(tab)) {
    if (!confirm(check ? '現在の原稿を保存して静的検査に進みますか？' : '現在の原稿を保存して実行準備に進みますか？')) return '実行を取り消しました。'
    await save(false)
  }
  if (current!==tab || busy || tabs.some(t=>dirty(t) || t.external) || !tab.id)
    return '保存状態を確認してください。実行を中止しました。'
  const drafts = [tab,...tabs.filter(t=>t!==tab && t.id)].map(t=>({id:t.id!,version:t.stamp ?? ''}))
  busy = true
  try { return await linked.start(drafts,check,folderId) }
  finally { busy = false }
})
