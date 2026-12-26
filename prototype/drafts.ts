import type { Source } from './document'

const prefix = 'ph3.draft.'
type Draft = Pick<Source, 'format' | 'newline'> & {name: string, text: string, time: number}

export function storeDraft(key: string, draft: Draft | null) {
  if (draft) localStorage.setItem(prefix + key, JSON.stringify(draft))
  else localStorage.removeItem(prefix + key)
}

export function listDrafts(restore: (draft: Draft) => void) {
  const list = document.getElementById('draft-list')!
  list.replaceChildren()
  try {
    for (const key of Object.keys(localStorage).filter(k => k.startsWith(prefix))) {
      const row = document.createElement('div')
      const open = document.createElement('button')
      const remove = document.createElement('button')
      try {
        const draft: Draft = JSON.parse(localStorage.getItem(key)!)
        if (typeof draft.name !== 'string' || typeof draft.text !== 'string' ||
            !Number.isFinite(draft.time) || !['LF','CR','CRLF','なし'].includes(draft.newline) ||
            !['CP932','UTF-16LE BOM','UTF-8','UTF-8 BOM'].includes(draft.format)) throw Error()
        open.textContent = draft.name + ' · ' + new Date(draft.time).toLocaleString('ja-JP')
        open.onclick = () => restore(draft)
      } catch {
        open.textContent = '読み込めない下書き'
        open.disabled = true
      }
      remove.textContent = '削除'
      remove.onclick = () => {
        if (!confirm('この下書きを削除しますか？')) return
        localStorage.removeItem(key)
        listDrafts(restore)
      }
      row.append(open, remove)
      list.append(row)
    }
    if (!list.childElementCount) list.textContent = '下書きはありません。'
  } catch {
    list.textContent = '端末の保存領域を利用できません。'
  }
}
