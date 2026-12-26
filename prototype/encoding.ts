import type { ReadMode } from './document'

export function readMode(): ReadMode {
  const value = document.querySelector<HTMLSelectElement>('#encoding')!.value
  return value==='CP932' || value==='UTF-8' ? value : 'auto'
}

export const conversionHelp = '文字コードを確認してください。ANSI・UTF-8 の両方で読めない場合は、正しく表示できるソフトで UTF-16LE BOM 付きの別ファイルに変換してください。'
