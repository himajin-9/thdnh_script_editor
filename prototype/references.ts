import type { SymbolEntry } from './language'
import { matchesEntry } from './qualified'
import { categories } from './preferences'

const labels = { declaration: '宣言', call: '呼び出し', reference: '参照' }
const pageSize = 100

export function setupReferences() {
  const panel = document.querySelector<HTMLDialogElement>('#references-panel')!
  const list = document.getElementById('references-list')!
  const filter = document.querySelector<HTMLSelectElement>('#references-kind')!
  const previous = document.querySelector<HTMLButtonElement>('#references-prev')!
  const next = document.querySelector<HTMLButtonElement>('#references-next')!
  const count = document.getElementById('references-count')!
  let generation = 0

  function close() {
    if (!panel.open && !list.hasChildNodes()) return
    generation++
    if (panel.open) panel.close()
    list.replaceChildren()
    filter.onchange = previous.onclick = next.onclick = null
  }
  panel.addEventListener('close', () => { if (!panel.open) close() })

  function show(target: SymbolEntry, entries: SymbolEntry[], root: string, name: string,
    read: (path: string) => Promise<string | undefined>, jump: (entry: SymbolEntry) => void) {
    const declarations = entries.filter(e => e.role === 'declaration').length
    document.getElementById('references-title')!.textContent = target.name
    document.getElementById('references-summary')!.textContent =
      categories[target.kind] + '　宣言 ' + declarations + ' 件 ・ 使用 ' + (entries.length - declarations) + ' 件'
    filter.value = 'all'
    let rows = entries
    let start = 0
    function render() {
      const version = ++generation
      const end = Math.min(rows.length, start + pageSize)
      count.textContent = rows.length ? (start + 1) + '–' + end + ' / ' + rows.length : '0 件'
      previous.disabled = !start
      next.disabled = end === rows.length
      list.replaceChildren()
      const files = new Map<string, Promise<string | undefined>>()
      for (const entry of rows.slice(start, end)) {
        const button = document.createElement('button')
        button.disabled = true
        const location = document.createElement('span')
        const role = document.createElement('b')
        role.textContent = labels[entry.role]
        const path = entry.path === root ? name : entry.path
        location.textContent = path + '　' + entry.line + ' 行'
        const preview = document.createElement('code')
        preview.textContent = entry.name
        button.append(role, location, preview)
        button.onclick = () => { close(); jump(entry) }
        list.append(button)
        // Only fetch visible excerpts. A re-index, page change or dismissal
        // invalidates outstanding reads, including reads of unopened includes.
        if (!files.has(entry.path)) files.set(entry.path, read(entry.path))
        void files.get(entry.path)!.then(text => {
          if (version !== generation) return
          const at = entry.start
          if (text === undefined || !matchesEntry(text,entry)) {
            preview.textContent = '位置を確認できません。原稿を再読込してください。'
            return
          }
          button.disabled = false
          const lineStart = text.lastIndexOf('\n', at - 1) + 1
          location.textContent += ' ' + (at - lineStart + 1) + ' 列'
          const before = text.slice(Math.max(lineStart, at - 40), at)
          const end = entry.parts?.at(-1)?.[1] ?? at+entry.name.length
          const after = text.slice(end,end+80).split('\n')[0]
          const mark = document.createElement('mark')
          mark.textContent = entry.parts?.length===1 ? text.slice(at,end) : entry.name
          preview.replaceChildren(before.trimStart(), mark, after)
        })
      }
      if (!rows.length) list.append('この種類の参照はありません。')
      list.scrollTop = 0
    }
    filter.onchange = () => {
      rows = filter.value === 'all' ? entries : entries.filter(e => e.role === filter.value)
      start = 0
      render()
    }
    previous.onclick = () => { start -= pageSize; render() }
    next.onclick = () => { start += pageSize; render() }
    render()
    panel.showModal()
  }
  return { show, close }
}
