declare module '*.txt' {
  const text: string
  export default text
}

interface Window {
  ph3?: {
    linked?: {
      canRun:boolean
      folders(action:string,id?:string):Promise<{
        folders:{id:string,root:string}[],selected:string,players:{id:string,name:string}[],player:string,
        config:boolean,manifest:boolean,partial:boolean,unavailable:boolean,message:string
      }>
      start(drafts:{id:string,version:string}[],check:boolean,folderId:string):Promise<string|{id:string,log:string,aliases?:[string,string][]}>
      diagnostic(id:string,name:string):Promise<{id:string,stamp:string,name:string,bytes:Uint8Array}|undefined>
      poll(id:string):Promise<{bytes?:Uint8Array,failed:boolean,hasLog:boolean,finished:boolean,code?:number|null,launchError:boolean,helperError:boolean}>
      stop(id:string):Promise<boolean>
    }
    readLogUpdate(file:File,cursor?:unknown): Promise<{bytes:Uint8Array,cursor:unknown}|null>
    queryEngine(): Promise<string>
    inspectEngine(): Promise<string>
    pickerRoot(file:File):string
    verifyExportFile(file: File,id:string): Promise<boolean>
    exportAnalysis(bytes: Uint8Array,ids:string[],versions:{id:string,version:string}[]):Promise<string>
    identify(file: File): Promise<{id: string, stamp: string} | undefined>
    stamp(id: string): Promise<string | undefined>
    saveCopy(bytes: Uint8Array, ids: string[]): Promise<{message: string, stamp?: string, id?: string, name?: string}>
    overwrite(id: string, original: Uint8Array,
      bytes: Uint8Array, keep: number): Promise<{message: string, stamp?: string}>
    backup(): Promise<{name: string, bytes: Uint8Array} | undefined>
  }
}
declare const GREP_WORKER: string
declare const SEMANTIC_WORKER: string
declare const EDITOR_WORKER: string
declare const EXPORT_WORKER: string
