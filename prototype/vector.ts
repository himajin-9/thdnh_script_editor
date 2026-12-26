// Screen coordinates: +x right, +y down. Time is measured in arbitrary steps.
export const extent = 400
type Point = { x: number, y: number }
type Motion = { angle: number, speed: number }
export const inside = ({x,y}: Point) => x >= 0 && x <= extent && y >= 0 && y <= extent
const normalize = (degrees: number) => (degrees % 360 + 360) % 360

export function trajectory(start: Point, steps: number, input: Point | Motion, clockwise: boolean) {
  if (!inside(start)) throw Error('始点は 0～400 の範囲で指定してください。')
  if (!Number.isInteger(steps) || steps < 1 || steps > 10000)
    throw Error('ステップ数は 1～10000 の整数で指定してください。')
  const sign = clockwise ? 1 : -1
  let end: Point
  let angle: number | undefined
  let speed: number
  if ('speed' in input) {
    speed = input.speed
    if (!(speed >= 0 && speed <= 10000)) throw Error('速さは 0～10000 で指定してください。')
    if (!(Math.abs(input.angle) <= 360000)) throw Error('角度は ±360000° 以内で指定してください。')
    angle = normalize(input.angle)
    const radians = sign * angle * Math.PI / 180
    const distance = speed * steps
    end = {
      x: start.x + distance * (angle === 90 || angle === 270 ? 0 : Math.cos(radians)),
      y: start.y + distance * (angle === 0 || angle === 180 ? 0 : Math.sin(radians))
    }
  } else {
    if (!inside(input)) throw Error('目標点は 0～400 の範囲で指定してください。')
    end = input
    const dx = end.x - start.x
    const dy = end.y - start.y
    speed = Math.hypot(dx, dy) / steps
    if (speed) angle = normalize(sign * Math.atan2(dy,dx) * 180 / Math.PI)
  }
  return {end, angle, speed, vx:(end.x-start.x)/steps, vy:(end.y-start.y)/steps}
}
