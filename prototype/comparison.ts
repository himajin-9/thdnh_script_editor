import { readMode, conversionHelp } from './encoding'
import * as monaco from 'monaco-editor/editor/editor.api.js'
import { readSource, type Source } from './document'

type Tab = {
  model: monaco.editor.ITextModel
  label: HTMLButtonElement
  saved: string | null
  source: Source
}
const limit = 1_000_000
const tooLarge = '比較上限は片側100万文字です。'

type Side = { label: string, source: Pick<Source, 'format' | 'newline'>, text: () => string }

export function setupComparison<T extends Tab>(tabs: T[], current: () => T | undefined,
  active: () => monaco.editor.IStandaloneCodeEditor, dirty: (tab: T) => boolean) {
  const dialog = document.querySelector<HTMLDialogElement>('#comparison')!
  const left = dialog.querySelector<HTMLSelectElement>('#diff-left')!
  const right = dialog.querySelector<HTMLSelectElement>('#diff-right')!
  const file = dialog.querySelector<HTMLInputElement>('#diff-file')!
  const button = (id: string) => document.getElementById(id) as HTMLButtonElement
  const previous = button('diff-previous')
  const next = button('diff-next')
  const summary = document.getElementById('diff-summary')!
  const error = document.getElementById('diff-error')!
  const container = document.getElementById('diff-content')!
  let viewer: monaco.editor.IStandaloneDiffEditor | undefined
  let viewModel: monaco.editor.IDiffEditorViewModel | undefined
  let sides: Side[] = []
  let changes: monaco.editor.ILineChange[] = []
  let index = 0
  let request = 0

  function clear() {
    const pair = viewModel?.model
    viewer?.setModel(null)
    // Monaco defers its own model release. Cancel outstanding worker requests
    // synchronously before their two source models disappear.
    viewModel?.dispose()
    viewModel = undefined
    pair?.original.dispose()
    pair?.modified.dispose()
    changes = []
    index = 0
    previous.disabled = next.disabled = true
    summary.textContent = error.textContent = ''
  }

  function showChange(offset: number) {
    if (!viewer || !changes.length) return
    index = (index + offset + changes.length) % changes.length
    const change = changes[index]
    // For a pure insertion/deletion the empty side points just before the change.
    const line = change.modifiedStartLineNumber + (change.modifiedEndLineNumber ? 0 : 1)
    const after = viewer.getModifiedEditor()
    const position = { lineNumber: Math.min(line, after.getModel()!.getLineCount()), column: 1 }
    after.setPosition(position)
    after.revealPositionInCenter(position)
    summary.textContent = '差分 ' + (index + 1) + ' / ' + changes.length
  }

  function paneFont() {
    const pane = active()
    const options = monaco.editor.EditorOption
    return {
      fontFamily: pane.getOption(options.fontFamily), fontSize: pane.getOption(options.fontSize),
      lineHeight: pane.getOption(options.lineHeight)
    }
  }

  function createViewer() {
    const diff = monaco.editor.createDiffEditor(container, {
      automaticLayout: true, readOnly: true, originalEditable: false, domReadOnly: true,
      renderGutterMenu: false, renderMarginRevertIcon: false, renderIndicators: true,
      renderSideBySide: true, useInlineViewWhenSpaceIsLimited: false,
      ignoreTrimWhitespace: false, maxComputationTime: 5000,
      minimap: { enabled: false }, scrollBeyondLastLine: false,
      ...paneFont()
    })
    diff.onDidUpdateDiff(() => {
      const pair = diff.getModel()
      const result = diff.getLineChanges()
      if (!pair || !result || !dialog.open) return
      // Monaco 0.58 exposes timeout information separately from the public line list.
      const details = (diff as typeof diff & {
        getDiffComputationResult?(): { quitEarly: boolean } | null
      }).getDiffComputationResult?.()
      if (details?.quitEarly) {
        summary.textContent = '計算時間を超えました。表示は不完全です。'
        return
      }
      changes = result
      previous.disabled = next.disabled = changes.length < 2
      if (changes.length) showChange(0)
      else {
        const a = sides[left.selectedIndex].source
        const b = sides[right.selectedIndex].source
        summary.textContent = a.format !== b.format || a.newline !== b.newline
          ? '本文は同じです（形式が異なります）' : '本文に差分はありません'
      }
    })
    return diff
  }

  function compare() {
    request++
    clear()
    const a = sides[left.selectedIndex]
    const b = sides[right.selectedIndex]
    for (const [id, {source}] of [['diff-from', a], ['diff-to', b]] as const) {
      document.getElementById(id)!.textContent = source.format + ' · 改行 ' + source.newline
    }
    const before = a.text()
    const after = b.text()
    if (before.length > limit || after.length > limit) {
      summary.textContent = tooLarge
      return
    }
    summary.textContent = '差分を計算中…'
    viewer ??= createViewer()
    // Temporary models keep both the editor undo history and its decorations untouched.
    const original = monaco.editor.createModel(before, 'ph3')
    const modified = monaco.editor.createModel(after, 'ph3')
    const tabSize = active().getModel()!.getOptions().tabSize
    original.updateOptions({ tabSize })
    modified.updateOptions({ tabSize })
    viewModel = viewer.createViewModel({ original, modified })
    viewer.setModel(viewModel)
  }

  function add(side: Side) {
    const id = String(sides.length)
    sides.push(side)
    for (const field of [left, right]) field.add(new Option(side.label, id))
  }

  button('compare').onclick = () => {
    const tab = current()
    if (!tab || dialog.open || sides.length) return
    for (const [i, item] of tabs.entries()) {
      const { format, newline } = item.source
      const currentEnding = item.model.getLineCount() === 1 ? 'なし' : newline === 'なし' ? 'LF' : newline
      add({ label: (i + 1) + '　' + item.label.title + (dirty(item) ? ' ●' : ''),
        source: {format, newline: currentEnding}, text: () => item.model.getValue(monaco.editor.EndOfLinePreference.LF) })
    }
    right.selectedIndex = tabs.indexOf(tab)
    if (tab.saved !== null) {
      const saved = tab.saved
      add({ label: '編集前　' + tab.label.title, source: tab.source, text: () => saved })
    }
    left.selectedIndex = tab.saved !== null && (tabs.length === 1 || dirty(tab))
      ? sides.length - 1 : Math.max(0, right.selectedIndex - 1)
    if (left.selectedIndex === right.selectedIndex && tabs.length > 1) left.selectedIndex = 1
    dialog.showModal()
    viewer?.updateOptions(paneFont())
    viewer?.layout()
    compare()
  }
  left.onchange = right.onchange = compare
  button('diff-swap').onclick = () => {
    const old = left.selectedIndex
    left.selectedIndex = right.selectedIndex
    right.selectedIndex = old
    compare()
  }
  button('diff-browse').onclick = () => file.click()
  file.onchange = async () => {
    const input = file.files?.[0]
    file.value = ''
    if (!input) return
    const ticket = ++request
    error.textContent = '読み込み中…'
    try {
      if (input.size > 4 * 1024 * 1024) throw Error('4 MiB を超えています。')
      const encoding = readMode()
      const source = readSource(new Uint8Array(await input.arrayBuffer()), encoding)
      if (ticket !== request || !dialog.open) return
      const text = source.text.replace(/\r\n?/g, '\n')
      if (text.length > limit) throw Error(tooLarge)
      const {format, newline} = source
      add({ label: 'ファイル ' + (sides.length + 1) + '　' + input.name,
        source: {format, newline}, text: () => text })
      left.selectedIndex = sides.length - 1
      compare()
    } catch (e) {
      if (ticket === request) error.textContent = input.name + ' を開けません。' +
        (e instanceof TypeError ? conversionHelp : String(e))
    }
  }
  previous.onclick = () => showChange(-1)
  next.onclick = () => showChange(1)
  dialog.addEventListener('keydown', event => {
    if (event.isComposing) return
    if (event.key === 'F7') {
      event.preventDefault()
      event.stopPropagation()
      showChange(event.shiftKey ? -1 : 1)
    }
    if (event.ctrlKey && event.code === 'KeyS') event.preventDefault()
  }, true)
  button('diff-close').onclick = () => dialog.close()
  dialog.onclose = () => {
    if (dialog.open) return
    request++
    // Monaco 0.58's shared hover factory captures the diff editor's service.
    // Keep one viewer for the page, but release each comparison and both texts.
    clear()
    sides = []
    left.replaceChildren()
    right.replaceChildren()
    active().focus()
  }
}
