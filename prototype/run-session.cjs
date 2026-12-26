// Windows main process. The helper is resolved only from the application directory.
const { randomUUID } = require('node:crypto')
const path = require('node:path').win32
const { spawn } = require('node:child_process')

function absolute(value) {
  if (typeof value !== 'string' || !/^[a-z]:[\\/]/i.test(value) ||
      /[\x00-\x1f"<>|?*:]/.test(value.slice(2))) throw Error('ドライブ付き絶対パスを選択してください。')
  const result = path.normalize(value)
  if (result.length >= 260) throw Error('パスが長すぎます。')
  return result
}

function planRun({script,player,workdir,config,logDir}) {
  const id = randomUUID()
  const name = 'Local\\dnh-run-' + id
  const log = absolute(path.join(absolute(logDir),id+'.jsonl'))
  const cwd = absolute(workdir)
  const args = Object.freeze(['--script',absolute(script),'--player',absolute(player),
    '--workdir',cwd,'--config',absolute(config),'--log',log,'--stop-event',name])
  return Object.freeze({id,name,log,cwd,args})
}

function planCheck({script,workdir,logDir}) {
  const id = randomUUID()
  const cwd = absolute(workdir)
  const log = absolute(path.join(absolute(logDir),id+'.jsonl'))
  const args = Object.freeze(['--check','--script',absolute(script),'--workdir',cwd,'--log',log])
  return Object.freeze({id,log,cwd,args,check:true})
}

// Wait for a single byte per operation. No stop request can target a process ID.
function stopChannel(child) {
  let pending, failure, closing = false, stopped = false
  let resolveExit
  const exited = new Promise(resolve => { resolveExit = resolve })
  function fail(error) {
    failure ??= error
    if (pending) {
      clearTimeout(pending.timer)
      pending.reject(failure)
      pending = undefined
    }
  }
  function expect(byte) {
    return new Promise((resolve,reject)=>{
      const timer = setTimeout(()=>fail(Error('停止ヘルパーが応答しません。')),5000)
      pending = {byte,resolve,reject,timer}
    })
  }
  child.on('error',fail)
  child.stdin.on('error',fail)
  child.stdout.on('error',fail)
  child.stdout.on('data',chunk=>{
    if (!pending || chunk.length !== 1 || chunk[0] !== pending.byte)
      return fail(Error('停止ヘルパーの応答が不正です。'))
    clearTimeout(pending.timer)
    pending.resolve()
    pending = undefined
  })
  child.once('close',code=>{
    if (!closing || code !== 0 || pending) fail(Error('停止ヘルパー終了 '+code))
    resolveExit(code)
  })
  const ready = expect(82) // R: event exists, initially unsignalled
  function check() {
    if (failure) throw failure
    if (closing || pending || child.exitCode !== null) throw Error('停止イベントは使用できません。')
  }
  let request
  return {
    ready, check,
    stop() {
      if (!request) request = ready.then(async()=>{
        check()
        const ack = expect(65) // A: SetEvent succeeded
        child.stdin.write('S')
        await ack
        stopped = true
      })
      return request
    },
    get stopped() { return stopped },
    get failure() { return failure },
    async release() {
      if (!closing) {
        closing = true
        child.stdin.end()
      }
      let timer
      try {
        return await Promise.race([exited,new Promise(resolve=>{
          timer = setTimeout(()=>{
            fail(Error('停止ヘルパーの終了を確認できません。'))
            resolve(null)
          },5000)
        })])
      } finally { clearTimeout(timer) }
    }
  }
}

async function verifyHelper(helper,expected) {
  const fs = require('node:fs/promises')
  const stat = await fs.lstat(helper)
  if (!stat.isFile() || stat.size > 1024*1024 || !expected ||
      require('node:crypto').createHash('sha256').update(await fs.readFile(helper)).digest('hex') !== expected)
    throw Error('停止ヘルパーが一致しません。ZIP を新しいフォルダに展開し直してください。')
}

async function openStopEvent(plan) {
  if (process.platform !== 'win32') throw Error('Windows 専用です。')
  const helper = path.join(__dirname,'stop-event.exe')
  if (!process.defaultApp) await verifyHelper(helper,require('./package.json').stopEventSha256)
  const channel = stopChannel(spawn(helper,[plan.name],{
    cwd:__dirname, shell:false, windowsHide:true, stdio:['pipe','pipe','ignore']
  }))
  try {
    await channel.ready
    channel.check()
    return channel
  } catch (error) {
    void channel.release()
    throw error
  }
}

// Keep the handle until this specific child closes, including when a stop
// request races a compile error. The child's exit status is authoritative.
const assigned = new WeakSet()
async function trackRun(channel, start) {
  if (assigned.has(channel)) throw Error('停止イベントは実行ごとに作成してください。')
  assigned.add(channel)
  try {
    await channel.ready
    channel.check()
    return trackChild(start(),channel)
  } catch (error) {
    void channel.release()
    throw error
  }
}

function trackChild(child,channel) {
  let launchError
  const done = new Promise(resolve => {
    child.on('error',error=>{ launchError = error })
    child.once('close',async (code,signal)=>{
      const helperCode = await channel?.release()
      resolve({code,signal,launchError,helperCode,helperError:channel?.failure})
    })
  })
  return {stop:channel?.stop, done}
}

module.exports = { verifyHelper, planRun, planCheck, stopChannel, openStopEvent, trackRun, trackChild }
