export type Generation = 3 | 4
type Position = {line:number, start:number}
type Issue = Position & {
  code:'version.legacy'|'version.unsupported'|'version.invalid'|'version.duplicate'|'version.conflict'|'version.include'
  level:'エラー'|'警告', message:string
}
type Declaration = {declared:number|null, first:Position|null, issues:Issue[]}
export type Profile = {declared:number|null, line:number|null, effective:Generation|null}
export function inspectVersion(text:string, onHeader?:(start:number, isVersion:boolean, leading:boolean)=>void): Declaration
export function resolveVersion(input:Declaration, parent?:Generation|null): Profile & {issues:Issue[]}
