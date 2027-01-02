import type { Source } from './document'
import { contexts, source as api } from './generation-api'
import type { Index } from './language'
import { inspectMigration, migrationPreview, checkMigration, ambiguousEncoding } from './migration'

type Session = {
  name:string, text:string, source:Source, index:Index
  analyze:(text:string,signal:AbortSignal)=>Promise<Index>
  verify:(generation:number)=>Promise<boolean>
  open:(copy:Source,initial:string)=>void
}

function diff(session:Session, plan:ReturnType<typeof migrationPreview>) {
  const {text,source} = session
  const {result,copy} = plan
  const lines = [source.format+' / '+source.newline+'  →  '+copy.format+' / '+copy.newline]
  const before=text.split('\n'), after=result.split('\n')
  const inserted=after.length===before.length+1 ? after.indexOf('#ScriptVersion[4]') : -1
  for (let i=0,j=0;j<after.length;j++) {
    if (j===inserted) lines.push('+ '+(j+1)+'　'+after[j])
    else {
      if (before[i]!==after[j]) lines.push('− '+(i+1)+'　'+before[i],'+ '+(j+1)+'　'+after[j])
      i++
    }
  }
  return lines.join('\n')
}

export function setupMigration(begin:()=>Session) {
  const el = (key:string)=>document.getElementById('migration-'+key)!
  const panel = document.querySelector<HTMLDialogElement>('#migration')!
  const version = el('version') as HTMLInputElement
  const utf8 = el('utf8') as HTMLInputElement
  const copy = el('copy') as HTMLButtonElement
  const names = el('names')
  const message = el('message')
  let review:AbortController|undefined

  function reset() {
    review?.abort()
    review=undefined
    el('diff').textContent=''
    copy.disabled=true
    copy.onclick=null
  }
  function status(text:string,error=false) {
    message.textContent=text
    message.toggleAttribute('data-error',error)
  }
  function failed(error:unknown) {
    status(error instanceof Error ? error.message : String(error),true)
  }
  function clear() {
    reset()
    el('options').onchange=null
    el('source').textContent=''
    names.replaceChildren()
    el('options').hidden=true
  }
  el('cancel').onclick = ()=>panel.close()
  panel.onclose = ()=>{ if (!panel.open) clear() }
  document.getElementById('migrate')!.onclick = ()=>{
    clear()
    panel.showModal()
    try {
      const session=begin()
      const {index,text,source}=session
      const {groups,skipped,conflicts}=inspectMigration(index)
      el('source').textContent=session.name+'　世代 '+index.generation+'・'+contexts[index.context!]+
        '　'+source.format+' / '+source.newline+'　辞書 v2・'+api.commit.slice(0,8)
      el('options').hidden=false
      version.checked=index.generation===4
      version.disabled=version.checked || !!conflicts.length
      utf8.checked=false
      utf8.disabled=source.format==='UTF-8 BOM'
      const controls:HTMLInputElement[]=[]
      for (const [name,{item,uses}] of groups) {
        const label=document.createElement('label')
        const box=document.createElement('input')
        box.type='checkbox'
        box.value=name
        const key=document.createElement('code')
        key.textContent=name+' → '+item.alias
        label.title='最初の使用箇所は '+uses[0].line+' 行目です。'+item.table+' の登録だけを変更します。'
        label.append(box,key,'　'+uses.length+' か所　'+(item.entry?'引数 '+item.entry.arguments.length+' 個':'定数'))
        controls.push(box)
        names.append(label)
      }
      if (!controls.length) names.textContent='変更できる旧名はありません。'
      el('skipped').textContent=[
        ...Array.from(skipped,([what,n])=>what+' '+n+' 件'),
        '文字列・コメント・動的参照は置き換えません。',
        ambiguousEncoding(source)?'複数の文字コードで読めます。表示が正しいか確認してください。':'',
        index.edges.length?'include 先は変更しません。コピーは同じフォルダーに別名で保存し、参照先を確認してください。':''
      ].filter(Boolean).join('　')
      el('conflicts').textContent=conflicts.slice(0,5).join('　')+
        (conflicts.length>5?'　ほか '+(conflicts.length-5)+' 件':'')
      async function update() {
        reset()
        for (const box of controls) {
          box.disabled=!version.checked
          if (box.disabled) box.checked=false
        }
        if ((!version.checked || version.disabled) && !utf8.checked && !controls.some(b=>b.checked)) {
          status(conflicts.length?'世代を変える前に衝突を解消してください。':'変更を選ぶと差分が表示されます。')
          return
        }
        review = new AbortController()
        const {signal} = review
        try {
          const plan=migrationPreview(index,text,source,{
            version:version.checked && !version.disabled, utf8:utf8.checked,
            names:new Set(controls.filter(b=>b.checked).map(b=>b.value))
          })
          el('diff').textContent=diff(session,plan)
          status('変更後の参照先を確認しています…')
          const result=await session.analyze(plan.result,signal)
          if (signal.aborted || !panel.open) return
          checkMigration(index,result,plan)
          status(result.generation===3 ? '世代 3 のままです。旧本体では UTF-8 を正しく読めない場合があります。' :
            '世代 4　差分を確認してからコピーを開いてください。')
          copy.disabled=false
          copy.onclick=async ()=>{
            copy.disabled=true
            try {
              const fresh=await session.verify(result.generation!)
              if (signal.aborted || !panel.open) return
              if (!fresh) throw Error('原稿や参照先を再確認できません。開き直してやり直してください。')
              session.open(plan.copy,plan.initial)
              panel.close()
            } catch (error) {
              if (!signal.aborted && panel.open) failed(error)
            }
          }
        } catch (error) {
          if (!signal.aborted) failed(error)
        }
      }
      el('options').onchange=update
      void update()
    } catch (error) { failed(error) }
  }
}
