const { app, BrowserWindow, dialog, ipcMain } = require('electron')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs/promises')
const { saveCopy, overwrite, verifyExportFile } = require('./save.cjs')

app.whenReady().then(async () => {
  const linked = process.platform === 'win32'
  const canRun = linked && require('node:fs').existsSync(path.join(__dirname,'stop-event.exe'))
  const win = new BrowserWindow({
    width: 1080, height: 750, minWidth: 660, minHeight: 440,
    useContentSize: true, backgroundColor: '#141923',
    webPreferences: {
      additionalArguments: linked ? [canRun ? '--ph3-linked-run' : '--ph3-linked-check'] : [],
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs')
    }
  })
  win.removeMenu()
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.on('will-prevent-unload', event => {
    if (dialog.showMessageBoxSync(win, {
      type: 'warning', message: '保存していない変更を破棄して終了しますか？',
      buttons: ['編集に戻る', '破棄して終了'], cancelId: 0, defaultId: 0
    }) === 1) event.preventDefault()
  })
  const destinations = new Map()
  const identities = new Map()
  function register(target) {
    let id = identities.get(target)
    if (!id) {
      id = randomUUID()
      identities.set(target, id)
      destinations.set(id, target)
    }
    return id
  }
  const history = path.join(app.getPath('userData'), 'backups')
  const allowed = event => event.senderFrame === win.webContents.mainFrame
  if (linked) require('./linked-run.cjs').installRuns({
    win,dialog,ipcMain,allowed,stamp,register,destinations,canRun,logDir:path.join(app.getPath('userData'),'runs')
  })
  ipcMain.handle('read-log-update', async (event,file,cursor) => {
    if (!allowed(event)) throw Error('操作できません。')
    try { return await require('./engine.cjs').readLogUpdate(file,cursor) }
    catch { throw Error('ログの読込を中止しました。') }
  })
  let checkingEngine = false
  ipcMain.handle('inspect-engine', async (event, query = false) => {
    if (!allowed(event) || typeof query !== 'boolean' || (query && process.platform !== 'win32'))
      return '操作できません。'
    if (checkingEngine) return '本体を確認中です。'
    checkingEngine = true
    try {
      const result = await dialog.showOpenDialog(win, {
        title:query ? '照会する本体を選択（起動前に確認します）' : '連携情報を確認する本体を選択（起動しません）',
        properties:['openFile'], filters:[{name:'th_dnh.exe',extensions:['exe']}]
      })
      if (result.canceled || result.filePaths.length !== 1) return '選択を取り消しました。'
      const exe = result.filePaths[0]
      const engine = require('./engine.cjs')
      if (!query) return engine.inspectEngine(exe)
      if (!/^[a-z]:\\/i.test(exe)) return 'ローカルの本体を選択してください。'
      return await engine.queryEngine(exe, async hash => {
        const answer = await dialog.showMessageBox(win, {
          type:'warning', buttons:['キャンセル','起動して照会'], defaultId:0, cancelId:0,
          message:'信頼できる本体を起動して連携機能を照会しますか？',
          detail:'対応情報と一致しましたが、配布元の保証はありません。\n引数は --editor-capabilities のみです。\n\n' +
            exe + '\nSHA-256 ' + hash
        })
        return answer.response === 1 && !win.isDestroyed() && allowed(event)
      })
    } finally { checkingEngine = false }
  })
  ipcMain.handle('verify-export-file', async (event, file, id) => {
    if (!allowed(event) || !destinations.has(id)) return false
    return verifyExportFile(file,destinations.get(id))
  })
  ipcMain.handle('export-analysis', async (event, bytes, openIds, versions) => {
    if (!allowed(event) || !(bytes instanceof Uint8Array) || bytes.length > 16 * 1024 * 1024 ||
        !Array.isArray(openIds) || !Array.isArray(versions) || versions.length > 256)
      return '出力できません。'
    const result = await dialog.showSaveDialog(win, {
      title:'解析用テキストを新規保存（上書き不可）',defaultPath:'ph3-analysis.txt',
      filters:[{name:'解析用テキスト',extensions:['txt']}]
    })
    if (result.canceled) return '保存をキャンセルしました'
    if (path.basename(result.filePath).includes(':')) return '通常のファイル名を指定してください。'
    const parent = await fs.realpath(path.dirname(result.filePath))
    const target = path.join(parent,path.basename(result.filePath))
    if (openIds.some(id => destinations.get(id)?.toLowerCase() === target.toLowerCase()))
      return '開いている原稿と異なる名前を選んでください。'
    for (const {id,version} of versions) {
      if (!destinations.has(id) || await stamp(destinations.get(id)) !== version)
        return '外部変更があります。再生成してください。'
    }
    return saveCopy(target,bytes)
  })
  const valid = bytes => bytes instanceof Uint8Array && bytes.length <= 4 * 1024 * 1024
  // Only picker paths supplied by the isolated preload can be registered.
  ipcMain.handle('identify', async (event, file) => {
    if (!allowed(event) || typeof file !== 'string' || !path.isAbsolute(file) ||
        !/\.(txt|dnh|dat)$/i.test(file)) return
    try {
      if (!(await fs.lstat(file)).isFile()) return
      const target = await fs.realpath(file)
      return { id: register(target), stamp: await stamp(target) }
    } catch { return }
  })
  ipcMain.handle('stamp', async (event, id) => {
    if (allowed(event) && destinations.has(id)) return stamp(destinations.get(id))
  })
  async function stamp(target) {
    try {
      const info = await fs.lstat(target, { bigint: true })
      if (!info.isFile() || await fs.realpath(target) !== target) return 'error'
      return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('/')
    } catch (error) { return error.code === 'ENOENT' ? 'missing' : 'error' }
  }
  ipcMain.handle('save-copy', async (event, bytes, openIds) => {
    if (!allowed(event) || !valid(bytes)) return { message: '保存上限は 4 MiB です。' }
    const result = await dialog.showSaveDialog(win, {
      title: '新しい名前で保存（上書き不可）', defaultPath: 'script-copy.txt',
      filters: [{ name: 'スクリプト', extensions: ['txt'] }]
    })
    if (result.canceled) return { message: '保存をキャンセルしました' }
    const parent = await fs.realpath(path.dirname(result.filePath))
    const targetName = path.join(parent, path.basename(result.filePath)).toLowerCase()
    if (!Array.isArray(openIds) || openIds.some(id => destinations.get(id)?.toLowerCase() === targetName)) {
      return { message: '開いている原稿と異なる名前を選んでください。' }
    }
    const message = await saveCopy(result.filePath, bytes)
    if (message !== '保存しました') return { message }
    const target = await fs.realpath(result.filePath)
    const id = register(target)
    return { message, id, stamp: await savedStamp(target, bytes), name: path.basename(result.filePath) }
  })
  async function savedStamp(target, bytes) {
    const version = await stamp(target)
    try {
      if ((await fs.lstat(target)).size === bytes.length &&
          (await fs.readFile(target)).equals(bytes)) return version
    } catch { /* a concurrent writer may have removed the file */ }
    return 'changed'
  }
  ipcMain.handle('overwrite', async (event, id, original, bytes, keep) => {
    const target = destinations.get(id)
    if (!allowed(event) || !valid(original) || !valid(bytes) || !target ||
        !path.isAbsolute(target) || ![3, 5, 10, 20].includes(keep)) {
      return { message: '上書きできません。別名保存してください。' }
    }
    const result = await dialog.showMessageBox(win, {
      type: 'question', message: '変更前のバックアップを作成して上書きしますか？',
      detail: target, buttons: ['キャンセル', '上書き保存'], defaultId: 0, cancelId: 0
    })
    if (result.response !== 1) return { message: '保存をキャンセルしました' }
    const message = await overwrite(target, original, bytes, history, keep)
    return { message, stamp: message.startsWith('保存しました') ? await savedStamp(target, bytes) : undefined }
  })
  ipcMain.handle('backup', async event => {
    if (!allowed(event)) return
    await fs.mkdir(history, { recursive: true })
    const result = await dialog.showOpenDialog(win, {
      title: 'バックアップを別タブで開く', defaultPath: history,
      filters: [{ name: 'バックアップ', extensions: ['bak'] }], properties: ['openFile']
    })
    if (result.canceled) return
    const target = result.filePaths[0]
    const info = await fs.lstat(target)
    if (!info.isFile() || info.size > 4 * 1024 * 1024 || path.dirname(target) !== history) {
      throw Error('履歴フォルダ内のバックアップを指定してください。')
    }
    return { name: path.basename(target), bytes: new Uint8Array(await fs.readFile(target)) }
  })
  await win.loadFile(path.join(__dirname, 'dist/index.html'))
}).catch(error => {
  console.error(error)
  app.exit(1)
})
app.on('window-all-closed', () => app.quit())
