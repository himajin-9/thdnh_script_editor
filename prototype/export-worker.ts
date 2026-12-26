import { buildExport, type ExportSettings, type Input } from './export-core'

let answer: ((input?:Input)=>void) | undefined
self.onmessage = async ({data}:MessageEvent<{settings?:ExportSettings,input?:Input}>) => {
  if (!data.settings) {
    answer?.(data.input)
    answer = undefined
    return
  }
  try {
    const result = await buildExport(data.settings,path => new Promise((resolve,reject) => {
      answer = input => input ? resolve(input) : reject(Error('読込不可'))
      self.postMessage({path})
    }))
    self.postMessage({result})
  } catch (error) { self.postMessage({error:String(error)}) }
}
