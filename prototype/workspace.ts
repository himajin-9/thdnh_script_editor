type Selection = { selected: File[], root?: string, skipped?: number, engine?: [number,string] | null }

export function setupTree(open: (file: File) => void,
  changed: (files: File[], selection: Selection) => Promise<boolean>,
  pick?: () => Promise<Selection | undefined>) {
  const input = document.querySelector<HTMLInputElement>('#directory')!
  const tree = document.getElementById('tree')!
  const panel = document.querySelector('aside')!
  const toggle = document.getElementById('toggle-tree')!
  function visible(show: boolean) {
    panel.hidden = !show
    toggle.setAttribute('aria-expanded', String(show))
  }
  toggle.onclick = () => visible(panel.hidden)
  const button = document.getElementById('folder')!
  if (pick) button.title = 'フォルダを選択 / Shift+クリックで初回は別名保存の一覧を開く'
  button.onclick = async event => {
    if (!pick || event.shiftKey) return input.click()
    const selection = await pick()
    if (selection) await render(selection)
  }
  input.onchange = () => {
    const selected = Array.from(input.files || [])
    input.value = ''
    if (selected.length) void render({selected})
  }
  async function render(selection: Selection) {
    const files = selection.selected.filter(file => /\.(txt|dnh|dat)$/i.test(file.name))
    if (!await changed(files, selection)) return
    tree.replaceChildren()
    visible(true)
    if (!files.length) {
      tree.textContent = '対象の原稿がありません。画像・音声は「素材」から確認できます。'
      return
    }
    const dirs = new Map<string, HTMLElement>([['', tree]])
    files.sort((a,b) => a.webkitRelativePath.localeCompare(b.webkitRelativePath, 'ja', { numeric: true }))
    for (const file of files) {
      let parent = tree
      let path = ''
      for (const part of file.webkitRelativePath.split('/').slice(0, -1)) {
        path += '/' + part
        if (!dirs.has(path)) {
          const folder = document.createElement('details')
          const summary = document.createElement('summary')
          summary.textContent = part
          folder.open = parent === tree
          folder.append(summary)
          parent.append(folder)
          dirs.set(path, folder)
        }
        parent = dirs.get(path)!
      }
      const button = document.createElement('button')
      button.textContent = file.name
      button.title = file.webkitRelativePath
      button.onclick = () => open(file)
      parent.append(button)
    }
  }
}
