import { dictionarySymbols, importDictionary, snapshotDictionary, commitId, matchEngine, fromCoverage, changes, labels, limit, parseDictionary, restoreLibrary, type Dictionary, type Entry } from './dictionary'
import names from './names.json'
import api from './api.json'
import { reference } from './reference'

const standard:Dictionary = {
  format:1, revision:names.revision, constants:names.constant,
  functions:Object.entries(api).map(([name,[count,table,source]]) => {
    const info = reference.get(name)
    if (info && info.args.length !== count) throw Error('引数の不一致　' + name)
    return {name,table:String(table),source:String(source),
      arguments:info?.args ?? Array.from({length:Number(count)},(_,i) => '引数'+(i+1)),
      description:info?.description,returns:info?.returns,example:info?.example,line:info?.line}
  })
}
const key = 'ph3.dictionaries.v2'
function build(doc:Dictionary) {
  const {groups,names} = dictionarySymbols(doc)
  const entries = new Map([...groups].flatMap(([name,rows])=>rows.length===1 ? [[name,rows[0]] as const] : []))
  return {doc,entries,groups,names:{...names,standard:doc===standard}}
}
export let catalog = build(standard)

export function setupDictionary(changed:()=>void) {
  const el = (id:string) => document.getElementById('dict-'+id)!
  const dialog = el('panel') as HTMLDialogElement
  const file = el('file') as HTMLInputElement
  const apply = el('apply') as HTMLButtonElement
  const status = el('status')
  const diff = el('diff')
  const field = (id:string) => el(id) as HTMLInputElement
  let pending:Dictionary | undefined
  let failure = ''
  const profiles = el('profiles') as HTMLSelectElement
  const generate = el('generate') as HTMLButtonElement
  const remove = el('remove') as HTMLButtonElement
  let library = new Map<string,Dictionary>()
  let links = new Map<string,string>()
  let engine = ''
  const bind = el('bind') as HTMLButtonElement
  const unbind = el('unbind') as HTMLButtonElement
  let snapshot:string|null = null
  try {
    snapshot = localStorage.getItem(key)
    const restored = restoreLibrary(snapshot,localStorage.getItem('ph3.dictionary.v1'),standard)
    links = restored.links
    library = restored.profiles
    catalog = build(library.get(restored.active) ?? standard)
  } catch {
    failure = '保存した辞書を復元できません。標準辞書を使用しています。'
  }
  function persist(next:Map<string,Dictionary>, doc:Dictionary, mapping = links) {
    try {
      if (localStorage.getItem(key) !== snapshot) {
        status.textContent = '別の画面で辞書が変更されました。原稿を保存し、再起動してください。'
        return false
      }
      const text = JSON.stringify({links:[...mapping],profiles:[...next.values()].map(snapshotDictionary),active:doc === standard ? '' : doc.revision})
      localStorage.setItem(key,text)
      snapshot = text
      links = mapping
      library = next
      return true
    } catch {
      status.textContent = '保存できません。空き容量を確認してください。使用中の辞書は変更されていません。'
      return false
    }
  }
  function badge() {
    const button = document.getElementById('dictionary')!
    const version = catalog.doc === standard ? '標準' : catalog.doc.revision
    button.textContent = failure ? '辞書 要確認' : '辞書　' + version
    button.title = '使用中の辞書　' + version
  }
  badge()
  function clear() {
    pending = undefined
    apply.disabled = true
    diff.textContent = ''
  }
  function current() {
    const {doc} = catalog
    profiles.replaceChildren(new Option('標準辞書',''))
    for (const version of library.keys()) profiles.add(new Option(version,version))
    profiles.value = doc === standard ? '' : doc.revision
    remove.disabled = true
    let number = 1
    while (library.has('custom-'+number)) number++
    field('revision').value = doc === standard ? 'custom-'+number : doc.revision
    el('edit').hidden = !!doc.engine
    generate.disabled = !!doc.engine
    el('readonly').hidden = !doc.engine
    result()
    el('active').textContent = (doc === standard ? '標準　' : '使用中　') + doc.revision +
      '　関数 ' + doc.functions.length + ' 件　定数 ' + doc.constants.length + ' 件'
  }
  function preview(doc:Dictionary) {
    if (doc.engine && engine && doc.engine.commit?.toLowerCase()!==engine) {
      clear()
      status.textContent = '本体と辞書のコミット ID が一致しません。照合を解除して別の版を選べます。'
      return
    }
    const lines = changes(catalog.doc,doc)
    pending = doc
    status.textContent = '変更先　' + doc.revision + '　差分 ' + lines.length + ' 件'
    if (doc.engine) status.textContent += '　本体辞書 v1　'+(engine ? 'コミット ID 一致' : '本体未照合')+
      '　登録表と引数数の比較です。引数名・型・解説は引き継ぎません。'
    diff.textContent = lines.join('\n') || '関数・定数に変更はありません。'
    apply.disabled = false
  }
  function parse(text:string) {
    clear()
    try { preview(parseDictionary(text,standard)) }
    catch (error) { status.textContent = '読み込めません　' + String(error).slice(0,200) }
  }
  let readId = 0
  function result() {
    bind.disabled = !engine || !!failure || (!!catalog.doc.engine && catalog.doc.engine.commit?.toLowerCase()!==engine)
    el('forget').hidden = !engine
    unbind.disabled = !links.has(engine)
    if (!engine) {
      el('result').textContent = ''
      return
    }
    const {doc,reason} = matchEngine(engine,standard,library,links)
    const version = doc === standard ? '標準辞書' : doc?.revision
    el('result').textContent = '本体　' + engine + '\n' + reason +
      (doc ? '　' + version + (doc === catalog.doc ? '（使用中）' : '') : '')
  }
  function readEngineFile(id:string, trigger:string, handle:(text:string)=>void) {
    const input = el(id) as HTMLInputElement
    el(trigger).onclick = () => input.click()
    input.onchange = async () => {
      const source = input.files?.[0]
      if (!source) return
      input.value = ''
      const ticket = ++readId
      clear()
      if (id === 'commit') {
        engine = ''
        field('target').value = ''
      }
      current()
      status.textContent = '読み込み中…'
      try {
        if (source.size > (id === 'commit' ? 256 : limit)) throw Error('ファイルサイズが上限を超えています。')
        const text = new TextDecoder('utf-8',{fatal:true}).decode(await source.arrayBuffer())
        if (ticket === readId) handle(text)
      } catch (error) {
        if (ticket === readId) status.textContent = '読み込めません　' + String(error).slice(0,200)
      }
    }
  }
  readEngineFile('commit','detect',text => {
    engine = commitId(text)
    field('target').value = engine
    result()
    const {doc} = matchEngine(engine,standard,library,links)
    if (!doc) {
      status.textContent = '一致なし。辞書を読み込むか、使用中の辞書を手動で関連付けてください。'
      return
    }
    profiles.value = doc === standard ? '' : doc.revision
    profiles.dispatchEvent(new Event('change'))
  })
  el('forget').onclick = () => {
    readId++
    engine = ''
    field('target').value = ''
    clear()
    current()
    status.textContent = '本体の照合を解除しました。保存した関連付けは保持しています。'
  }
  function associate(add:boolean) {
    if (!engine || failure) return
    const version = catalog.doc === standard ? '' : catalog.doc.revision
    const next = new Map(links)
    const action = add ? '使用中の「' + (version || '標準辞書') + '」を関連付けますか？' : '手動の関連付けを解除しますか？'
    if (!confirm('本体 ' + engine + '\n' + action)) return
    if (add) next.set(engine,version)
    else next.delete(engine)
    if (!persist(library,catalog.doc,next)) return
    readId++
    clear()
    current()
    status.textContent = add ? '関連付けを保存しました。' : '解除しました。版名と登録表による照合は引き続き有効です。'
  }
  bind.onclick = () => associate(true)
  unbind.onclick = () => associate(false)
  readEngineFile('csv','generate',text => {
    const {doc,retained} = fromCoverage(text,field('target').value.trim(),catalog.doc)
    preview(doc)
    status.textContent += '　関数 ' + doc.functions.length + ' 件中 ' + retained +
      ' 件は使用中の情報を継承。引数の意味・解説は別途確認してください。'
  })
  field('target').oninput = () => {
    readId++
    clear()
    status.textContent = '生成する版名を指定して登録表を選んでください。'
  }
  profiles.onchange = () => {
    readId++
    clear()
    const doc = library.get(profiles.value) ?? standard
    remove.disabled = doc === standard || doc === catalog.doc
    if (doc !== catalog.doc) (el('edit') as HTMLDetailsElement).open = false
    if (doc === catalog.doc) status.textContent = '現在使用中の辞書です。'
    else preview(doc)
  }
  remove.onclick = () => {
    const doc = library.get(profiles.value)
    if (!doc || doc === catalog.doc) return
    const mapping = new Map([...links].filter(([,version]) => version !== doc.revision))
    const removed = links.size - mapping.size
    if (!confirm('保存済みの辞書「' + doc.revision + '」' +
        (removed ? 'と本体への関連付け ' + removed + ' 件' : '') + 'を削除しますか？')) return
    const next = new Map(library)
    next.delete(doc.revision)
    readId++
    clear()
    if (!persist(next,catalog.doc,mapping)) return
    current()
    status.textContent = '選択した辞書を削除しました。'
  }
  file.onchange = async () => {
    const input = file.files?.[0]
    if (!input) return
    file.value = ''
    current()
    const editor = el('edit') as HTMLDetailsElement
    editor.open = false
    const id = ++readId
    clear()
    status.textContent = '読み込み中…'
    try {
      if (input.size > limit) throw Error('1 MiB を超えています。')
      const text = new TextDecoder('utf-8',{fatal:true}).decode(await input.arrayBuffer())
      if (id === readId) preview(importDictionary(text,standard,input.name,engine))
    } catch (error) {
      if (id === readId) status.textContent = '読み込めません　' + String(error)
    }
  }
  el('load').onclick = () => file.click()
  el('reset').onclick = () => { profiles.value = ''; profiles.dispatchEvent(new Event('change')) }
  el('export').onclick = () => {
    const link = document.createElement('a')
    const output = catalog.doc.engine ?? catalog.doc
    link.download = catalog.doc.engine ? 'engine-api.json' : 'ph3-dictionary.json'
    const pretty = new Blob([JSON.stringify(output,null,2)],{type:'application/json'})
    const compact = () => new Blob([JSON.stringify(output)],{type:'application/json'})
    link.href = URL.createObjectURL(pretty.size <= limit ? pretty : compact())
    link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),30000)
  }
  apply.onclick = () => {
    if (!pending) return
    const next = new Map(library)
    if (failure && !confirm('復元できなかった保存データを置き換えますか？')) return
    if (pending !== standard) {
      const previous = library.get(pending.revision)
      if (previous && previous !== pending && !confirm('保存済みの版「' + pending.revision + '」を上書きしますか？')) return
      next.set(pending.revision,pending)
    }
    if (!persist(next,pending)) return
    catalog = build(pending)
    changed()
    clear()
    failure = ''
    badge()
    const entry = catalog.entries.get(field('name').value.trim())
    populate(entry)
    current()
    status.textContent = '適用しました。原稿を再解析しています。'
  }
  el('lookup').onclick = () => {
    const entry = catalog.entries.get(field('name').value.trim())
    clear()
    readId++
    populate(entry)
    status.textContent = entry ? labels(entry).length + ' 個の引数を読み込みました。' : '新しい関数として追加できます。'
  }
  function populate(entry?:Entry) {
    field('args').value = entry ? JSON.stringify(entry.arguments) : '[]'
    field('description').value = entry?.description ?? ''
    field('returns').value = entry?.returns ?? ''
    field('example').value = entry?.example ?? ''
  }
  el('preview').onclick = () => {
    readId++
    clear()
    profiles.value = catalog.doc === standard ? '' : catalog.doc.revision
    remove.disabled = true
    try {
      const entry:Entry = {name:field('name').value.trim(),arguments:JSON.parse(field('args').value),
        description:field('description').value,returns:field('returns').value,example:field('example').value}
      const functions = catalog.doc.functions.filter(e => e.name !== entry.name)
      functions.push(entry)
      parse(JSON.stringify({...catalog.doc,revision:field('revision').value.trim(),functions}))
    } catch { status.textContent = '引数は JSON の配列で入力してください。' }
  }
  el('edit').oninput = () => {
    readId++
    clear()
    profiles.value = catalog.doc === standard ? '' : catalog.doc.revision
    remove.disabled = true
    status.textContent = '「変更を確認」で差分を表示します。'
  }
  document.getElementById('dictionary')!.onclick = () => {
    clear()
    current()
    status.textContent = failure || '変更は「適用」を押すまで反映されません。'
    dialog.showModal()
  }
  dialog.onclose = () => { readId++; clear() }
}
