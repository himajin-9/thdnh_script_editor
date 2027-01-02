import type { Catalog } from './language'
import type { Context } from './generation-api'
import { analyze, tokenize } from './language'
import { type ReadMode, readSource } from './document'

export type Request = {
  catalog: Catalog
  revision: number
  moduleRoot?:string
  roots: string[]
  contexts:Map<string,Context>
  open: {path: string, version: string, text: string | null}[]
  folder?: {path:string, file:File}[]
  encoding: ReadMode
}

let revision = 0
let files = new Map<string, File>()
const folded = new Map<string,string | undefined>()
const cache = new Map<string, {version:string, data:ReturnType<typeof tokenize>}>()
self.onmessage = async ({data}: MessageEvent<Request>) => {
  revision = data.revision
  if (data.folder) {
    cache.clear()
    folded.clear()
    for (const {path} of data.folder) {
      const key = path.toLowerCase()
      folded.set(key, folded.has(key) ? undefined : path)
    }
    files = new Map(data.folder.map(({path,file}) => [path,file]))
  }
  const open = new Map(data.open.map(item => [item.path,item]))
  async function read(path: string) {
    const model = open.get(path)
    const version = model?.version ?? data.encoding
    const old = cache.get(path)
    if (old?.version === version) return old.data
    let text = model?.text
    if (text === null) throw Error('解析上限は1ファイル25万文字です')
    if (text === undefined) {
      const file = files.get(path)
      if (!file || file.size > 4 * 1024 * 1024) return
      try {
        text = readSource(new Uint8Array(await file.arrayBuffer()), data.encoding).text.replace(/\r\n?/g,'\n')
      } catch { return }
    }
    if (revision !== data.revision) throw Error('cancelled')
    if (text.length > 250000) throw Error('解析上限は1ファイル25万文字です')
    const parsed = tokenize(path,text)
    if (cache.size >= 20) cache.clear()
    cache.set(path, {version,data:parsed})
    return parsed
  }
  for (const root of data.roots) {
    if (revision !== data.revision) return
    try {
      const index = await analyze(root, read, data.catalog, path => {
        const key = path.toLowerCase()
        return folded.has(key) ? folded.get(key) : path
      },data.moduleRoot,data.contexts.get(root))
      if (revision === data.revision) self.postMessage({revision,root,index})
    } catch (error) {
      if (revision === data.revision) self.postMessage({revision,root,error:String(error)})
    }
  }
}
