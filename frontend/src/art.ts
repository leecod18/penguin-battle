import penguinTemplate from './assets/penguin.svg?raw'
import iceTemplate from './assets/ice-disc.svg?raw'

export type PenguinFace = 'open' | 'blink' | 'determined' | 'stunned'

const scarves = [
  ['#FF756B', '#F14F61'],
  ['#FFD166', '#F0A94B'],
  ['#B59AFF', '#8266D8'],
  ['#A4DF83', '#66B969'],
  ['#FF9B64', '#EB704F'],
  ['#78D7EF', '#359EC6'],
  ['#FF9FCB', '#E46FA5'],
  ['#73D6B5', '#3BB38F'],
] as const

// Phaser's file loader decodes data URLs as base64, including SVG sources.
const encodeSvg = (svg: string): string =>
  `data:image/svg+xml;base64,${btoa(String.fromCharCode(...new TextEncoder().encode(svg)))}`
const cache = new Map<string,string>()

/** Stable per-shirt original SVG penguin. Face changes are local to the controlling client. */
export function penguin(number: number, face: PenguinFace = 'open'): string {
  const key = penguinTextureKey(number, face)
  const cached = cache.get(key)
  if (cached) return cached
  const [light, color] = scarves[(Math.max(1, number) - 1) % scarves.length]
  const svg = penguinTemplate
    .replace('<svg ', `<svg data-expression="${face}" `)
    .replaceAll('__SCARF_LIGHT__', light)
    .replaceAll('__SCARF__', color)
  const url = encodeSvg(svg)
  cache.set(key, url)
  return url
}

/** 100×103: the circular top is exactly 100×100; 3 units below it form the ice wall. */
export const iceUrl = encodeSvg(iceTemplate)

export function penguinTextureKey(number: number, face: PenguinFace): string {
  return `penguin-${((Math.max(1, number) - 1) % scarves.length) + 1}-${face}`
}
