import * as monaco from 'monaco-editor/editor/editor.api.js'

type Pane = monaco.editor.IStandaloneCodeEditor
type Model = monaco.editor.ITextModel
type DocumentTab = { model: Model, label: HTMLButtonElement }
type Item = { name: string, hint: string, run: () => void }
type Mode = 'commands' | 'lines' | 'marks' | 'files'

// Decorations belong to the shared model. Never put marks into the script or local storage.
function bookmarks(model: Model) {
  const rows = new Map<number, string[]>()
  for (const mark of model.getAllDecorations()) {
    if (mark.options.linesDecorationsClassName !== 'ph3-bookmark') continue
    const line = mark.range.startLineNumber
    const ids = rows.get(line) ?? []
    ids.push(mark.id)
    rows.set(line, ids)
  }
  return rows
}

export function setupNavigation<T extends DocumentTab>(
  pane: () => Pane, tabs: T[], activate: (tab: T) => void,
  files: () => Item[], clearRecent: () => void
) {
  const button = (id: string) => document.getElementById(id) as HTMLButtonElement
  const dialog = document.querySelector<HTMLDialogElement>('#navigation')!
  const input = document.querySelector<HTMLInputElement>('#nav-input')!
  const results = document.getElementById('nav-results')!
  const message = document.getElementById('nav-message')!
  const modes = ['commands', 'files', 'lines', 'marks'] as const
  let mode: Mode = 'commands'
  let items: Item[] = []
  let fileIndex: {item: Item, path: string}[] = []
  const normalize = (s: string) => s.normalize('NFKC').trim().toLowerCase()
  const indexFiles = () => files().map(item => ({item, path:normalize(item.name)}))
  let selected = 0

  function toggle() {
    const view = pane()
    const model = view.getModel()
    const line = view.getPosition()?.lineNumber
    if (!model || !line) return
    const existing = bookmarks(model).get(line)
    model.deltaDecorations(existing ?? [], existing ? [] : [{
      range: new monaco.Range(line, 1, line, 1),
      options: {
        linesDecorationsClassName: 'ph3-bookmark',
        stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges
      }
    }])
    document.getElementById('status')!.textContent =
      line + ' 行のブックマークを' + (existing ? '解除' : '追加') + 'しました'
    view.focus()
  }

  function jump(lineNumber: number, column = 1) {
    const view = pane()
    view.setPosition({ lineNumber, column })
    view.revealPositionInCenter({ lineNumber, column })
    view.focus()
  }

  function marks() {
    return tabs.flatMap(tab => [...bookmarks(tab.model).keys()].sort((a,b) => a-b)
      .map(line => ({ tab, line })))
  }

  function move(step: 1 | -1) {
    const rows = marks()
    if (!rows.length) { open('marks'); return }
    const model = pane().getModel()
    const index = tabs.findIndex(t => t.model === model)
    const at = pane().getPosition()!.lineNumber
    if (step < 0) rows.reverse()
    const target = rows.find(({tab, line}) => tab.model === model ?
      (line - at) * step > 0 : (tabs.indexOf(tab) - index) * step > 0) ?? rows[0]
    activate(target.tab)
    jump(target.line)
  }

  function commands(): Item[] {
    const actions: Item[] = [
      { name: '原稿をすばやく開く・最近使った項目', hint: 'Ctrl+P', run: () => open('files') },
      { name: '指定行へ移動', hint: 'Ctrl+G', run: () => open('lines') },
      { name: 'ブックマークの追加・解除', hint: 'Alt+F2', run: toggle },
      { name: 'ブックマーク一覧', hint: '', run: () => open('marks') },
      { name: '次のブックマーク', hint: 'F2', run: () => move(1) },
      { name: '前のブックマーク', hint: 'Shift+F2', run: () => move(-1) }
    ]
    for (const id of ['new','open','folder','save','copy','find','replace','grep','engine','ai-export','vector','color-picker','assets','split','compare',
      'toggle-tree','definition','references','symbols','api','dictionary','snippets','recover','settings']) {
      const target = button(id)
      if (target.hidden || target.disabled) continue
      const name = id === 'symbols' ? '識別子一覧' : id === 'definition' ? '定義へ移動' :
        id === 'toggle-tree' ? 'ファイル一覧の表示切替' : target.textContent!
      const hint = id === 'definition' ? 'F12' : target.title
      actions.push({ name, hint, run: () => target.click() })
    }
    for (const tab of tabs) {
      actions.push({ name: tab.label.title, hint: 'タブへ移動', run: () => activate(tab) })
    }
    return actions
  }

  function destination(query: string): Item[] {
    const model = pane().getModel()!
    const match = /^(\d+)(?::(\d+))?$/.exec(query)
    const line = Number(match?.[1])
    const column = Number(match?.[2] ?? 1)
    if (!match || line < 1 || line > model.getLineCount()) {
      message.textContent = '1 ～ ' + model.getLineCount() + ' の行番号を入力してください（例 12:3）'
      return []
    }
    const max = model.getLineMaxColumn(line)
    if (column < 1 || column > max || model.validatePosition({lineNumber:line,column}).column !== column) {
      message.textContent = 'この行の有効な列を指定してください（1 ～ ' + max + '）'
      return []
    }
    return [{ name: model.getLineContent(line).trim().slice(0, 100) || '空行',
      hint: line + ' 行 ' + column + ' 列', run: () => jump(line, column) }]
  }

  function select(index: number) {
    if (!items.length) return
    results.children[selected]?.setAttribute('aria-selected', 'false')
    selected = (index + items.length) % items.length
    const row = results.children[selected]
    row.setAttribute('aria-selected', 'true')
    input.setAttribute('aria-activedescendant', row.id)
    row.scrollIntoView({block:'nearest'})
  }

  function choose(item: Item) {
    dialog.close()
    pane().focus()
    item.run()
  }

  function render() {
    const query = normalize(input.value)
    message.textContent = ''
    if (mode === 'lines') items = destination(query)
    else if (mode === 'files') {
      const terms = query.replaceAll('\\','/').split(/\s+/)
      const matches = fileIndex.filter(({path}) => terms.every(term => path.includes(term)))
      items = matches.slice(0,100).map(match => match.item)
      message.textContent = matches.length > 100 ? matches.length + ' 件のうち先頭100件を表示。検索で絞り込めます。' :
        matches.length ? matches.length + ' 件　「最近」は閉じた原稿の履歴です。' : '該当する原稿がありません。'
    }
    else {
      const all = mode === 'commands' ? commands() : marks().map(({tab,line}) => ({
        name: tab.label.title + '　' + (tab.model.getLineContent(line).trim().slice(0, 80) || '空行'),
        hint: line + ' 行', run: () => { activate(tab); jump(line) }
      }))
      items = all.filter(item => normalize(item.name + ' ' + item.hint).includes(query))
      if (!items.length) message.textContent = all.length ? '該当する項目がありません' :
        '本文で Alt+F2 を押すと、その行にブックマークを追加できます。'
    }
    results.replaceChildren()
    input.removeAttribute('aria-activedescendant')
    items.forEach((item, i) => {
      const row = document.createElement('div')
      row.id = 'nav-option-' + i
      row.setAttribute('role', 'option')
      const name = document.createElement('span')
      name.textContent = name.title = item.name
      const hint = document.createElement('kbd')
      hint.textContent = item.hint
      row.append(name, hint)
      row.onclick = () => choose(item)
      results.append(row)
    })
    select(0)
  }

  function open(next: Mode) {
    mode = next
    fileIndex = mode === 'files' ? indexFiles() : []
    button('nav-clear').hidden = next !== 'files'
    if (!dialog.open) dialog.showModal()
    for (const id of modes) button('nav-' + id).setAttribute('aria-pressed', String(id === mode))
    input.value = ''
    input.placeholder = mode === 'files' ? '原稿名・パスを空白区切りで検索' :
      mode === 'lines' ? '行番号 または 行:列' :
      mode === 'marks' ? '原稿名・行の内容で検索' : '操作名・ショートカット・タブ名で検索'
    input.setAttribute('aria-label', input.placeholder)
    input.focus()
    render()
  }

  input.oninput = render
  input.onkeydown = event => {
    if (event.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (items[selected]) choose(items[selected])
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      select(selected + (event.key === 'ArrowDown' ? 1 : -1))
    }
  }
  dialog.onclose = () => {
    if (dialog.open) return
    items = []
    fileIndex = []
    results.replaceChildren()
    input.value = ''
  }
  dialog.oncancel = () => requestAnimationFrame(() => pane().focus())
  button('nav-close').onclick = () => { dialog.close(); pane().focus() }
  for (const id of modes) button('nav-' + id).onclick = () => open(id)
  button('nav-clear').onclick = () => { clearRecent(); fileIndex = indexFiles(); render(); input.focus() }
  button('commands').onclick = () => open('commands')
  button('position').onclick = () => open('lines')
  button('bookmark').onclick = toggle
  window.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || event.metaKey || event.defaultPrevented ||
        document.querySelector('dialog[open]')) return
    let run: (() => void) | undefined
    if (!event.altKey && event.ctrlKey && !event.shiftKey && event.code === 'KeyP') run = () => open('files')
    if (!event.altKey && event.ctrlKey && !event.shiftKey && event.code === 'KeyG') run = () => open('lines')
    if (!event.altKey && ((event.ctrlKey && event.shiftKey && event.code === 'KeyP') ||
        (!event.ctrlKey && !event.shiftKey && event.key === 'F1'))) run = () => open('commands')
    if (!event.ctrlKey && event.key === 'F2') {
      if (!event.altKey) run = () => move(event.shiftKey ? -1 : 1)
      else if (!event.shiftKey) run = toggle
    }
    if (!run) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (!event.repeat) run()
  }, true)
}
