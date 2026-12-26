// Generic decimal components only. No assumptions about an engine function.
export function components(text: string) {
  const fields = text.split(',').map(field => field.trim())
  if (fields.length !== 3 && fields.length !== 4) return
  if (fields.some(field => !/^(0|[1-9][0-9]{0,2})$/.test(field) || Number(field) > 255)) return
  return fields.map(Number)
}

export function rgbHex(values: number[]) {
  return '#' + values.slice(-3).map(n => n.toString(16).padStart(2,'0')).join('')
}

export function fromHex(text: string) {
  if (!/^#[0-9a-f]{6}$/i.test(text)) return
  return [1,3,5].map(i => parseInt(text.slice(i,i+2),16))
}
