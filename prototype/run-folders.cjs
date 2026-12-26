// Only the main process receives native folder paths. Renderer selections are
// opaque IDs; saved player names are compared with fresh discovery results.
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { verifyExportFile } = require('./save.cjs')

async function regular(file) {
  try { return await verifyExportFile(file,await fs.realpath(file)) }
  catch { return false }
}

async function playerHeader(file) {
  if (!await regular(file)) return false
  const handle = await fs.open(file,'r')
  try {
    const buffer = Buffer.alloc(4096)
    const {bytesRead} = await handle.read(buffer)
    const bytes = buffer.subarray(0,bytesRead)
    const encodings = bytes[0]===255 && bytes[1]===254 ? ['utf-16le'] : ['utf-8','shift_jis']
    return encodings.some(encoding=>{
      const text = new TextDecoder(encoding).decode(bytes)
      return /^\s*#(?:東方弾幕風|TouhouDanmakufu)[ \t]*\[[ \t]*Player[ \t]*\]/im.test(text)
    })
  } finally { await handle.close() }
}

async function discover(root) {
  if (!path.isAbsolute(root) || (process.platform==='win32' && !/^[a-z]:\\/i.test(root)))
    throw Error('ローカルの本体フォルダを選んでください。')
  const exe = path.join(root,'th_dnh.exe')
  if (!await regular(exe)) throw Error('th_dnh.exe が直下にあるフォルダを選んでください。')
  const config = path.join(root,'config.dat')
  const base = path.join(root,'script','player')
  const players = []
  let remaining = 1024, partial = false
  async function scan(dir,depth) {
    if (depth>8) { partial = true; return }
    try {
      if (!(await fs.lstat(dir)).isDirectory()) return
      const entries = await fs.opendir(dir)
      for await (const entry of entries) {
        if (--remaining<0 || players.length>=256) { partial = true; break }
        const file = path.join(dir,entry.name)
        if (entry.isDirectory()) await scan(file,depth+1)
        else if (entry.isFile() && /\.(txt|dnh|dat)$/i.test(entry.name)) {
          try {
            if (await playerHeader(file)) players.push({id:randomUUID(),name:path.relative(base,file),file})
          } catch { partial = true }
        }
      }
    } catch (error) { if (error.code!=='ENOENT') partial = true }
  }
  try {
    if ((await fs.lstat(path.join(root,'script'))).isDirectory()) await scan(base,0)
  } catch (error) { if (error.code!=='ENOENT') partial = true }
  players.sort((a,b)=>a.name.localeCompare(b.name,'ja',{numeric:true}))
  return {root,exe,config:await regular(config) ? config : undefined,
    manifest:await regular(exe+'.editor.json'),players,partial}
}

function runFolders(storage) {
  let recent = [], loaded = false, current, unavailable, message = ''
  const selected = ()=>recent.find(item=>item.root===current?.root)
  function state() {
    return {
      folders:recent.map(({id,root})=>({id,root})), selected:unavailable?.id ?? selected()?.id ?? '', unavailable:!!unavailable,
      players:current?.players.map(({id,name})=>({id,name})) ?? [],
      player:current?.player?.id ?? '', config:!!current?.config, manifest:!!current?.manifest,
      partial:!!current?.partial, message
    }
  }
  async function save() {
    const temp = storage+'.'+randomUUID()
    try {
      await fs.writeFile(temp,JSON.stringify({active:!!current,folders:recent.map(({root,player})=>({root,player}))}),{flag:'wx'})
      await fs.rename(temp,storage)
    } catch {
      await fs.unlink(temp).catch(()=>{})
      message = '選択履歴を保存できませんでした。この画面では利用できます。'
    }
  }
  async function select(root) {
    const found = await discover(root)
    unavailable = undefined
    const previous = recent.find(item=>item.root.toLowerCase()===root.toLowerCase())
    const player = previous && previous.player!==null ? found.players.find(p=>p.name===previous.player) :
      found.players.find(p=>/Default_Player_Rumia\.txt$/i.test(p.name)) ?? found.players[0]
    const item = {id:randomUUID(),root,player:player?.name ?? previous?.player ?? null}
    recent = [item,...recent.filter(row=>row!==previous)].slice(0,8)
    current = {...found,player}
  }
  async function update(action,id,choose) {
    message = ''
    try {
      if (!loaded) {
        loaded = true
        try {
          const stat = await fs.lstat(storage)
          if (!stat.isFile() || stat.size>65536) throw Error()
          const {folders:rows,active} = JSON.parse(await fs.readFile(storage,'utf8'))
          if (!Array.isArray(rows)) throw Error()
          recent = rows.slice(0,8).filter(row=>typeof row?.root==='string' && (row.player===null || typeof row.player==='string'))
            .map(({root,player})=>({id:randomUUID(),root,player}))
          if (active && recent.length) {
            unavailable = recent[0]
            await select(recent[0].root)
          }
        } catch (error) {
          if (error.code!=='ENOENT') message = '前回の本体設定を復元できません。フォルダを選び直してください。'
        }
      }
      if (action==='list') return state()
      if (action==='add') await select(await choose('th_dnh.exe のあるフォルダを選択',true))
      else if (action==='use' && id==='') { current = unavailable = undefined }
      else if (action==='use' || action==='remove') {
        const target = recent.find(item=>item.id===id)
        if (!target) throw Error('本体フォルダを選び直してください。')
        if (action==='remove') {
          recent = recent.filter(item=>item!==target)
          if (current?.root===target.root) current = undefined
          if (unavailable===target) unavailable = undefined
        } else {
          current = undefined
          unavailable = target
          await select(target.root)
        }
      } else if (action==='player' && current) {
        const player = current.players.find(row=>row.id===id)
        if (!player && id!=='') throw Error('自機を選び直してください。')
        current.player = player
        selected().player = player?.name ?? ''
      } else throw Error('本体フォルダを選び直してください。')
      await save()
    } catch (error) { message = error.message }
    return state()
  }
  function resolve(id) {
    if (id===undefined || id==='') return
    if (!current || unavailable || selected()?.id!==id) throw Error('本体フォルダを選び直してください。')
    return {exe:current.exe,workdir:current.root,config:current.config,player:current.player?.file}
  }
  return {update,resolve}
}
module.exports = {discover,runFolders}
