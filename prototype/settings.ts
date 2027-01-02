import * as monaco from 'monaco-editor/editor/editor.api.js'
import { categories, choices, commands, defaults, initial, lexical, parsePreferences,
  standard, surfaces, validateKeys, type Base, type Palette } from './preferences'

type Editor = monaco.editor.IStandaloneCodeEditor
const field = (id: string) => document.getElementById(id) as HTMLInputElement
const select = (id: string) => document.getElementById(id) as HTMLSelectElement
const button = (id: string) => document.getElementById(id) as HTMLButtonElement
const shortcut = (event: KeyboardEvent) => {
  if (!event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return ''
  const key = /^Digit[0-9]$/.test(event.code) ? event.code.slice(-1) : event.key
  if (!/^[a-z0-9]$/i.test(key)) return ''
  return 'Ctrl+' + (event.shiftKey ? 'Shift+' : '') + key.toUpperCase()
}

function preview(palette: Palette) {
  const box = document.getElementById('preview')!
  box.style.backgroundColor = palette.colors['editor.background']
  box.style.color = palette.colors['editor.foreground']
  box.replaceChildren()
  function token(id: string, text: string) {
    const span = document.createElement('span')
    const style = palette.tokens[id]
    span.textContent = text
    span.style.color = style.foreground
    span.style.backgroundColor = style.background || ''
    span.style.fontWeight = style.bold ? 'bold' : 'normal'
    span.style.fontStyle = style.italic ? 'italic' : 'normal'
    span.dataset.token = id
    box.append(span)
  }
  token('type.identifier', '@Initialize')
  token('comment', '  // 配色見本\n')
  token('keyword', 'let ')
  token('variable', 'count')
  box.append(' = ')
  token('number', '12')
  box.append(';\n')
  token('builtin', 'WriteLog')
  box.append('(')
  token('string', '"春の空"')
  box.append(');\n')
  token('task', 'Fire')
  box.append('(')
  token('function', 'Angle')
  box.append('(')
  token('constant', 'pi')
  box.append('), ')
  token('unresolved', 'unknown')
  box.append(');')
}

// Monaco's standard token rules only render foreground and font style.
function tokenBackgrounds(pane: Editor) {
  const marks = pane.createDecorationsCollection()
  let enabled = new Set<string>()
  let timer = 0
  function refresh() {
    clearTimeout(timer)
    marks.clear()
    const model = pane.getModel()
    if (!enabled.size || !model || model.getValueLength() > 100000) return
    const lines = monaco.editor.tokenize(model.getValue(), 'ph3')
    const decorations: monaco.editor.IModelDeltaDecoration[] = []
    lines.forEach((tokens, i) => tokens.forEach((token, j) => {
      const id = token.type.replace(/\.ph3$/, '')
      if (!enabled.has(id)) return
      const end = tokens[j+1]?.offset ?? model.getLineLength(i+1)
      if (end > token.offset) decorations.push({
        range: new monaco.Range(i+1, token.offset+1, i+1, end+1),
        options: { inlineClassName: 'ph3-bg-' + id.replace('.', '-') }
      })
    }))
    marks.set(decorations)
  }
  pane.onDidChangeModel(refresh)
  pane.onDidChangeModelContent(() => {
    clearTimeout(timer)
    if (enabled.size) timer = window.setTimeout(refresh, 120)
  })
  return (ids: string[]) => { enabled = new Set(ids); refresh() }
}

export function setupSettings(editors: Editor[], models: () => monaco.editor.ITextModel[], focus: () => void) {
  const dialog = document.querySelector<HTMLDialogElement>('#preferences')!
  const key = 'ph3.settings.v1'
  const warning = document.getElementById('notice')!
  function notice(text: string, error = false) {
    warning.classList.toggle('error', error)
    warning.textContent = text
  }
  let state = initial()
  try {
    const stored = localStorage.getItem(key)
    if (stored) state = parsePreferences(stored, state)
    else {
      const old = JSON.parse(localStorage.getItem('ph3.preferences.v1') || '{}')
      for (const [id, values] of Object.entries(choices)) {
        if (values.includes(old?.[id])) state.options[id] = old[id]
      }
    }
  } catch { notice('保存済みの設定を読み込めません。初期設定を使用します。', true) }

  const base = () => state.options.theme as Base
  const palette = () => state.palettes[base()]
  const category = () => select('category').value
  const selected = () => palette().tokens[category()]
  const backgrounds = editors.map(tokenBackgrounds)
  const style = document.createElement('style')
  document.head.append(style)
  function renderColors() {
    const rule = selected()
    field('ink').value = rule.foreground
    field('tint').checked = !!rule.background
    field('paper').disabled = !rule.background
    field('paper').value = rule.background ?? palette().colors['editor.background']
    field('bold').checked = rule.bold
    field('italic').checked = rule.italic
    field('swatch').value = palette().colors[select('surface').value]
    document.getElementById('scope')!.textContent = lexical.some(id => id === category())
      ? '構文別の背景色は10万文字以下の原稿に反映します。'
      : '解析結果に反映します。未解決の識別子には編集中の名前も含みます。'
    preview(palette())
  }
  function apply(persist = true) {
    const {options, bindings} = state
    for (const [id, value] of Object.entries(options)) select(id).value = value
    for (const [id, value] of Object.entries(bindings)) {
      field('key-' + id).value = value
      button(id).title = value
    }
    document.body.classList.toggle('light', base() === 'vs')
    const {colors, tokens} = palette()
    const rules = Object.entries(tokens).map(([token, style]) => ({
      token, foreground: style.foreground.slice(1),
      fontStyle: [style.bold ? 'bold' : '', style.italic ? 'italic' : ''].join(' ').trim()
    }))
    monaco.editor.defineTheme('ph3-custom', {
      base: base(), inherit: true, rules,
      colors: { ...colors, 'editor.findMatchHighlightBackground': colors['editor.findMatchHighlightBackground'] + '99' }
    })
    monaco.editor.setTheme('ph3-custom')
    const ids = lexical.filter(id => tokens[id].background)
    const semantic = Object.keys(categories).filter(id => id==='keyword' || !lexical.some(key => key === id))
    style.textContent = semantic.map(id => {
      const rule = tokens[id]
      return '.monaco-editor .ph3-sem-' + id + '{color:' + rule.foreground + ' !important;' +
        (rule.background ? 'background-color:' + rule.background + '99;' : '') +
        'font-weight:' + (rule.bold ? 'bold' : 'normal') + ';font-style:' +
        (rule.italic ? 'italic' : 'normal') + '}'
    }).join('\n') + ids.map(id => '.ph3-bg-' + id.replace('.', '-') +
      '{background-color:' + tokens[id].background + '99}').join('\n')
    for (const pane of editors) pane.updateOptions({
      minimap: { enabled: options.map === 'on' },
      fontFamily: options.font + ', monospace',
      fontSize: Number(options.size),
      lineHeight: Math.round(Number(options.size) * Number(options.spacing)),
      wordWrap: options.wrap === 'on' ? 'on' : 'off'
    })
    for (const model of models()) model.updateOptions({ tabSize: Number(options.indent) })
    for (const update of backgrounds) update(ids)
    renderColors()
    if (persist) {
      try {
        localStorage.setItem(key, JSON.stringify(state))
        notice('この端末に保存しました。')
      } catch { notice('保存できないため今回の起動中のみ反映します。', true) }
    }
  }

  for (const id of ['font','spacing']) {
    for (const value of choices[id]) select(id).add(new Option(value, value))
  }
  for (const id of Object.keys(choices)) {
    select(id).addEventListener('change', () => {
      state.options[id] = select(id).value
      apply()
    })
  }
  for (const [id,name] of Object.entries(categories)) select('category').add(new Option(name,id))
  for (const [id,name] of Object.entries(surfaces)) select('surface').add(new Option(name,id))
  select('category').onchange = select('surface').onchange = renderColors
  for (const id of ['ink','tint','paper','bold','italic','swatch']) {
    field(id).oninput = () => {
      const rule = selected()
      rule.foreground = field('ink').value
      rule.background = field('tint').checked ? field('paper').value : null
      rule.bold = field('bold').checked
      rule.italic = field('italic').checked
      palette().colors[select('surface').value] = field('swatch').value
      apply()
    }
  }
  button('reset-color').onclick = () => {
    palette().tokens[category()] = standard(base()).tokens[category()]
    apply()
  }
  button('reset-theme').onclick = () => {
    if (!confirm('選択中の配色を標準に戻しますか？')) return
    state.palettes[base()] = standard(base())
    apply()
  }
  for (const [id,name] of Object.entries(commands)) {
    const label = document.createElement('label')
    const input = document.createElement('input')
    input.id = 'key-' + id
    input.readOnly = true
    input.placeholder = '未設定'
    label.append(name,input)
    document.getElementById('bindings')!.append(label)
    input.onkeydown = event => {
      if (['Tab','Escape','Shift','Control'].includes(event.key) || event.isComposing) return
      event.preventDefault()
      const value = shortcut(event)
      if (!value && !['Backspace','Delete'].includes(event.key)) return notice('Ctrl と英数字を押してください。', true)
      const next = { ...state.bindings, [id]: value }
      try {
        validateKeys(next)
        state.bindings = next
        apply()
      } catch (error) { notice(String(error), true) }
    }
  }
  button('reset-keys').onclick = () => { state.bindings = { ...defaults }; apply() }
  button('reset-all').onclick = () => {
    if (!confirm('配色・キーを含む全設定を初期化しますか？')) return
    state = initial()
    apply()
    select('drafts').dispatchEvent(new Event('change'))
  }
  function download(themeOnly: boolean) {
    const data = themeOnly ? {version:1, kind:'theme', base:base(), palette:palette()} : state
    const link = document.createElement('a')
    link.download = themeOnly ? 'ph3-theme.json' : 'ph3-settings.json'
    link.href = URL.createObjectURL(new Blob([JSON.stringify(data,null,2)], {type:'application/json'}))
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 60000)
  }
  button('export-theme').onclick = () => download(true)
  button('export-all').onclick = () => download(false)
  button('import').onclick = () => field('json').click()
  field('json').onchange = async () => {
    const file = field('json').files?.[0]
    field('json').value = ''
    if (!file) return
    try {
      if (file.size > 65536) throw Error('設定ファイルは 64 KiB までです。')
      const text = new TextDecoder('utf-8', {fatal:true}).decode(await file.arrayBuffer())
      const next = parsePreferences(text, state)
      const info = next.options.drafts === 'on' ? ' 下書きは端末に平文で保存されます。' : ''
      if (!dialog.open || !confirm('現在の設定に読み込んだ内容を反映しますか？' + info)) return
      state = next
      apply()
      select('drafts').dispatchEvent(new Event('change'))
    } catch (error) { notice('読み込みを中止しました。' + String(error), true) }
  }
  const pages = Array.from(dialog.querySelectorAll<HTMLButtonElement>('[data-page]'))
  for (const page of pages) page.onclick = () => {
    for (const tab of pages) {
      tab.setAttribute('aria-pressed', String(tab === page))
      document.getElementById(tab.dataset.page!)!.hidden = tab !== page
    }
  }
  pages[0].click()
  apply(false)
  button('settings').onclick = () => { pages[0].click(); dialog.showModal() }
  dialog.onclose = focus
  window.addEventListener('keydown', event => {
    if (document.querySelector('dialog[open]') || event.defaultPrevented) return
    const key = shortcut(event)
    if (!key) return
    const id = Object.keys(state.bindings).find(id => state.bindings[id] === key)
    if (!id) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (!event.repeat) button(id === 'save' && button('save').hidden ? 'copy' : id).click()
  }, true)
  return () => Number(state.options.indent)
}
