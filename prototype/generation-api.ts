// Lossless #313 D-01 projection plus the verified additions from #324–#326 and #333–#335. No signature or
// alias is inferred from an editor dictionary or the spelling of a name.
import data from './generation-data.json' with {type:'json'}
import a01 from './generation-a01.json' with {type:'json'}
import a02 from './generation-a02.json' with {type:'json'}
import a03 from './generation-a03.json' with {type:'json'}
import b1 from './generation-b1.json' with {type:'json'}
import b2 from './generation-b2.json' with {type:'json'}
import b3 from './generation-b3.json' with {type:'json'}
import type { Generation } from './script-version.cjs'
import type { Entry } from './dictionary'
import { reference } from './reference.ts'

type Argument = [name:string,type:string|null,unit:string|null]
type Row = [table:string,name:string,internal:boolean,alias:string|null,args:Argument[]|null,returns:string|null]
const rows = data.rows as Row[]
// The parser reserves internal operations in its outer frame too. These
// names must never become visible API suggestions.
export const internalOperations = new Set(rows.filter(r=>r[0]==='operations' && r[2]).map(r=>r[1]))
// These extensions consist solely of qualified names with oldName=null.
// Use the same full name for references, lookup and diagnostics.
const extensions = [...a01.entries,...a02.entries,...a03.entries,...b1.entries,...b2.entries,...b3.entries]
const added:Row[] = extensions.map(item=>[
  item.table,item.qualifiedName,item.internal,null,
  item.parameters?.map(p=>[p.name,p.type,p.unit]) ?? null,item.returns
])
export const source = {commit:b3.commit, sha256:b3.sha256}
export const contexts = {
  common:'共通のみ',stage:'ステージ',player:'自機',package:'パッケージ',shot:'弾',item:'アイテム',event:'イベント'
}
export type Context = keyof typeof contexts

// ScriptClientBase → DxScript → DnhScript → StgControlScript.
// DxScriptForEvent and StgPackageScript branch before StgStageScript.
// #326 registers qualifiedDx alongside dxFunction in DxScript.
// #334 registers qualifiedTask in ScriptClientBase, including event and package scripts.
const common = ['operations','commonFunction','dxFunction','qualifiedCommon','qualifiedDx','qualifiedTask']
const control = [...common,'dnhFunction','stgControlFunction','qualifiedControl']
// StgStageSystemScript uses the stage table as well.
const stage = [...control,'stgFunction','qualifiedStage','qualifiedAttack','qualifiedAttackConstant']
const tables:Record<Context,string[]> = {
  common, stage, player:[...stage,'stgPlayerFunction'], item:[...stage,'stgItemFunction'],
  shot:[...stage,'stgShotFunction'],package:[...control,'stgPackageFunction'],event:[...common,'eventFunction']
}
export function headerContext(code:string):Context|undefined {
  const marker = /^#[ \t]*(?:東方弾幕風|TouhouDanmakufu)[ \t]*\[[ \t]*(Single|Plural|Stage|Player|Package)[ \t]*\][ \t]*$/.exec(code)
  if (marker) return marker[1]==='Player' ? 'player' : marker[1]==='Package' ? 'package' : 'stage'
}

