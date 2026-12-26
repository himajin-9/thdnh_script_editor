import * as monaco from 'monaco-editor/editor/editor.api.js'
import 'monaco-editor/editor/contrib/suggest/browser/suggestController.js'
import 'monaco-editor/editor/contrib/parameterHints/browser/parameterHints.js'
import 'monaco-editor/editor/contrib/hover/browser/hoverContribution.js'
import { snippets } from './snippets'
import { inCode, callAt, visibleNames, type Index, type SymbolEntry } from './language'
import { categories } from './preferences'
import { catalog } from './catalog'
import { labels, referenceIndex, searchRows, type Entry } from './dictionary'

function sourceText(entry:Entry) {
  return [entry.table && '登録表 ' + entry.table,entry.source,entry.line && entry.line + ' 行'].filter(Boolean).join('　') || '外部辞書'
}
const kinds = monaco.languages.CompletionItemKind
const icons = {builtin:kinds.Function, function:kinds.Function, task:kinds.Method,
  variable:kinds.Variable, constant:kinds.Constant, unresolved:kinds.Text}

function signature(index: Index, entry: SymbolEntry) {
  const def = entry.definition
  if (entry.kind === 'builtin') {
    const info = catalog.entries.get(entry.name)
    if (info && !info.unknown) return labels(info)
  }
  if (def && (entry.kind === 'task' || entry.kind === 'function'))
    return index.signatures.get(def.path + ':' + def.start)
}

function countLabel(entry:Entry) {
  return entry.unknown ? '引数の個数は不明' : '引数 '+entry.arguments.length+' 個'
}

function describe(index: Index, entry: SymbolEntry) {
  const args = signature(index,entry)
  const def = entry.definition
  const data = entry.kind === 'builtin' && catalog.entries.get(entry.name)
  const lines = [categories[entry.kind] + '　' + entry.name + (args ? '(' + args.join(', ') + ')' : '')]
  const group = entry.kind==='builtin' && catalog.groups.get(entry.name)
  if (group && group.length>1) {
    for (const row of group) lines.push(countLabel(row)+'　'+sourceText(row))
  }
  if (data) {
    if (data.unknown) lines.push(countLabel(data))
    if (data.description) lines.push(data.description)
    if (data.returns) lines.push('戻り値　' + data.returns)
    lines.push(sourceText(data),'ph3 ' + catalog.doc.revision)
  }
  if (def) lines.push((def.path === index.root ? 'この原稿' : def.path) + '　' + def.line + ' 行　F12 で移動')
  return lines.join('\n')
}

