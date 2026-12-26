export function setupTree(open: (file: File) => void, changed: (files: File[], selected: File[]) => Promise<boolean>) {
  const input = document.querySelector<HTMLInputElement>('#directory')!
  const tree = document.getElementById('tree')!
  const panel = document.querySelector('aside')!
  const toggle = document.getElementById('toggle-tree')!
  function visible(show: boolean) {
    panel.hidden = !show
    toggle.setAttribute('aria-expanded', String(show))
  }
  toggle.onclick = () => visible(panel.hidden)
  document.getElementById('folder')!.onclick = () => input.click()
  input.onchange = async () => {
    const selected = Array.from(input.files || [])
    const files = selected.filter(file => /\.(txt|dnh|dat)$/i.test(file.name))
    input.value = ''
    if (!await changed(files, selected)) return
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
