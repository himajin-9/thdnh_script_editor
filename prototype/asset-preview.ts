import type { editor } from 'monaco-editor/editor/editor.api.js'
import { checkMedia, literalAt, mediaPath, mediaPattern, mediaType } from './media'

export function setupAssets(active: () => editor.IStandaloneCodeEditor, script: () => File | undefined,
  load?: (file: File) => Promise<ArrayBuffer> | undefined) {
  const panel = document.querySelector<HTMLDialogElement>('#assets-panel')!
  const fileInput = panel.querySelector<HTMLInputElement>('#asset-file')!
  const filter = panel.querySelector<HTMLInputElement>('#asset-filter')!
  const list = document.getElementById('asset-list')!
  const stage = document.getElementById('asset-stage')!
  const title = document.getElementById('asset-title')!
  const info = document.getElementById('asset-info')!
  const message = document.getElementById('asset-message')!
  const files = new Map<string, File>()
  let url: string | undefined
  let generation = 0
  let reader: FileReader | undefined

  function reset() {
    generation++
    reader?.abort()
    reader = undefined
    const audio = stage.querySelector('audio')
    if (audio) {
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
    }
    if (url) URL.revokeObjectURL(url)
    url = undefined
    stage.replaceChildren()
    info.textContent = message.textContent = title.textContent = ''
  }

  async function preview(file: File, path: string) {
    reset()
    const ticket = generation
    title.textContent = path
    message.textContent = '読み込み中…'
    const fail = (reason: string) => {
      if (ticket !== generation) return
      reset()
      title.textContent = path
      message.textContent = reason
    }
    try {
      const type = mediaType(file.name, file.size)
      const data = await (load?.(file) ?? new Promise<ArrayBuffer>((resolve, reject) => {
        const pending = reader = new FileReader()
        pending.onload = () => resolve(pending.result as ArrayBuffer)
        pending.onerror = () => reject(pending.error)
        pending.onabort = () => reject(new DOMException('中止', 'AbortError'))
        pending.readAsArrayBuffer(file)
      }))
      if (generation !== ticket || !panel.open) return
      reader = undefined
      checkMedia(type, new Uint8Array(data))
      url = URL.createObjectURL(new Blob([data], {type}))
      const size = (file.size / 1024).toFixed(1) + ' KiB'
      const decodeError = () => fail('この環境で読み込めない形式、または破損したファイルです。')
      if (type.startsWith('image/')) {
        const image = new Image()
        image.alt = file.name
        image.onerror = decodeError
        image.onload = () => {
          if (ticket !== generation) return
          info.textContent = image.naturalWidth + ' × ' + image.naturalHeight + ' px　·　' + size
          message.textContent = 'クリックで原寸と全体表示を切り替えます。'
        }
        image.onclick = () => image.classList.toggle('actual-size')
        image.src = url
        stage.append(image)
      } else {
        const audio = document.createElement('audio')
        audio.controls = true
        audio.preload = 'metadata'
        audio.onerror = decodeError
        audio.onloadedmetadata = () => {
          if (ticket !== generation) return
          info.textContent = (Number.isFinite(audio.duration) ? audio.duration.toFixed(2) + ' 秒　·　' : '') + size
          message.textContent = '再生ボタンで試聴できます。'
        }
        const stop = document.createElement('button')
        stop.textContent = '停止'
        stop.onclick = () => { audio.pause(); audio.currentTime = 0 }
        audio.src = url
        stage.append(audio, stop)
      }
    } catch (e) {
      fail(e instanceof DOMException ? 'ファイルを読み直せません。フォルダを再選択してください。' : String(e))
    }
  }

  function render() {
    list.replaceChildren()
    const query = filter.value.trim().toLowerCase()
    const paths = [...files.keys()].filter(p => p.toLowerCase().includes(query))
    for (const path of paths.slice(0, 200)) {
      const button = document.createElement('button')
      button.textContent = path
      button.onclick = () => preview(files.get(path)!, path)
      list.append(button)
    }
    if (!paths.length) list.append(files.size ? '該当する素材がありません。' : '「フォルダを開く」で素材を含むフォルダを選択してください。')
    if (paths.length > 200) list.append('先頭200件を表示。検索で絞り込めます。')
    list.scrollTop = 0
  }

  filter.oninput = render
  document.getElementById('asset-browse')!.onclick = () => fileInput.click()
  fileInput.onchange = () => {
    const file = fileInput.files?.[0]
    fileInput.value = ''
    if (file && panel.open) void preview(file, file.name)
  }
  document.getElementById('asset-cursor')!.onclick = () => {
    const view = active()
    const pos = view.getPosition()
    const model = view.getModel()
    const raw = pos && model && literalAt(model.getLineContent(pos.lineNumber), pos.column - 1)
    const source = script()
    try {
      if (!raw) throw Error('固定のパスを引用符で囲み、その中にカーソルを置いてください。')
      const path = mediaPath(raw, source?.webkitRelativePath.split('/').slice(1).join('/'), [...files.keys()])
      void preview(files.get(path)!, path)
    } catch (e) {
      reset()
      message.textContent = String(e)
    }
  }
  document.getElementById('assets')!.onclick = () => {
    filter.value = ''
    render()
    message.textContent = '素材を選択してください。'
    panel.showModal()
  }
  panel.onclose = () => {
    if (panel.open) return
    reset()
    list.replaceChildren()
    active().focus()
  }
  return (selected: File[]) => {
    reset()
    files.clear()
    for (const file of selected) {
      if (mediaPattern.test(file.name)) files.set(file.webkitRelativePath.split('/').slice(1).join('/'), file)
    }
    if (panel.open) render()
  }
}
