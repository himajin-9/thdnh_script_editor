import { readMode } from './encoding'
import type { Query, Result, Hit } from './grep-worker'

export type Change = Result & { file: File, version?: string }
type Options = {
  getOpen(file: File): { text: string, mixed: boolean, version: string } | undefined
  jump(file: File, hit: Hit): void
  apply(changes: Change[], replacement: string, save: boolean): Promise<void>
}

export function setupSearch(options: Options) {
  const dialog = document.querySelector<HTMLDialogElement>('#search-panel')!
  const input = (id: string) => dialog.querySelector<HTMLInputElement>('#' + id)!
  const message = dialog.querySelector('output')!
  const list = dialog.querySelector('ul')!
  const apply = dialog.querySelector<HTMLButtonElement>('#apply')!
  const cancel = dialog.querySelector<HTMLButtonElement>('#cancel-scan')!
  const term = input('term')
  const replacement = input('replacement')
  const save = input('save-batch')
  save.parentElement!.hidden = !window.ph3
  let files: File[] = []
  let worker: Worker | undefined
  let selected = new Set<Change>()

  function reset() {
    worker?.terminate()
    worker = undefined
    selected.clear()
    list.replaceChildren()
    apply.disabled = cancel.disabled = true
    message.textContent = ''
  }
  function open() {
    reset()
    save.checked = false
    dialog.showModal()
    term.focus()
    term.select()
    message.textContent = files.length ? files.length + ' ファイルが対象です。' : '先に「フォルダを開く」で選択してください。'
  }
  function preview(change: Change) {
    const row = document.createElement('li')
    const label = document.createElement('label')
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.disabled = change.mixed
    if (!change.mixed) {
      selected.add(change)
      box.checked = true
    }
    box.onchange = () => {
      if (box.checked) selected.add(change)
      else selected.delete(change)
      apply.disabled = !selected.size
    }
    label.append(box, change.file.webkitRelativePath + '（' + change.hits.length + '件）' +
      (change.mixed ? ' 読み取り専用' : ''))
    row.append(label)
    for (const hit of change.hits) {
      const jump = document.createElement('button')
      const del = document.createElement('del')
      const ins = document.createElement('ins')
      del.textContent = hit.match
      ins.textContent = replacement.value
      jump.append(hit.line + ' 行  ', hit.before, del, ins, hit.after)
      jump.onclick = () => {
        dialog.close()
        options.jump(change.file, hit)
      }
      row.append(jump)
    }
    list.append(row)
  }
  dialog.querySelector('#query')!.addEventListener('input', reset)
  dialog.querySelector('form')!.onsubmit = event => {
    event.preventDefault()
    reset()
    if (!files.length || !term.value) {
      message.textContent = 'フォルダを選んで検索語を入力してください。'
      return
    }
    const entries = files.map(file => ({ file, path: file.webkitRelativePath, ...options.getOpen(file) }))
    const query: Query = {
      term: term.value, regex: input('regex').checked, exact: input('exact').checked,
      exclude: input('exclude').value, files: entries,
      encoding: readMode()
    }
    const url = URL.createObjectURL(new Blob([GREP_WORKER], { type: 'text/javascript' }))
    const task = worker = new Worker(url)
    URL.revokeObjectURL(url)
    message.textContent = '検索中…'
    cancel.disabled = false
    task.onerror = () => {
      reset()
      message.textContent = '検索に失敗しました。'
    }
    task.onmessage = ({data}) => {
      if (worker !== task) return
      reset()
      if (data.error) {
        message.textContent = data.error
        return
      }
      for (const result of data.results as Result[]) {
        const { file, version } = entries[result.index]
        preview({ ...result, file, version })
      }
      message.textContent = data.results.length + ' ファイル・' + data.count + ' 件（読込不可・上限超過 ' + data.skipped + ' 件）'
      apply.disabled = !selected.size
    }
    task.postMessage(query)
  }
  cancel.onclick = () => {
    reset()
    message.textContent = '検索を中止しました。'
  }
  apply.onclick = () => {
    const changes = Array.from(selected)
    const count = changes.reduce((n, change) => n + change.hits.length, 0)
    if (!count || !confirm(changes.length + ' ファイルの ' + count + ' 件を置換しますか？' +
      (save.checked ? ' 未保存の編集も含め、ファイルごとに保存を確認します。' : ' タブに反映し、保存はしません。'))) return
    dialog.close()
    void options.apply(changes, replacement.value, save.checked)
  }
  document.getElementById('grep')!.onclick = open
  dialog.querySelector<HTMLButtonElement>('#exit-search')!.onclick = () => dialog.close()
  dialog.onclose = reset
  return (next: File[]) => { reset(); files = next }
}
