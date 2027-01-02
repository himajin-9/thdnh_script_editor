import * as monaco from 'monaco-editor/editor/editor.api.js'

import { templates, validate, readSnippets, type Snippet } from './snippet-data'

const key = 'ph3.snippets.v1'
let custom: Snippet[] = []
export const snippets = () => [...custom,...templates]

export function setupSnippets(active: () => monaco.editor.IStandaloneCodeEditor) {
  const dialog = document.querySelector<HTMLDialogElement>('#snippet-panel')!
  const list = document.querySelector<HTMLSelectElement>('#snippet-list')!
  const query = document.querySelector<HTMLInputElement>('#snippet-filter')!
  const kind = document.querySelector<HTMLSelectElement>('#snippet-kind')!
  const count = document.getElementById('snippet-count')!
  const name = document.querySelector<HTMLInputElement>('#snippet-name')!
  const body = document.querySelector<HTMLTextAreaElement>('#snippet-body')!
  const message = document.getElementById('snippet-message')!
  const button = (id:string) => document.querySelector<HTMLButtonElement>('#snippet-'+id)!
  let selected = ''
  let snapshot = ''
  let failure = ''
  let stored: string | null = null
  try {
    stored = localStorage.getItem(key)
    const data: unknown = JSON.parse(stored ?? '[]')
    validate(data)
    custom = data
  } catch {
    failure = '登録データを読み込めません。上書き防止のため保存・削除を停止しました。'
  }
  const state = () => JSON.stringify([name.value,body.value])
  const discard = () => state() === snapshot || confirm('スニペットの未保存の変更を破棄しますか？')
  function select(value: string) {
    const item = snippets().find(s => s.name === value)
    const builtin = templates.some(t => t.name === value)
    selected = list.value = value
    name.value = builtin ? '' : value
    body.value = item?.text ?? ''
    button('delete').disabled = !!failure || builtin || !item
    button('save').disabled = button('import').disabled = !!failure
    button('export').disabled = !custom.length
    message.textContent = failure || (builtin ? '別の呼び出し名を付けて保存できます。' : '登録後は名前を入力し、Ctrl+Space で候補を表示。Tab で選び、Enter で挿入します。')
    snapshot = state()
  }
  const normalize = (text:string) => text.normalize('NFKC').toLowerCase()
  let index: {item:Snippet, builtin:boolean, text:string}[] = []
  let hits: Snippet[] = []
  function filter() {
    const terms = normalize(query.value).trim().split(/\s+/)
    hits = index.filter(({builtin,text}) =>
      (kind.value === 'all' || builtin === (kind.value === 'builtin')) &&
      terms.every(term => text.includes(term))
    ).map(entry => entry.item)
    // Filtering must not change the target of save/delete or discard an edit.
    const outside = selected && !hits.some(item => item.name === selected)
    list.replaceChildren(new Option('新規登録',''))
    if (outside) list.add(new Option('選択中（条件外）　' + selected,selected))
    for (const item of hits) list.add(new Option((templates.includes(item) ? '見本　' : '')+item.name,item.name))
    list.value = selected
    count.textContent = (hits.length ? hits.length + ' 件' : '該当なし') +
      (hits.length === 1 ? '　検索欄で Enter を押すと選択できます。' : '')
  }
  function clearFilters() {
    query.value = ''
    kind.value = 'all'
    filter()
  }
  function render(value: string) {
    index = snippets().map(item => ({
      item, builtin:templates.includes(item), text:normalize(item.name + ' ' + item.text)
    }))
    selected = value
    clearFilters()
    select(value)
  }
  function choose(value:string) {
    if (selected !== value && discard()) {
      select(value)
      filter()
    } else list.value = selected
  }
  list.onchange = () => choose(list.value)
  query.oninput = filter
  kind.onchange = filter
  button('clear').onclick = () => { clearFilters(); query.focus() }
  query.onkeydown = event => {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || event.repeat) return
    event.preventDefault()
    if (hits.length === 1) choose(hits[0].name)
  }
  function commit(next: Snippet[]) {
    validate(next)
    if (failure || localStorage.getItem(key) !== stored)
      throw Error('登録内容が変わりました。再読み込みしてください。')
    const serialized = JSON.stringify(next)
    localStorage.setItem(key, serialized)
    stored = serialized
    custom = next
  }
  function persist(remove: boolean) {
    const next = custom.filter(s => s.name !== selected)
    if (!remove) next.unshift({name:name.value.trim(),text:body.value})
    try {
      commit(next)
      render(remove ? '' : next[0].name)
      message.textContent = remove ? '削除しました。' : '保存しました。'
    } catch (error) {
      message.textContent = '保存できません。' + String(error)
    }
  }
  button('save').onclick = () => persist(false)
  button('selection').onclick = () => {
    const pane = active()
    const model = pane.getModel()
    const ranges = pane.getSelections()
    if (!model || ranges?.length !== 1 || ranges[0].isEmpty() ||
        model.getValueLengthInRange(ranges[0]) > 10000) {
      message.textContent = '原稿で1万文字以内の範囲を1か所選択してください。'
      return
    }
    const text = model.getValueInRange(ranges[0])
    if (!text.trim()) { message.textContent = '空白だけの範囲は登録できません。'; return }
    if (!discard()) return
    render('')
    body.value = text
    name.focus()
    message.textContent = '呼び出し名を入力して保存してください。'
  }
  button('export').onclick = () => {
    const link = document.createElement('a')
    link.download = 'ph3-snippets.json'
    const blob = new Blob([JSON.stringify({format:1,snippets:custom},null,2)],{type:'application/json'})
    link.href = URL.createObjectURL(blob)
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 60000)
    message.textContent = '保存済みの ' + custom.length + ' 件を書き出しました。見本と編集中の変更は含みません。'
  }

  const file = document.querySelector<HTMLInputElement>('#snippet-file')!
  const preview = document.querySelector<HTMLDialogElement>('#snippet-preview')!
  const rows = document.getElementById('snippet-rows')!
  const report = document.getElementById('snippet-report')!
  const apply = button('apply')
  let request = 0
  dialog.onclose = () => { request++ }
  button('import').onclick = () => file.click()
  file.onchange = async () => {
    const input = file.files?.[0]
    file.value = ''
    if (!input) return
    const ticket = ++request
    try {
      if (input.size > 8 * 1024 * 1024) throw Error('JSON は8 MiB以内にしてください。')
      const bytes = await input.arrayBuffer()
      if (ticket !== request || !dialog.open) return
      const incoming = readSnippets(new Uint8Array(bytes))
      rows.replaceChildren()
      const existing = new Map(custom.map(item => [item.name,item]))
      const choices = incoming.map(item => {
        const before = existing.get(item.name)
        const same = before?.text === item.text
        const row = document.createElement('div')
        const label = document.createElement('label')
        const check = document.createElement('input')
        check.type = 'checkbox'
        check.checked = !before
        check.disabled = same
        label.append(check, (same ? '同一' : before ? '置換' : '追加') + '　' + item.name)
        const details = document.createElement('details')
        const summary = document.createElement('summary')
        summary.textContent = before && !same ? '本文を比較' : '本文を見る'
        details.append(summary)
        const show = (title:string,text:string) => {
          const code = document.createElement('pre')
          code.textContent = text
          details.append(title,code)
        }
        if (before && !same) show('登録済み',before.text)
        show('読み込み元',item.text)
        row.append(label,details)
        rows.append(row)
        return {item,check}
      })
      const chosen = () => choices.filter(c => c.check.checked).map(c => c.item)
      function update() {
        const selected = chosen()
        const add = selected.filter(item => !existing.has(item.name)).length
        const total = custom.length + add
        report.textContent = '追加 ' + add + ' 件　置換 ' + (selected.length-add) + ' 件　適用後 ' + total + ' / 100 件'
        apply.disabled = !selected.length || total > 100
      }
      rows.onchange = update
      apply.onclick = () => {
        if (!discard()) return
        try {
          const changes = chosen()
          const next = new Map(existing)
          for (const item of changes) next.set(item.name,item)
          commit([...next.values()])
          preview.close()
          render(changes[0].name)
          message.textContent = changes.length + ' 件を取り込みました。'
        } catch (error) { report.textContent = '取り込めません。' + String(error) }
      }
      update()
      preview.showModal()
      rows.scrollTop = 0
    } catch (error) {
      if (ticket === request && dialog.open) message.textContent = '読み込めません。' + String(error)
    }
  }
  preview.onclose = () => {
    if (preview.open) return
    rows.replaceChildren()
    rows.onchange = apply.onclick = null
  }
  button('delete').onclick = () => {
    if (confirm(selected + ' を削除しますか？')) persist(true)
  }
  button('insert').onclick = () => {
    const pane = active()
    const range = pane.getSelection()
    if (!range || pane.getOption(monaco.editor.EditorOption.readOnly) || !body.value.trim()) {
      message.textContent = '本文と原稿の編集可否を確認してください。'
      return
    }
    if (state() !== snapshot && !confirm('登録せず、現在の本文を原稿に挿入しますか？')) return
    dialog.close()
    pane.focus()
    pane.pushUndoStop()
    pane.executeEdits('ph3-snippet',[{range,text:body.value}])
    pane.pushUndoStop()
  }
  dialog.oncancel = event => { if (!discard()) event.preventDefault() }
  button('close').onclick = () => { if (discard()) dialog.close() }
  document.getElementById('snippets')!.onclick = () => {
    render('')
    dialog.showModal()
  }
}