export type Registration = {
  name:string, table:string, original:string, alias:string|null,
  kind:'builtin'|'constant', entry?:Entry
}
// These editor-written explanations were checked against #313's details.tsv
// and coverage.csv for both generations. Never inherit a v1 signature, line
// number, return value, or arbitrary note from the user's current dictionary.
const reviewed = new Map([
  ['CreateShotA1','x,y,speed,angle,graphic,delay'], ['CreateShotA2','x,y,speed,angle,accel,limit,graphic,delay'],
  ['WriteLog','message'], ['ToString','x'], ['GetCurrentScriptDirectory',''], ['rand','min,max'],
  ['sin','angle'], ['cos','angle'], ['tan','angle'], ['acos','x'], ['asin','x'], ['atan','x'], ['atan2','y,x'],
  ['log','x'], ['log10','x']
])
function explanation(table:string,original:string,args:Argument[]) {
  const stage = original==='CreateShotA1' || original==='CreateShotA2'
  if (table!==(stage?'stgFunction':'commonFunction') ||
      reviewed.get(original)!==args.map(a=>a[0]).join(',')) return
  const info = reference.get(original)
  if (!info || info.args.length!==args.length) return
  return {
    source:stage?'source/TouhouDanmakufu/Common/StgStageScript.cpp':'source/GcLib/gstd/ScriptClient.cpp',
    description:info.description+(info.args.length?'　'+info.args.join('、'):''),
    example:info.example
  }
}
function registration(row:Row,name:string):Registration {
  const [table,original,,alias,args,returns] = row
  const item:Registration = {name,table,original,alias,kind:args===null?'constant':'builtin'}
  if (args) item.entry = {
    name, table, arguments:args.map(([name,type,unit])=>({name,type:[type,unit].filter(Boolean).join('・')})),
    returns:returns ?? undefined,source:'本体辞書 v2',...explanation(table,original,args)
  }
  return item
}
const taskUsage:Record<string,string> = {
  'Task::SetSpawnGroup':'これから起動する子の所属を決めます。起動済みの task は移りません。閉鎖中のグループを指定しても子は起動しません。',
  'Task::StopGroup':'まず新規起動を止めます。他のグループや別の VM で動く同名グループには影響しません。',
  'Task::GetGroupCount':'停止を要求した直後は、まだ解放されていない task も数えます。',
  'Task::EnableGroup':'攻撃終了の通知中に閉じた場合は、件数が 0 でも攻撃の後始末が終わるまで再許可できません。停止した task は復活しません。'
}
export function relation(item:Registration) {
  if (item.table==='qualifiedTask')
    return '世代 4・B2　グループ名は同じ VM 内で完全一致します。'+taskUsage[item.name]+' 例　'+item.name+'("fire")'
  if (item.table==='qualifiedAttackConstant')
    return '世代 4・B1　攻撃終了の通知を受け取る定数です。括弧は付けません。'+
      '所有元で Attack::EnableEndEvent() を呼び、@Event で GetEventType() == Attack::End を判定します。'+
      'GetEventArgument(0) は所有スクリプト ID、(1) はシーン内の 0 から始まる攻撃通番です。'
  if (item.name==='Attack::WaitForEffect')
    return '世代 4・B3　撃破・時間切れで攻撃の所有元に届く Attack::End の中で 1 回だけ登録します。'+
      '停止する攻撃とは別の演出グループを指定します。例　Attack::WaitForEffect("fx", 30)。'+
      '通知を返すまでに起動した対象と所属を継ぐ子を待ち、対象が 0 ならすぐに解除します。'+
      '期限と同時なら完了を優先します。リトライ・中断・CloseScript は待機に優先します。'
  if (item.table==='qualifiedAttack')
    return item.name==='Attack::EnableEndEvent'
      ? '世代 4・B1　攻撃の所有元で終了前に登録します。@Event で Attack::End を同期で 1 回受け取ります。通知中は直接 yield できません。'
      : '世代 4・B1　ステージ系専用。攻撃の所有元では、終了通知を登録しなくても終了確定後に照会できます。'
  if (item.table==='qualifiedControl')
    return item.name==='System::SetPlayMode'
      ? '世代 4・B1　ステージまたはパッケージの制御元の @Initialize で、最初の攻撃の前に指定します。'+
        '例　System::SetPlayMode("practice-multi")。run、practice-single、practice-multi、other、unknown または custom/ に独自名を続けて指定します。'
      : '世代 4・B1　ステージ系とパッケージで現在のプレイモードを調べます。モードは実際の遷移先を変更しません。'
  if (item.name==='Render::SetTransform')
    return '世代 4・A-03　描画位置（2D は px、3D は空間座標）と倍率（1 が等倍）を設定します。'+
      '敵や弾などの移動座標 X/Y とルーズレーザーの終端 X/Y も変わります。回転角と描画優先度は変わりません。'+
      '7 引数を左から各 1 回評価後、位置、倍率の順に設定します。無効な ID や描画対象外には何もしません。'
  if (item.name==='Move::SetVelocity')
    return '世代 4・A-02　ステージ系専用。速度は px/論理フレーム、角度は右が 0 度、下が 90 度。'+
      '引数を左から各 1 回評価後、速度、角度の順に設定します。無効な ID や移動対象外には何もしません。'
  if (item.table==='qualifiedCommon')
    return '世代 4・A-01　min 以上 max 未満。旧 rand と範囲や乱数の消費が異なります。'
  return item.alias ? '旧名 '+item.original+'　世代 4 の修飾名 '+item.alias : ''
}

function create(generation:Generation,context:Context) {
  const available = new Map<string,Registration>()
  const arities = new Map<string,number>()
  const builtin:string[] = [], constant:string[] = []
  for (const row of generation===4 ? [...rows,...added] : rows) {
    const [table,original,internal,alias,args] = row
    if (internal || !tables[context].includes(table)) continue
    for (const name of generation===4 && alias ? [original,alias] : [original]) {
      // The three identically named constants reside in disjoint derived tables.
      if (available.has(name)) throw Error('登録表内に同名の項目があります　'+name)
      available.set(name,registration(row,name))
      if (args) {
        builtin.push(name)
        arities.set(name,args.length)
      } else constant.push(name)
    }
  }
  return {available,names:{builtin,constant,arities}}
}
export const aliases = new Set(rows.flatMap(row=>row[3] ? [row[3]] : []))
export const qualifiedOnly = new Set(added.map(row=>row[1]))
export const qualifiedNames = new Set([...aliases,...qualifiedOnly])
export const qualifiedScopes = new Set([...qualifiedOnly].map(name=>name.split('::')[0]))
const legacyMembers = new Set([...aliases].map(name=>name.split('::')[1]))
const addedMembers = new Set(extensions.filter(entry=>entry.kind==='function').map(entry=>entry.name))
export const qualifiedWords = [...qualifiedScopes,...extensions.map(entry=>entry.name)]
export function isMember(name:string,generation:Generation) {
  return legacyMembers.has(name) || generation===4 && addedMembers.has(name)
}
const cache = new Map<string,ReturnType<typeof create>>()
export function registry(generation:Generation,context:Context) {
  const key = generation+'/'+context
  if (!cache.has(key)) cache.set(key,create(generation,context))
  return cache.get(key)!
}