export function setupAssistance(lookup: (model: monaco.editor.ITextModel) => Promise<Index | undefined>) {
  setupReference()
  monaco.languages.registerHoverProvider('ph3',{
    async provideHover(model,pos,cancel) {
      const index = await lookup(model)
      if (!index || cancel.isCancellationRequested) return
      const offset = model.getOffsetAt(pos)
      const entry = index.entries.find(e => e.path === index.root && e.start <= offset && offset < e.start+e.name.length)
      if (!entry) return
      const value = describe(index,entry).replace(/[\\*_{}[\]()<>#!|\x60]/g,'\\$&').replaceAll('\n','  \n')
      return { contents:[{value}] }
    }
  })
  monaco.languages.registerCompletionItemProvider('ph3',{
    async provideCompletionItems(model,pos,context,cancel) {
      const index = await lookup(model)
      if (!index || cancel.isCancellationRequested) return
      const word = model.getWordUntilPosition(pos)
      const range = new monaco.Range(pos.lineNumber,word.startColumn,pos.lineNumber,pos.column)
      const suggestions = []
      for (const [name,kind] of visibleNames(index,model.getOffsetAt(pos),catalog.names)) {
        const group = kind === 'builtin' && catalog.groups.get(name)
        suggestions.push({label:name,range,insertText:name,kind:icons[kind],
          sortText:(kind === 'builtin' || kind === 'constant' ? '1' : '0') + name,
          detail:categories[kind] + (group ? '　'+group.map(e=>countLabel(e)+'　'+(e.table ?? '')).join(' / ') : '')})
      }
      if (inCode(index,model.getOffsetAt(pos))) {
        for (const item of snippets()) suggestions.push({
          label:item.name, range, insertText:item.text, kind:kinds.Snippet, sortText:'0'+item.name,
          detail:'スニペット', insertTextRules:monaco.languages.CompletionItemInsertTextRule.KeepWhitespace
        })
      }
      return {suggestions}
    }
  })
  monaco.languages.registerSignatureHelpProvider('ph3',{
    signatureHelpTriggerCharacters:['(',','],
    async provideSignatureHelp(model,pos,cancel) {
      const index = await lookup(model)
      if (!index || cancel.isCancellationRequested) return
      const call = callAt(index,model.getOffsetAt(pos))
      if (!call) return
      const group = call.entry.kind==='builtin' && catalog.groups.get(call.entry.name)
      if (group && group.length>1) {
        const signatures = group.map(e=>({
          label:e.name+'('+(e.unknown ? '引数の個数は不明' : labels(e).join(', '))+')　'+e.table,
          parameters:labels(e).map(label=>({label}))
        }))
        return {dispose(){},value:{activeSignature:0,activeParameter:call.argument,signatures}}
      }
      const args = signature(index,call.entry)
      if (!args) return
      return {dispose(){}, value:{activeSignature:0,activeParameter:call.argument,
        signatures:[{label:call.entry.name + '(' + args.join(', ') + ')',
          parameters:args.map(label=>({label}))}]}}
    }
  })
}

function setupReference() {
  const dialog = document.querySelector<HTMLDialogElement>('#api-panel')!
  const query = document.querySelector<HTMLInputElement>('#api-filter')!
  const count = document.getElementById('api-count')!
  const list = document.getElementById('api-list')!
  const select = (id: string) => dialog.querySelector<HTMLSelectElement>('#api-' + id)!
  const kind = select('kind'), arity = select('arity'), scope = select('scope'), page = select('page')
  const pageSize = 100
  let index: ReturnType<typeof referenceIndex> = []
  let hits: typeof index = []
  function search() {
    arity.disabled = kind.value === 'constant'
    if (arity.disabled) arity.value = ''
    hits = searchRows(index, query.value, kind.value, arity.value, scope.value === 'name')
    count.textContent = 'ph3 ' + catalog.doc.revision + '　' + hits.length + ' 件'
    page.replaceChildren()
    for (let i=0; i<hits.length; i+=pageSize)
      page.add(new Option((i+1) + '～' + Math.min(i+pageSize,hits.length) + ' 件目',String(i)))
    page.hidden = hits.length <= pageSize
    render()
  }
  function render() {
    const start = Number(page.value)
    const fragment = document.createDocumentFragment()
    if (!hits.length) fragment.append('該当する項目がありません。検索条件を変更してください。')
    for (const {name,entry:data,table} of hits.slice(start,start+pageSize)) {
      const row = document.createElement('details')
      const label = document.createElement('summary')
      label.textContent = name+'　'+(data ? countLabel(data) : '定数')+(catalog.doc.engine ? '　'+table : '')
      const source = document.createElement('div')
      source.textContent = data ? sourceText(data) : table ? '登録表 '+table : '定数'
      row.append(label)
      if (data) {
        const text = document.createElement('div')
        text.textContent = [data.unknown ? name+'（引数の個数は不明）' : name + '(' + labels(data).join(', ') + ')',data.description,
          data.returns && '戻り値　' + data.returns].filter(Boolean).join('\n')
        row.append(text)
        if (data.example) {
          const code = document.createElement('pre')
          code.textContent = data.example
          row.append(code)
        }
      }
      row.append(source)
      fragment.append(row)
    }
    list.replaceChildren(fragment)
    list.scrollTop = 0
  }
  page.onchange = render
  query.oninput = search
  kind.onchange = arity.onchange = scope.onchange = search
  document.getElementById('api-clear')!.onclick = () => {
    query.value = arity.value = ''
    kind.value = scope.value = 'all'
    search()
    query.focus()
  }
  document.getElementById('api')!.onclick = () => {
    index = referenceIndex(catalog.doc)
    const counts = new Set(catalog.doc.functions.flatMap(entry => entry.unknown ? [] : [entry.arguments.length]))
    const previous = arity.value
    arity.replaceChildren(new Option('指定なし',''))
    for (const n of [...counts].sort((a,b) => a-b)) arity.add(new Option(n + ' 個',String(n)))
    if (catalog.doc.functions.some(entry=>entry.unknown)) arity.add(new Option('不明','unknown'))
    if (previous && [...arity.options].some(option=>option.value===previous)) arity.value = previous
    search()
    dialog.showModal()
    query.select()
  }
}
