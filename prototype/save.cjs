const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID, createHash } = require('node:crypto')

const conflict = '外部で変更または削除されました。別名保存してください。'

async function writeNew(file, bytes) {
  const handle = await fs.open(file, 'wx', 0o600)
  try {
    await handle.writeFile(bytes)
    await handle.sync()
  } catch (error) {
    await handle.close()
    await fs.unlink(file).catch(() => {})
    throw error
  }
  await handle.close()
}

async function saveCopy(file, bytes) {
  if (!/\.txt$/i.test(file)) return '拡張子は .txt を指定してください。'
  try {
    await writeNew(file, bytes)
    return '保存しました'
  } catch (error) {
    return error.code === 'EEXIST' ? '同名ファイルがあります。別の名前を指定してください。' :
      '保存できませんでした。書き込み先と空き容量を確認してください。'
  }
}

async function checkOriginal(file, original) {
  const info = await fs.lstat(file)
  if (!info.isFile() || info.nlink !== 1 || !(info.mode & 0o222)) {
    throw Error('読み取り専用、リンク、または通常ファイル以外は上書きできません。')
  }
  if (info.size !== original.length || !(await fs.readFile(file)).equals(original)) {
    throw Error(conflict)
  }
  return info
}

async function overwrite(file, original, bytes, history, keep = 5) {
  if (!/\.(txt|dnh|dat)$/i.test(file)) return 'この拡張子には上書きできません。'
  const temp = path.join(path.dirname(file), '.ph3-' + randomUUID() + '.tmp')
  let staged = false
  try {
    const before = await checkOriginal(file, original)
    if (Buffer.from(bytes).equals(original)) return '保存しました'
    await writeNew(temp, bytes)
    staged = true
    await fs.chmod(temp, before.mode & 0o777)
    await fs.mkdir(history, { recursive: true, mode: 0o700 })
    const id = createHash('sha256').update(file).digest('hex').slice(0, 24)
    const stamp = new Date().toISOString().replace(/:/g, '-')
    const backup = path.basename(file).slice(0, 60) + '_' + stamp + '_' + randomUUID() + '_' + id + '.bak'
    await writeNew(path.join(history, backup), original)
    const after = await checkOriginal(file, original)
    if (before.ino !== after.ino || before.mtimeMs !== after.mtimeMs) return conflict
    await fs.rename(temp, file)
    staged = false
    // Prune only our own snapshots after replacement has succeeded.
    try {
      if (![3, 5, 10, 20].includes(keep)) return '保存しました'
      const names = (await fs.readdir(history)).filter(name =>
        /_\d{4}-\d\d-\d\dT[\d.-]+Z_[a-f0-9-]{36}_[a-f0-9]{24}\.bak$/.test(name)
        && name.endsWith('_' + id + '.bak') && name !== backup)
      for (const name of names.sort().reverse().slice(keep - 1)) {
        await fs.unlink(path.join(history, name))
      }
    } catch { return '保存しました（古い履歴の整理に失敗）' }
    return '保存しました'
  } catch (error) {
    if (error.code === 'ENOENT') return conflict
    if (!error.code) return error.message
    return '保存できませんでした。アクセス権と空き容量を確認してください。'
  } finally {
    if (staged) await fs.unlink(temp).catch(() => {})
  }
}

module.exports = { saveCopy, overwrite, verifyExportFile }

// A picker entry may have traversed a directory link or Windows junction.
// Reject redirected paths, including links to another file inside the project.
async function verifyExportFile(file, expected) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return false
  try {
    if (!(await fs.lstat(file)).isFile() || await fs.realpath(file) !== expected) return false
    for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) {
      const info = await fs.lstat(dir)
      if (!info.isDirectory() || info.isSymbolicLink()) return false
    }
    return path.resolve(file).toLowerCase() === expected.toLowerCase()
  } catch { return false }
}
