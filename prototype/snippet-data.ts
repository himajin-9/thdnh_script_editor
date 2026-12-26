export type Snippet = { name: string, text: string }
export const templates: Snippet[] = [
  {name:'ph3Single',text:'#東方弾幕風[Single]\n#ScriptVersion[3]\n#Title["タイトル"]\n\n@Initialize\n{\n  \n}\n\n@MainLoop\n{\n  yield;\n}\n'},
  {name:'ph3Init',text:'@Initialize\n{\n  \n}'},
  {name:'ph3Loop',text:'@MainLoop\n{\n  yield;\n}'},
  {name:'ph3Task',text:'task Fire()\n{\n  yield;\n}'}
]

export function validate(data: unknown): asserts data is Snippet[] {
  if (!Array.isArray(data) || data.length > 100) throw Error('登録できるのは100件までです。')
  const names = new Set(templates.map(t => t.name))
  for (const item of data) {
    if (!item || typeof item !== 'object' || Object.keys(item).some(k => k !== 'name' && k !== 'text'))
      throw Error('スニペットの項目を確認してください。')
    if (typeof item.name !== 'string' || !/^[\p{L}_][\p{L}\p{Nd}_]{0,39}$/u.test(item.name))
      throw Error('呼び出し名は40文字以内の文字・数字・下線で、先頭は数字以外にしてください。')
    if (names.has(item.name)) throw Error('その呼び出し名は使用中です。')
    names.add(item.name)
    if (typeof item.text !== 'string' || !item.text.trim() || item.text.length > 10000 || /[\uD800-\uDFFF]/u.test(item.text))
      throw Error('本文は空白以外を含む1万文字以内で入力してください。')
  }
}

export function readSnippets(bytes: Uint8Array): Snippet[] {
  const doc = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes))
  if (doc?.format !== 1 || Object.keys(doc).some(k => k !== 'format' && k !== 'snippets'))
    throw Error('スニペット形式 1 の JSON を選択してください。')
  validate(doc.snippets)
  if (!doc.snippets.length) throw Error('読み込めるスニペットがありません。')
  return doc.snippets.map(({name,text}: Snippet) => ({name,text:text.replace(/\r\n?/g,'\n')}))
}
