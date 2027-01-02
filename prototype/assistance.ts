import * as monaco from 'monaco-editor/editor/editor.api.js'
import 'monaco-editor/editor/contrib/suggest/browser/suggestController.js'
import 'monaco-editor/editor/contrib/parameterHints/browser/parameterHints.js'
import 'monaco-editor/editor/contrib/hover/browser/hoverContribution.js'
import { snippets } from './snippets'
import { inCode, callAt, visibleNames, type Index, type SymbolEntry } from './language'
import { categories } from './preferences'
import { catalog } from './catalog'
import { labels, referenceIndex, searchRows, type Entry } from './dictionary'
import { contexts, qualifiedOnly, registry, relation, source, type Registration } from './generation-api'
import { entryAt, memberAt } from './qualified'
import { loopAt } from './do-while'
import { continueAt, continueText } from './loop-continue'
import { indexedAt, indexedCompletions, indexedOps } from './indexed-assignment'
import { constantKeyword, inInitializer } from './constants'

function registrations(index:Index) {
  if (index.generation && index.context) return registry(index.generation,index.context).available
}

function sourceText(entry:Entry) {
  return [entry.table && '登録表 ' + entry.table,entry.source,entry.line && entry.line + ' 行'].filter(Boolean).join('　') || '外部辞書'
}
const kinds = monaco.languages.CompletionItemKind
const icons = {builtin:kinds.Function, function:kinds.Function, task:kinds.Method,
  variable:kinds.Variable, constant:kinds.Constant, unresolved:kinds.Text}

