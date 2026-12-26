// Only the last launched process can nominate a source. Imported logs have
// no such capability. Even a genuine process can write untrusted log data.
const fs = require('node:fs/promises')
const path = require('node:path')
const {verifyExportFile} = require('./save.cjs')

function sourcePath(name, roots, script, paths=path) {
  if (typeof name!=='string' || !paths.isAbsolute(name) || !/\.(txt|dat|dnh)$/i.test(name)) return
  if (paths===path.win32 && (!/^[a-z]:[\\/]/i.test(name) || /[\x00-\x1f"<>|?*:]/.test(name.slice(2)) ||
      name.slice(3).split(/[\\/]/).some(p=>p!=='.' && p!=='..' &&
        (/[. ]$/.test(p) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(\.|$)/i.test(p))))) return
  const target = paths.normalize(name)
  if (!paths.relative(script,target)) return target
  for (const root of roots) {
    if (paths.dirname(root)===root) continue
    const rel = paths.relative(root,target)
    if (rel && rel!=='..' && !rel.startsWith('..'+paths.sep) && !paths.isAbsolute(rel)) return target
  }
}

function diagnostics({id,roots,script,register,stamp}) {
  const chunks = [], names = new Set()
  function record(update) {
    if (update.failed) { chunks.length = 0; return }
    // readLogUpdate returns a view of the entire log. Keep only the delta.
    if (update.bytes?.length) chunks.push(Buffer.from(update.bytes))
    if (!update.finished) return
    for (const line of Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/,'').split('\n')) {
      try {
        const row = JSON.parse(line)
        if (row?.event==='diagnostic' && Number.isSafeInteger(row.line) && row.line>0 &&
            typeof row.path==='string') names.add(row.path)
      } catch { /* Ignore incomplete or unrelated records. */ }
    }
    chunks.length = 0
  }
  async function read(run,name) {
    if (run!==id || !names.has(name)) return
    const file = sourcePath(name,roots,script)
    if (!file) return
    const target = await fs.realpath(file)
    if (!await verifyExportFile(file,target) || !sourcePath(target,roots,script)) return
    const before = await stamp(target)
    if (!before || ['missing','error'].includes(before)) return
    const handle = await fs.open(target,'r')
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size>4*1024**2) return
      const bytes = Buffer.alloc(stat.size)
      let offset = 0
      while (offset<bytes.length) {
        const {bytesRead} = await handle.read(bytes,offset,bytes.length-offset,offset)
        if (!bytesRead) return
        offset += bytesRead
      }
      if (await stamp(target)!==before) return
      return {id:register(target),stamp:before,name:path.basename(target),bytes}
    } finally { await handle.close() }
  }
  return {record,read}
}
module.exports = {diagnostics,sourcePath}
