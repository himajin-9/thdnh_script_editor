import { extent, inside, trajectory } from './vector'

export function setupVector(focus: () => void) {
  const panel = document.querySelector<HTMLDialogElement>('#vector-panel')!
  const canvas = panel.querySelector('canvas')!
  const mode = panel.querySelector<HTMLSelectElement>('#vector-mode')!
  const rotation = panel.querySelector<HTMLSelectElement>('#vector-rotation')!
  const result = document.getElementById('vector-result')!
  const note = document.getElementById('vector-note')!
  const field = (name: string) => panel.querySelector<HTMLInputElement>('#vector-' + name)!
  const value = (name: string) => field(name).valueAsNumber
  const fmt = (n: number) => n && Math.abs(n) < 0.0001 ? n.toPrecision(3) : String(Number(n.toFixed(4)))

  function draw() {
    const inverse = mode.value === 'target'
    document.getElementById('vector-motion')!.hidden = inverse
    document.getElementById('vector-target')!.hidden = !inverse
    const ctx = canvas.getContext('2d')!
    const style = getComputedStyle(panel)
    const color = (name: string) => style.getPropertyValue('--'+name).trim()
    ctx.setTransform(2,0,0,2,0,0)
    ctx.lineWidth = 1
    ctx.fillStyle = color('bg')
    ctx.fillRect(0,0,extent,extent)
    ctx.strokeStyle = color('border')
    ctx.fillStyle = color('muted')
    ctx.font = '12px monospace'
    ctx.beginPath()
    for (let i=0; i<=extent; i+=50) {
      ctx.moveTo(i,0); ctx.lineTo(i,extent)
      ctx.moveTo(0,i); ctx.lineTo(extent,i)
      if (i < extent && i % 100 === 0) {
        ctx.fillText(String(i),i+5,16)
        if (i) ctx.fillText(String(i),5,i-5)
      }
    }
    ctx.stroke()
    ctx.fillText('X →',360,16)
    ctx.fillText('Y ↓',5,390)
    result.textContent = note.textContent = ''
    const x = value('x'), y = value('y')
    const steps = value('steps')
    try {
      const input = inverse ? {x:value('tx'), y:value('ty')} : {angle:value('angle'), speed:value('speed')}
      const {end, angle, speed, vx, vy} = trajectory({x,y},steps,input,rotation.value === 'cw')
      const direction = angle === undefined ? '指定なし' : fmt(angle) + '°'
      result.textContent = '到達点 (' + fmt(end.x) + ', ' + fmt(end.y) + ')\n角度 ' + direction +
        '　速さ ' + fmt(speed) + '\n1ステップの移動量 (' + fmt(vx) + ', ' + fmt(vy) + ')'
      if (!inside(end)) note.textContent = '到達点は図の外です。'
      else if (!speed) note.textContent = '始点から移動しません。'
      ctx.strokeStyle = color('accent')
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(x,y); ctx.lineTo(end.x,end.y)
      ctx.stroke()
      // Indicate the direction even when the destination lies outside the grid.
      const dx = end.x-x, dy = end.y-y
      const length = Math.hypot(dx,dy)
      if (length > 20) {
        ctx.save()
        ctx.translate(x,y)
        ctx.rotate(Math.atan2(dy,dx))
        ctx.translate(Math.min(60,length*0.7),0)
        ctx.beginPath()
        ctx.moveTo(-8,-5)
        ctx.lineTo(0,0)
        ctx.lineTo(-8,5)
        ctx.stroke()
        ctx.restore()
      }
      const dot = (px: number, py: number, fill: string, radius: number) => {
        ctx.fillStyle = color(fill)
        ctx.beginPath()
        ctx.arc(px,py,radius,0,Math.PI*2)
        ctx.fill()
      }
      if (inside(end)) dot(end.x,end.y,'accent',6)
      dot(x,y,'warn',4)
    } catch (error) {
      note.textContent = error instanceof Error ? error.message : '入力を確認してください。'
    }
  }
  panel.oninput = draw
  // click truncates fractional CSS pixels before a scaled canvas can map them.
  canvas.onpointerup = event => {
    if (!event.isPrimary || event.button !== 0) return
    const rect = canvas.getBoundingClientRect()
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) return
    const point = event.shiftKey ? '' : 't'
    field(point+'x').value = String(Math.round((event.clientX-rect.left)*extent/rect.width))
    field(point+'y').value = String(Math.round((event.clientY-rect.top)*extent/rect.height))
    if (point) mode.value = 'target'
    draw()
  }
  document.getElementById('vector-reset')!.onclick = () => {
    panel.querySelector('form')!.reset()
    draw()
  }
  document.getElementById('vector')!.onclick = () => { panel.showModal(); draw() }
  panel.onclose = focus
}
