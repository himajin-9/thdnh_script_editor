// IDs are shared by the JSON format, the lexical theme and future semantic tokens.
export const categories = {
  keyword: '予約語', comment: 'コメント', string: '文字列', number: '数値',
  'type.identifier': 'ヘッダ・イベント',
  builtin: '標準関数', function: 'ユーザー関数', task: 'ユーザータスク',
  variable: '変数', constant: '定数', unresolved: '未解決の識別子'
}
export type Category = keyof typeof categories
export const lexical: Category[] = ['keyword', 'comment', 'string', 'number', 'type.identifier']
export const surfaces = {
  'editor.background': '背景', 'editor.foreground': '本文',
  'editorLineNumber.foreground': '行番号', 'editorLineNumber.activeForeground': '現在の行番号',
  'editor.selectionBackground': '選択範囲', 'editor.lineHighlightBackground': 'カーソル行',
  'editor.findMatchBackground': '検索中の一致', 'editor.findMatchHighlightBackground': '他の一致',
  'editorCursor.foreground': 'カーソル', 'editorError.foreground': '診断（エラー）',
  'editorWarning.foreground': '診断（警告）'
}
export type Base = 'vs' | 'vs-dark'
export const commands = {
  new: '新規', open: '開く', save: '保存', copy: '別名保存', grep: '横断検索',
  folder: 'フォルダを開く', split: '左右分割', recover: '復旧', settings: '設定', 'toggle-tree': '一覧'
}
export const defaults: Record<string, string> = {
  new:'Ctrl+N', open:'Ctrl+O', save:'Ctrl+S', copy:'Ctrl+Shift+S', grep:'Ctrl+Shift+F',
  folder:'', split:'', recover:'', settings:'', 'toggle-tree':''
}
export type Style = { foreground: string, background: string | null, bold: boolean, italic: boolean }
export type Palette = { colors: Record<string, string>, tokens: Record<string, Style> }
export function standard(base: Base): Palette {
  const dark = base === 'vs-dark'
  const colors = dark
    ? ['#1e1e1e','#d4d4d4','#858585','#c6c6c6','#264f78','#252526','#76532b','#634522','#aeafad','#f14c4c','#cca700']
    : ['#ffffff','#202020','#426784','#152935','#add6ff','#f4f7fa','#f6b766','#ffde94','#222222','#e51400','#946800']
  const ink = dark
    ? ['#569cd6','#79ae68','#ce9178','#b5cea8','#4ec9b0','#dcdcaa','#ebcfac','#c586c0','#9cdcfe','#4fc1ff','#f48771']
    : ['#0000ff','#008000','#a31515','#098658','#00776e','#745300','#864400','#8e3390','#001080','#0059a6','#ad1c15']
  return {
    colors: Object.fromEntries(Object.keys(surfaces).map((id,i) => [id,colors[i]])),
    tokens: Object.fromEntries(Object.keys(categories).map((id,i) =>
      [id,{foreground: ink[i], background:null, bold:false, italic:false}]))
  }
}

export const choices: Record<string, string[]> = {
  theme: ['vs-dark','vs'], size:['16','12','14','18','20','24','28'], indent:['2','4','8'],
  wrap:['off','on'], map:['off','on'], drafts:['off','on'], keep:['5','3','10','20'],
  font:['Consolas','Cascadia Mono','MS Gothic','Meiryo','Yu Gothic','monospace'],
  spacing:['1.6','1.2','1.4','1.8','2']
}
export function initial() {
  return {
    version: 1, kind: 'settings',
    options: Object.fromEntries(Object.entries(choices).map(([key, values]) => [key, values[0]])),
    palettes: { 'vs-dark': standard('vs-dark'), vs: standard('vs') },
    bindings: { ...defaults }
  }
}
export type Preferences = ReturnType<typeof initial>

function check(ok: unknown, reason = '設定の形式または値が不正です。'): asserts ok {
  if (!ok) throw Error(reason)
}
function record(data: unknown, keys: string[]): asserts data is Record<string, unknown> {
  check(data && typeof data === 'object' && !Array.isArray(data) &&
    Object.keys(data).length === keys.length && keys.every(k => Object.hasOwn(data, k)))
}
const color = (s: unknown) => typeof s === 'string' && /^#[0-9a-f]{6}$/i.test(s)
function validatePalette(data: unknown): asserts data is Palette {
  record(data, ['colors','tokens'])
  record(data.colors, Object.keys(surfaces))
  check(Object.values(data.colors).every(color))
  record(data.tokens, Object.keys(categories))
  for (const rule of Object.values(data.tokens)) {
    record(rule, ['foreground','background','bold','italic'])
    check(color(rule.foreground) && (rule.background === null || color(rule.background)) &&
      typeof rule.bold === 'boolean' && typeof rule.italic === 'boolean')
  }
}
export function validateKeys(keys: Record<string, unknown>) {
  const used = new Map<string,string>()
  for (const [id,key] of Object.entries(keys)) {
    if (key === '') continue
    check(typeof key === 'string' && /^Ctrl\+(Shift\+)?[A-Z0-9]$/.test(key),
      'Ctrl または Ctrl+Shift と英数字を組み合わせてください。')
    check(!/^Ctrl\+(?:[ACDFGHKLPQRTUVWXYZ]|Shift\+[ACDEGHIKLNOPRTVWXYZ])$/.test(key),
      key + ' は標準操作用に予約されています。')
    check(!used.has(key), key + ' は「' + used.get(key) + '」と重複しています。')
    used.set(key, commands[id as keyof typeof commands])
  }
}

export function parsePreferences(text: string, previous: Preferences): Preferences {
  check(text.length <= 65536, '設定ファイルは 64 KiB までです。')
  const data = JSON.parse(text)
  check(data?.version === 1, '対応していない設定バージョンです。')
  if (data.kind === 'theme') {
    record(data, ['kind','version','base','palette'])
    check(data.base === 'vs' || data.base === 'vs-dark')
    validatePalette(data.palette)
    const next = structuredClone(previous)
    next.options.theme = data.base
    next.palettes[data.base] = data.palette
    return next
  }
  record(data, ['kind','version','options','bindings','palettes'])
  check(data.kind === 'settings')
  record(data.options, Object.keys(choices))
  for (const [id,allowed] of Object.entries(choices)) {
    const item = data.options[id]
    check(typeof item === 'string' && allowed.includes(item))
  }
  record(data.palettes, ['vs','vs-dark'])
  for (const theme of Object.values(data.palettes)) validatePalette(theme)
  record(data.bindings, Object.keys(commands))
  validateKeys(data.bindings)
  return data as Preferences
}
