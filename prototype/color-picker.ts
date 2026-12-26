import { editor } from 'monaco-editor/editor/editor.api.js'
import { components, fromHex, rgbHex } from './color'

export function setupColorPicker(active: () => editor.IStandaloneCodeEditor, busy: () => boolean) {
  const panel = document.querySelector<HTMLDialogElement>('#color-panel')!
  const input = (id: string) => panel.querySelector<HTMLInputElement>('#color-' + id)!
  const mode = panel.querySelector<HTMLSelectElement>('select')!
  const picker = input('swatch')
  const hex = input('hex')
  const result = input('result')
  const sample = panel.querySelector<HTMLElement>('#color-sample')!
  const message = panel.querySelector<HTMLElement>('#color-message')!
  const apply = panel.querySelector<HTMLButtonElement>('#color-apply')!
  const fields = ['a','r','g','b'].map(input)
  const sliders = [...panel.querySelectorAll<HTMLInputElement>('input[type=range]')]
  const setRGB = (rgb: number[]) => rgb.forEach((n,i) => fields[i+1].value = String(n))

  document.getElementById('color-picker')!.onclick = () => {
    const pane = active()
    const model = pane.getModel()
    const version = model?.getVersionId()
    const range = pane.getSelection()
    const single = pane.getSelections()?.length === 1
    const selection = model && range && range.startLineNumber === range.endLineNumber &&
      range.endColumn - range.startColumn <= 80 ? model.getValueInRange(range) : ''
    const initial = components(selection)
    const blocked = () => {
      if (!model || !range || busy() || active() !== pane || pane.getModel() !== model ||
          model.isDisposed() || model.getVersionId() !== version) return '原稿の状態を確認して開き直してください。'
      if (pane.getOption(editor.EditorOption.readOnly)) return '読み取り専用の原稿です。'
      if (!single || !pane.getSelection()?.equalsSelection(range) || pane.getSelections()?.length !== 1)
        return '挿入位置を1か所だけ指定してください。'
      if (!range.isEmpty() && !initial) return '置換する場合はカンマ区切りの整数値を3個か4個だけ選択してください。'
      return ''
    }
    let invalidHex = false
    function update(source?: HTMLInputElement) {
      const alpha = mode.value === 'ARGB'
      fields[0].disabled = sliders[0].disabled = !alpha
      const values = components(fields.slice(alpha ? 0 : 1).map(field => field.value).join(','))
      if (source) invalidHex = source === hex && !fromHex(hex.value)
      if (!values || invalidHex) {
        apply.disabled = true
        result.value = ''
        sample.style.background = 'transparent'
        message.textContent = invalidHex ? '16進数を #RRGGBB 形式で入力してください。' : '各成分は0～255の整数で入力してください。'
        return
      }
      fields.forEach((field,i) => sliders[i].value = field.value)
      picker.value = rgbHex(values)
      if (source !== hex) hex.value = picker.value.toUpperCase()
      sample.style.background = picker.value
      sample.style.opacity = String(alpha ? values[0] / 255 : 1)
      result.value = values.join(', ')
      message.textContent = blocked()
      apply.disabled = !!message.textContent
    }

    mode.value = initial?.length === 4 ? 'ARGB' : 'RGB'
    fields[0].value = initial?.length === 4 ? String(initial[0]) : '255'
    setRGB(initial?.slice(-3) ?? [64, 192, 160])
    mode.onchange = () => update()
    fields.forEach((field,i) => {
      field.oninput = () => update(i ? field : undefined)
      sliders[i].oninput = () => { field.value = sliders[i].value; update(i ? field : undefined) }
    })
    for (const control of [picker,hex]) control.oninput = () => {
      const rgb = fromHex(control.value)
      if (rgb) setRGB(rgb)
      update(control)
    }
    apply.textContent = range?.isEmpty() ? '原稿に挿入' : '選択範囲を置換'
    apply.onclick = () => {
      if (apply.disabled || !range) return
      const reason = blocked()
      if (reason) { message.textContent = reason; apply.disabled = true; return }
      pane.pushUndoStop()
      const text = selection.replace(selection.trim(), result.value)
      const ok = pane.executeEdits('ph3-color', [{range, text}])
      pane.pushUndoStop()
      if (ok) panel.close()
      else message.textContent = '原稿に反映できませんでした。'
    }
    update()
    panel.showModal()
  }
  panel.onclose = () => {
    if (panel.open) return
    apply.onclick = mode.onchange = null
    for (const control of [picker, hex, ...fields, ...sliders]) control.oninput = null
    active().focus()
  }
}
