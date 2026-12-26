const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { verifyExportFile } = require('./save.cjs')

// Only called with the native chooser result. Never use the manifest as a path.
async function matchEngine(exe) {
  if (path.basename(exe).toLowerCase() !== 'th_dnh.exe') return 'th_dnh.exe を選択してください。'
  const sidecar = exe + '.editor.json'
  try {
    for (const file of [exe,sidecar]) {
      if (!await verifyExportFile(file,await fs.realpath(file))) return 'リンクや通常ファイル以外は確認できません。'
    }
    if ((await fs.stat(sidecar)).size > 65536) return '対応情報は 64 KiB までです。'
    const data = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await fs.readFile(sidecar)))
    if (data?.manifestVersion !== 1 || data.protocol !== 1 || data.exe !== 'th_dnh.exe' ||
        typeof data.buildId !== 'string' || !data.buildId.trim() || /[\x00-\x1f\x7f]/.test(data.buildId) ||
        typeof data.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(data.sha256))
      return '対応情報の形式・対象名・プロトコルを確認してください。'
    const hash = createHash('sha256')
    const handle = await fs.open(exe,'r')
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || !stat.size) return '本体ファイルを確認してください。'
      for await (const chunk of handle.createReadStream({autoClose:false})) hash.update(chunk)
      const after = await handle.stat()
      if (stat.size !== after.size || stat.mtimeMs !== after.mtimeMs) return '確認中に本体が変更されました。'
    } finally { await handle.close() }
    if (hash.digest('hex') !== data.sha256.toLowerCase()) return 'SHA-256 不一致。本体と対応情報の組み合わせを確認してください。'
    return {buildId:data.buildId, sha256:data.sha256.toLowerCase()}
  } catch (error) {
    return error.code === 'ENOENT' ? '本体または隣の th_dnh.exe.editor.json がありません。旧版は手動起動してください。'
      : '本体または対応情報を読み取れません。'
  }
}

async function inspectEngine(exe) {
  const match = await matchEngine(exe)
  if (typeof match === 'string') return match
  return 'SHA-256 一致　protocol 1　ビルド ' + match.buildId + '（配布元・実行可否は未確認）'
}

const run = require('node:util').promisify(require('node:child_process').execFile)
const required = ['--script','--player','--workdir','--config','--log','--stop-event']

/**
 * @typedef {Readonly<{protocol:1, product:'th_dnh', buildId:string, version:string|null,
 *   commit:string|null, dictionaryVersion:1|null, options:readonly string[],
 *   logVersion:1|null, supportsRun:boolean, supportsCheck:boolean}>} Capabilities
 */

/** @param {Uint8Array} stdout @param {string} buildId @returns {Capabilities} */
function parseCapabilities(stdout, buildId) {
  if (typeof buildId !== 'string' || !buildId.trim() || stdout.length > 65536) throw Error('identity')
  // Keep BOM visible so it cannot be silently stripped by TextDecoder.
  const line = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(stdout)
  if (!/^[^\r\n]+\n$/.test(line)) throw Error('framing')
  const data = JSON.parse(line)
  const label = v => v === null || (typeof v === 'string' && v.trim() && !/[\x00-\x1f\x7f]/.test(v))
  if (data?.product !== 'th_dnh' || data.protocol !== 1 || data.buildId !== buildId ||
      !label(data.version) || !label(data.commit) || !Array.isArray(data.options) ||
      !(data.dictionaryVersion === null || data.dictionaryVersion === 1))
    throw Error('identity')
  const only = data.options.length === 0 && data.logVersion === null
  const full = data.logVersion === 1 && data.options.length === required.length &&
    required.every(flag => data.options.includes(flag))
  if (!only && !full) throw Error('options')
  return Object.freeze({
    protocol:1, product:'th_dnh', buildId, version:data.version, commit:data.commit,
    dictionaryVersion:data.dictionaryVersion, options:Object.freeze(data.options),
    logVersion:data.logVersion, supportsRun:full, supportsCheck:data.checkVersion === 1
  })
}

/** @param {Capabilities} data */
function describeResponse(data) {
  return '照会成功　' + (data.supportsRun ? '本体は実行6引数・ログ v1 対応' : data.supportsCheck ? '原稿実行は非対応' : '照会専用（原稿実行は非対応）') +
    (data.supportsCheck ? '　静的検査 v1 対応' : '') + '　ビルド ' + data.buildId + '　製品版 ' + (data.version ?? '不明') + '　コミット ' + (data.commit ?? '不明') +
    '　辞書 ' + (data.dictionaryVersion === null ? '未提供' : 'v1')
}

/** @returns {Promise<Capabilities|string>} Validated capabilities or a failure message. */
async function probeEngine(exe, confirm, execute = run) {
  const first = await matchEngine(exe)
  if (typeof first === 'string') return first
  if (!await confirm(first.sha256)) return '照会を取り消しました。本体は起動していません。'
  const last = await matchEngine(exe)
  if (typeof last === 'string' || first.sha256 !== last.sha256 || first.buildId !== last.buildId)
    return '確認後に本体または対応情報が変わりました。再選択してください。'
  try {
    const {stdout,stderr} = await execute(exe,['--editor-capabilities'],{
      cwd:path.dirname(exe), shell:false, windowsHide:true, encoding:'buffer', timeout:5000, maxBuffer:65536
    })
    if (stderr.length) throw Error('unexpected stderr')
    return parseCapabilities(stdout,first.buildId)
  } catch (error) {
    if (error.killed && error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return '本体の照会が時間切れまたは中断になりました。'
    if (typeof error.code === 'number') return '照会に失敗しました。終了コード ' + error.code
    return '照会に失敗しました。本体の起動、応答形式、対応版を確認してください。'
  }
}

async function queryEngine(exe, confirm, execute = run) {
  const result = await probeEngine(exe,confirm,execute)
  return typeof result === 'string' ? result : describeResponse(result)
}

// A picker grants one path. Verify the prefix on changes so rewrites never
// silently combine two runs. No file descriptor is retained between polls.
async function readLogUpdate(file, cursor) {
  if (typeof file !== 'string' || !/\.jsonl$/i.test(file) || !path.isAbsolute(file) ||
      !await verifyExportFile(file,await fs.realpath(file))) throw Error('file')
  const handle = await fs.open(file,'r')
  try {
    const stat = await handle.stat({bigint:true})
    const id = [stat.dev,stat.ino,stat.birthtimeNs].join('/')
    const stamp = [stat.size,stat.mtimeNs,stat.ctimeNs].join('/')
    if (!stat.isFile() || stat.size > 4194304n) throw Error('size')
    const offset = cursor ? cursor.offset : 0
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > stat.size || (cursor && id !== cursor.id))
      throw Error('changed')
    if (cursor && cursor.stamp === stamp) return null
    const bytes = Buffer.alloc(Number(stat.size))
    for (let at=0;at<bytes.length;) {
      const {bytesRead} = await handle.read(bytes,at,bytes.length-at,at)
      if (!bytesRead) throw Error('changed')
      at += bytesRead
    }
    const digest = b => createHash('sha256').update(b).digest('hex')
    if (cursor && digest(bytes.subarray(0,offset)) !== cursor.hash) throw Error('changed')
    return {bytes:bytes.subarray(offset),cursor:{id,stamp,offset:bytes.length,hash:digest(bytes)}}
  } finally { await handle.close() }
}
module.exports = { matchEngine, inspectEngine, queryEngine, readLogUpdate, parseCapabilities, probeEngine }
