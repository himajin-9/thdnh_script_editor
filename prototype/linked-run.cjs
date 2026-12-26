// Electron main process only. Launch inputs come from native pickers and the destination registry.
const fs = require('node:fs/promises')
const { spawn } = require('node:child_process')
const { probeEngine, matchEngine, readLogUpdate } = require('./engine.cjs')
const { planRun, planCheck, openStopEvent, trackRun, trackChild } = require('./run-session.cjs')

async function verifyDrafts(drafts, destinations, stamp) {
  if (!Array.isArray(drafts) || !drafts.length || drafts.length > 256) throw Error('原稿を確認してください。')
  for (const {id,version} of drafts) {
    const target = destinations.get(id)
    if (!target || !version || ['error','missing'].includes(version) || await stamp(target) !== version)
      throw Error('外部変更があります。原稿を確認してください。')
  }
  return destinations.get(drafts[0].id)
}

async function startLinked({exe,plan,confirm,verify}, {execute,open=openStopEvent,launch=spawn}={}) {
  await verify()
  let approved
  const caps = await probeEngine(exe,hash=>{
    approved = hash
    return confirm(hash)
  },execute)
  if (typeof caps === 'string') throw Error(caps)
  if (plan.check && !caps.supportsCheck) throw Error('この本体は静的検査 v1 に対応していません。')
  if (!plan.check && !caps.supportsRun) throw Error('この本体はエディタからの実行に対応していません。')
  const channel = plan.check ? undefined : await open(plan)
  try {
    const match = await matchEngine(exe)
    if (match.sha256 !== approved || match.buildId !== caps.buildId)
      throw Error('照会後に本体または対応情報が変わりました。')
    await verify()
  } catch (error) {
    await channel?.release()
    throw error
  }
  const start = ()=>launch(exe,plan.args,{cwd:plan.cwd,shell:false,stdio:'ignore'})
  return plan.check ? trackChild(start()) : trackRun(channel,start)
}

function monitor(plan, child, read=readLogUpdate) {
  let exit, cursor, failed = false, reading = false
  child.done.then(result=>{ exit = result })
  return {
    id:plan.id, stop:child.stop,
    get running() { return !exit },
    async poll() {
      if (reading) throw Error('読込中です。')
      reading = true
      // Only a read begun after close can be the last one.
      const final = exit
      let bytes
      try {
        if (!failed) {
          const update = await read(plan.log,cursor)
          if (update) ({cursor,bytes} = update)
        }
      } catch (error) {
        if (error.code !== 'ENOENT' || cursor) failed = true
      } finally { reading = false }
      return {bytes,failed,hasLog:!!cursor,finished:!!final,code:final?.code,
        launchError:!!final?.launchError,helperError:!!final?.helperError}
    }
  }
}

async function selectInputs(folder,check,choose) {
  const exe = folder?.exe ?? await choose('信頼できる th_dnh.exe を選択')
  if (!/^[a-z]:\\/i.test(exe)) throw Error('ローカルの本体を選択してください。')
  const player = check ? undefined : folder?.player ?? await choose('自機スクリプトを選択')
  const config = check ? undefined : folder?.config ?? await choose('設定ファイルを選択')
  const workdir = folder?.workdir ?? await choose('作業フォルダを選択',true)
  return {exe,player,config,workdir}
}

function installRuns({win,dialog,ipcMain,allowed,stamp,register,destinations,canRun,logDir}) {
  let active, sources, pending = false
  ipcMain.handle('diagnostic-source',async(event,id,name)=>{
    if (!allowed(event) || pending || active || !sources) return
    pending = true
    try { return await sources.read(id,name) }
    catch { return undefined }
    finally { pending = false }
  })
  win.on('close',event=>{
    if (pending || active?.running) {
      event.preventDefault()
      dialog.showMessageBox(win,{message:'本体連携で実行を終了してから閉じてください。'})
    }
  })
  async function choose(title, directory=false) {
    const result = await dialog.showOpenDialog(win,{title,properties:[directory?'openDirectory':'openFile']})
    if (result.canceled || result.filePaths.length !== 1) throw Error('選択を取り消しました。')
    return result.filePaths[0]
  }
  const {runFolders} = require('./run-folders.cjs')
  const folders = runFolders(require('node:path').join(logDir ?? '.', '..','run-folders.json'))
  ipcMain.handle('run-folders',async(event,action,id)=>{
    if (!allowed(event) || pending || active) throw Error('処理の終了を待ってください。')
    pending = true
    try { return await folders.update(action,id,choose) }
    finally { pending = false }
  })
  ipcMain.handle('start-run',async(event,drafts,check,folderId)=>{
    if (typeof check!=='boolean' || (!check && !canRun) || !allowed(event) || pending || active) return '実行できません。'
    pending = true
    try {
      const script = await verifyDrafts(drafts,destinations,stamp)
      const folder = folders.resolve(folderId)
      const {exe,player,config,workdir} = await selectInputs(folder,check,choose)
      const plan = check ? planCheck({script,workdir,logDir}) : planRun({script,player,config,workdir,logDir})
      await fs.mkdir(logDir,{recursive:true})
      const files = check ? [] : [player,config]
      const inputs = await Promise.all(files.map(stamp))
      async function verify() {
        if (!allowed(event)) throw Error('操作できません。')
        await verifyDrafts(drafts,destinations,stamp)
        for (const [i,file] of files.entries()) {
          if (['error','missing'].includes(inputs[i]) || await stamp(file)!==inputs[i])
            throw Error('自機・設定を確認してください。')
        }
        if (!(await fs.lstat(workdir)).isDirectory()) throw Error('作業フォルダを確認してください。')
        try { await fs.lstat(plan.log); throw Error('ログが既に存在します。') }
        catch (error) { if (error.code !== 'ENOENT') throw error }
      }
      const roots = [...new Set([workdir,require('node:path').dirname(exe),require('node:path').dirname(script)])]
      async function confirm(hash) {
        const result = await dialog.showMessageBox(win,{
          type:'warning',message:check ? '本体に照会し、保存済みの原稿を静的検査しますか？' : '本体に照会し、対応していれば保存済みの原稿を実行しますか？',
          detail:['配布元は保証されません。信頼できる本体と原稿だけを選択してください。',
            exe,'SHA-256 '+hash,'原稿　'+script,...(check ? ['ユーザー処理は実行しません。'] : ['自機　'+player,'設定　'+config]),
            '作業フォルダ　'+workdir,'ログ　'+plan.log,
            '「元の行へ」で開ける原稿の範囲',...roots].join('\n'),
          buttons:['キャンセル',check ? '照会して静的検査' : '照会して実行'],defaultId:0,cancelId:0
        })
        return result.response === 1 && allowed(event)
      }
      active = monitor(plan,await startLinked({exe,plan,confirm,verify}))
      sources = require('./diagnostic-source.cjs').diagnostics({id:plan.id,roots,script,register,stamp})
      return {id:plan.id,log:plan.log}
    } catch (error) { return '実行中止　'+error.message }
    finally { pending = false }
  })
  ipcMain.handle('poll-run',async(event,id)=>{
    if (!allowed(event) || !active || active.id!==id) throw Error('実行がありません。')
    const update = await active.poll()
    sources.record(update)
    if (update.finished) active = undefined
    return update
  })
  ipcMain.handle('stop-run',async(event,id)=>{
    if (!allowed(event) || !active?.running || !active.stop || active.id!==id) return false
    try { await active.stop(); return true } catch { return false }
  })
}
module.exports = {selectInputs,installRuns,verifyDrafts,startLinked,monitor}