function signature(index: Index, entry: SymbolEntry) {
  const def = entry.definition
  if (entry.kind === 'builtin') {
    const items = registrations(index)
    const info = items ? items.get(entry.name)?.entry : catalog.entries.get(entry.name)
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
  const items = registrations(index)
  const item = entry.api && items?.get(entry.name)
  const data = entry.kind==='builtin' && (items ? items.get(entry.name)?.entry : catalog.entries.get(entry.name))
  const lines = [categories[entry.kind] + '　' + entry.name + (args ? '(' + args.join(', ') + ')' : '')]
  const group = !items && entry.kind==='builtin' && catalog.groups.get(entry.name)
  if (group && group.length>1) {
    for (const row of group) lines.push(countLabel(row)+'　'+sourceText(row))
  }
  if (data) {
    if (data.unknown) lines.push(countLabel(data))
    if (data.description) lines.push(data.description)
    if (data.returns) lines.push('戻り値　' + data.returns)
    if (!item) lines.push(sourceText(data),'ph3 ' + catalog.doc.revision)
  }
  if (item && index.context) {
    if (index.generation===4 && relation(item)) lines.push(relation(item))
    lines.push('登録表 '+item.table+'　'+contexts[index.context]+'　辞書 v2　世代 '+index.generation,
      '本体 '+source.commit.slice(0,8)+'　F12 で API 一覧')
  }
  if (entry.constant) {
    const {form,value} = entry.constant
    lines.push((form==='enum'?'列挙子':'定数')+'（読み取り専用・世代 4）')
    if (value) lines.push('初期値　'+(value.type==='boolean'?String(!!value.value):
      value.type==='char'?JSON.stringify(String.fromCharCode(value.value)):String(value.value)))
  }
  if (def) lines.push((def.path === index.root ? 'この原稿' : def.path) + '　' + def.line + ' 行　F12 で移動')
  return lines.join('\n')
}

export function setupAssistance(lookup: (model: monaco.editor.ITextModel) => Promise<Index | undefined>) {
  monaco.languages.registerHoverProvider('ph3',{
    async provideHover(model,pos,cancel) {
      const index = await lookup(model)
      if (!index || cancel.isCancellationRequested) return
      const offset = model.getOffsetAt(pos)
      const keyword = constantKeyword(index,offset)
      if (keyword) return {contents:[{value:(keyword.word==='const'
        ? '`const Limit = 8;`　初期値には数値・文字・真偽値と先に定義した定数を使えます。'
        : '`enum { Off, On = 3, Auto };`　最初は 0、以後は直前の値に 1 を加えます。Auto は 4 です。')+
        '  \n世代 4・本体 L-03 対応が必要です。宣言後は書き換えられません。'}]}
      const assignment = indexedAt(index,offset)
      if (assignment) {
        const {head,array,overload} = assignment
        const [name,operation] = indexedOps.get(head.word)!
        const link = overload ? 'F12 で演算に使う関数 '+name+' の宣言へ移動' :
          array.definition ? 'F12 で配列の宣言へ移動' : ''
        return {contents:[{value:'`a[i] '+head.word+' 値`　世代 4・本体 L-05 前半が必要です。  \n'+
          '添字を一度だけ計算し、元の値を保持してから右辺を一度だけ評価します。'+
          (overload?'関数 '+name:operation)+' の結果を同じ位置に書き戻します。配列自体の再代入や長さの変更があると書き戻せません。'+
          (link?'  \n'+link:'')}]}
      }
      const statement = continueAt(index,offset,false)
      if (statement) {
        const {target} = statement
        const jump = target ? '  \nF12 で '+target.word+'（'+(target.path===index.root?'この原稿':'別の原稿')+' '+target.line+' 行）へ移動' : ''
        return {contents:[{value:'`continue;`　世代 4・本体 L-02 対応が必要です。  \n'+
          '同じ実行単位の最も内側のループで、残りの処理を飛ばして次の反復に進みます。do-while では条件を判定します。'+jump}]}
      }
      const loop = loopAt(index,offset,false)
      if (loop) {
        const other = loop.target
        const jump = other ? '  \nF12 で '+other.word+'（'+(other.path===index.root?'この原稿':'別の原稿')+' '+other.line+' 行）へ移動' : ''
        return {contents:[{value:'`do { … } while (条件);`　世代 4・本体 L-01 対応が必要です。  \n'+
          '本文を一度実行し、条件が真なら繰り返します。break と return は条件を飛ばし、yield は中断位置から再開します。'+jump}]}
      }
      const entry = entryAt(index,offset,false)
      if (!entry) return
      const value = describe(index,entry).replace(/[\\*_{}[\]()<>#!|\x60]/g,'\\$&').replaceAll('\n','  \n')
      return { contents:[{value}] }
    }
  })
  const {KeyCode, KeyMod} = monaco
  const typing = 'editorTextFocus && editorLangId == ph3 && !editorReadonly'
  const choosing = typing + ' && suggestWidgetVisible && !editorTabMovesFocus'
  // Monaco applies selectionMode only to automatic suggestions. Use that mode
  // for its shortcuts too, and override "focusSuggestion" if the list is already open.
  const show = {
    command:'editor.action.triggerSuggest', commandArgs:{auto:true},
    when:typing + ' && !suggestWidgetHasFocusedSuggestion'
  }
  monaco.editor.addKeybindingRules([
    {keybinding:KeyCode.Tab,command:'selectNextSuggestion',when:choosing},
    {keybinding:KeyMod.Shift | KeyCode.Tab,command:'selectPrevSuggestion',when:choosing},
    {...show,keybinding:KeyMod.CtrlCmd | KeyCode.Space,when:show.when + ' && !isMac'},
    {...show,keybinding:KeyMod.CtrlCmd | KeyCode.KeyI},
    {...show,keybinding:KeyMod.WinCtrl | KeyCode.Space,when:show.when + ' && isMac'},
    {...show,keybinding:KeyMod.Alt | KeyCode.Escape,when:show.when + ' && isMac'}
  ])

  monaco.languages.registerCompletionItemProvider('ph3',{
    triggerCharacters:[':'],
    async provideCompletionItems(model,pos,context,cancel) {
      const index = await lookup(model)
      if (!index || cancel.isCancellationRequested) return
      const word = model.getWordUntilPosition(pos)
      const offset = model.getOffsetAt(pos)
      const qualifier = memberAt(index,offset)
      const end = qualifier ? model.getWordAtPosition(pos)?.endColumn ?? pos.column : pos.column
      const range = new monaco.Range(pos.lineNumber,word.startColumn,pos.lineNumber,end)
      const items = registrations(index)
      const suggestions = []
      for (const [name,kind] of visibleNames(index,offset,catalog.names)) {
        const native = kind==='builtin' || kind==='constant' ? items?.get(name) : undefined
        const group = !items && kind === 'builtin' && catalog.groups.get(name)
        const insertText = qualifier ? name.slice(qualifier.scope.length+2) : name
        if (qualifier && !insertText.startsWith(word.word)) continue
        const detail = native ? native.table+(native.entry?'　'+countLabel(native.entry):'') :
          group ? group.map(e=>countLabel(e)+'　'+(e.table ?? '')).join(' / ') : ''
        suggestions.push({label:name,range,insertText,filterText:insertText,kind:icons[kind],
          sortText:(kind === 'builtin' || kind === 'constant' ? '1' : '0') + name,
          detail:categories[kind]+(detail ? '　'+detail : '')})
      }
      if (!qualifier && inCode(index,offset) && !inInitializer(index,offset)) {
        const atEnd = (model.getWordAtPosition(pos)?.endColumn ?? pos.column)===pos.column
        const start=offset-word.word.length
        if (atEnd && index.constantSlots.some(([from,to])=>from<=start && start<=to)) {
          const suffix=model.getLineContent(pos.lineNumber).slice(pos.column-1)
          const terminator=/^\s*;/.test(suffix)?'':';'
          for (const [label,detail,text] of [
            ['const','読み取り専用の定数','const ${1:Limit} = ${2:8}'],
            ['enum','無名列挙・先頭は 0','enum { ${1:Off}, ${2:On} = ${3:3}, ${4:Auto} }']
          ]) if (label.startsWith(word.word)) suggestions.push({
            label,range,kind:kinds.Keyword,detail:detail+'（世代 4・L-03）',
            sortText:'0z'+label,insertText:text+terminator+'$0',
            insertTextRules:monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
          })
        }
        if (atEnd && !word.word) {
          for (const item of indexedCompletions(index,offset)) suggestions.push({
            ...item,range,kind:kinds.Operator,sortText:'0!'+item.label,
            detail:'配列の要素を更新（'+item.detail+'、世代 4・L-05 前半）'
          })
        }
        const insertText = atEnd && 'continue'.startsWith(word.word) && continueText(index,offset-word.word.length)
        if (insertText) {
          suggestions.push({label:'continue;',range,insertText,kind:kinds.Keyword,sortText:'0continue',
            detail:'最も内側のループの次の反復へ（世代 4・本体 L-02 対応が必要）'})
        }
        if (index.generation===4 && 'do'.startsWith(word.word) && atEnd &&
            /(?:^|[;{}])\s*$/.test(model.getLineContent(pos.lineNumber).slice(0,word.startColumn-1))) {
          suggestions.push({label:'do … while',range,insertText:'do {\n\t$0\n} while (false);',kind:kinds.Snippet,
            sortText:'0do',detail:'本文の後で条件を判定（世代 4・本体 L-01 対応が必要）',
            insertTextRules:monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet})
        }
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
      const group = !index.context && call.entry.kind==='builtin' && catalog.groups.get(call.entry.name)
      if (group && group.length>1) {
        const signatures = group.map(e=>({
          label:e.name+'('+(e.unknown ? '引数の個数は不明' : labels(e).join(', '))+')　'+e.table,
          parameters:labels(e).map(label=>({label}))
        }))
        return {dispose(){},value:{activeSignature:0,activeParameter:call.argument,signatures}}
      }
      const args = signature(index,call.entry)
      if (!args) return
      const item = call.entry.api && registrations(index)?.get(call.entry.name)
      const documentation = item && qualifiedOnly.has(item.name) ? relation(item) : undefined
      return {dispose(){}, value:{activeSignature:0,activeParameter:call.argument,
        signatures:[{label:call.entry.name + '(' + args.join(', ') + ')',documentation,
          parameters:args.map(label=>({label}))}]}}
    }
  })
  return setupReference()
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
  let items:Map<string,Registration>|undefined
  let profile = ''
  let definition = ''
  let extended = false
  function search() {
    arity.disabled = kind.value === 'constant'
    if (arity.disabled) arity.value = ''
    hits = searchRows(index, query.value, kind.value, arity.value, scope.value === 'name')
    if (definition) {
      const at = hits.findIndex(row=>row.name===definition)
      if (at>0) hits.unshift(...hits.splice(at,1))
    }
    count.textContent = profile + '　' + hits.length + ' 件'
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
      label.textContent = name+'　'+(data ? countLabel(data) : '定数')+(items || catalog.doc.engine ? '　'+table : '')
      const source = document.createElement('div')
      source.textContent = data ? sourceText(data) : table ? '登録表 '+table : '定数'
      const item = items?.get(name)
      if (extended && item && relation(item)) source.textContent += '\n'+relation(item)
      else if (item?.alias) source.textContent += '\n世代 4 でもこの名前を使えます。任意の修飾名　'+item.alias+'（「世代4へ移行」で差分を確認）'
      if (name===definition) row.open = true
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
  return (root?:Index,target='') => {
    definition = target
    if (target) {
      query.value = target
      kind.value = scope.value = 'all'
      arity.value = ''
    }
    items = root && registrations(root)
    extended = root?.generation===4
    if (root?.generation===null) {
      profile = '世代を判定できません。「識別子」でエラーを確認してください。'
      count.title = ''
      index = []
    } else if (items && root?.context && root.generation) {
      profile = '辞書 v2　世代 '+root.generation+'　'+contexts[root.context]+'　'+source.commit.slice(0,8)
      count.title = source.commit+'\nSHA-256 '+source.sha256[root.generation]
      index = Array.from(items.values(),item=>{
        const {name,table,entry} = item
        const details = [
          table,extended && relation(item),entry?.description,entry?.example,entry?.source,
          entry?.returns,...(entry ? labels(entry) : [])
        ].filter(Boolean).join(' ').toLowerCase()
        return entry ? {name,table,entry,arity:entry.arguments.length,details} :
          {name,table,entry:undefined,arity:null,details}
      })
    } else {
      profile = 'ph3 ' + catalog.doc.revision
      count.title = ''
      index = referenceIndex(catalog.doc)
    }
    const counts = new Set(index.flatMap(row=>typeof row.arity==='number' ? [row.arity] : []))
    const previous = arity.value
    arity.replaceChildren(new Option('指定なし',''))
    for (const n of [...counts].sort((a,b) => a-b)) arity.add(new Option(n + ' 個',String(n)))
    if (index.some(row=>row.arity==='unknown')) arity.add(new Option('不明','unknown'))
    if (previous && [...arity.options].some(option=>option.value===previous)) arity.value = previous
    search()
    definition = ''
    dialog.showModal()
    query.select()
  }
}
