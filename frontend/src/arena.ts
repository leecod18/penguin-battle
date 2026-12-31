import Phaser from 'phaser'
import { iceUrl, penguin, penguinTextureKey, type PenguinFace } from './art'
import type { BuffKind, Crate, Effect, Player, RoomState } from './protocol'

type AimPoint = { x: number; y: number; power?: number }
type ArenaCallbacks = {
  aim: (dx: number, dy: number, power: number) => void
  stop: () => void
}
type FxParticle = {
  kind: 'shard' | 'snow' | 'drop' | 'ripple' | 'smoke'
  x: number; y: number; vx: number; vy: number
  born: number; life: number; size: number; rotation: number
  color: number; seed: number
}
type ActorView = {
  sprite: Phaser.GameObjects.Image
  shadow: Phaser.GameObjects.Ellipse
  number: Phaser.GameObjects.Text
  numberBadge: Phaser.GameObjects.Graphics
  buffBadge: Phaser.GameObjects.Graphics
  name: Phaser.GameObjects.Text
  you: Phaser.GameObjects.Text
  youPlate: Phaser.GameObjects.Graphics
  texture: string
  lastName: string
  lastBadgeColor: string
  lastBuff: string
}
type Motion = { fromX: number; fromY: number; toX: number; toY: number; changedAt: number }

const FACES: PenguinFace[] = ['open', 'blink', 'determined', 'stunned']
const SHARD_COLORS = [0xF8FFFF, 0x91E7F2, 0xD6FFFF] as const
const ICE_WALL_RATIO = 1.03
// Jersey badge pinned to the sprite's upper-right shoulder, in sprite units (pre-scale).
const NUMBER_BADGE_X = 19
const NUMBER_BADGE_Y = -13
const NUMBER_BADGE_RADIUS = 10

export class ArenaScene extends Phaser.Scene {
  private state: RoomState | null = null
  private me = ''
  private callbacks!: ArenaCallbacks
  private sea!: Phaser.GameObjects.Graphics
  private rink!: Phaser.GameObjects.Graphics
  private hazardLayer!: Phaser.GameObjects.Graphics
  private crateLayer!: Phaser.GameObjects.Graphics
  private fxLayer!: Phaser.GameObjects.Graphics
  private selfMarker!: Phaser.GameObjects.Graphics
  private aimLayer!: Phaser.GameObjects.Graphics
  private aimPill!: Phaser.GameObjects.Graphics
  private ice!: Phaser.GameObjects.Image
  private aimLabel!: Phaser.GameObjects.Text
  private actors = new Map<string, ActorView>()
  private motions = new Map<string, Motion>()
  private readonly particlePool: FxParticle[] = Array.from({ length: 160 }, () => ({
    kind: 'snow', x: 0, y: 0, vx: 0, vy: 0, born: 0, life: 1,
    size: 0, rotation: 0, color: 0xFFFFFF, seed: 0,
  }))
  private particleCount = 0
  private nextTrailAt = new Map<string, number>()
  private nextSmokeAt = new Map<string, number>()
  private impactAt = new Map<string, number>()
  private shakeEndsAt = 0
  private shakeMagnitude = 0
  private aim: AimPoint | null = null
  private dragging = false
  private acknowledged = false
  private activeMatch = ''
  private activeRound = -1
  private activePhase = ''
  private lastFrame = 0
  private reducedMotion = false
  private readonly warningPoints = [new Phaser.Geom.Point(0, 0), new Phaser.Geom.Point(0, 0), new Phaser.Geom.Point(0, 0), new Phaser.Geom.Point(0, 0)]
  private readonly aimLabelCandidates = Array.from({ length: 6 }, () => ({ x: 0, y: 0 }))
  private motionQuery: MediaQueryList | null = null
  private motionChange = (event: MediaQueryListEvent): void => {
    this.reducedMotion = event.matches
    if (event.matches) {
      this.particleCount = 0
      this.cancelCameraShake()
    }
  }
  private externalPointerUp = (event: PointerEvent): void => {
    if (!this.dragging) return
    const rect = this.game.canvas.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const x = (event.clientX - rect.left) * this.scale.width / rect.width
    const y = (event.clientY - rect.top) * this.scale.height / rect.height
    this.finishAim(this.worldPoint(x, y))
  }

  constructor() { super('arena') }

  preload(): void {
    for (let number = 1; number <= 8; number++) {
      for (const face of FACES) {
        const key = penguinTextureKey(number, face)
        this.load.svg(key, penguin(number, face), { width: 288, height: 336 })
      }
    }
    this.load.svg('arena-ice-disc', iceUrl, { width: 1440, height: 1483 })
  }

  create(): void {
    this.cameras.main.setBackgroundColor('rgba(0,0,0,0)')
    this.motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null
    this.reducedMotion = this.motionQuery?.matches ?? false
    this.motionQuery?.addEventListener('change', this.motionChange)

    this.sea = this.add.graphics().setDepth(0)
    this.rink = this.add.graphics().setDepth(2)
    this.hazardLayer = this.add.graphics().setDepth(2.2)
    this.crateLayer = this.add.graphics().setDepth(3)
    this.fxLayer = this.add.graphics().setDepth(5)
    this.aimLayer = this.add.graphics().setDepth(6)
    this.selfMarker = this.add.graphics().setDepth(15)
    this.aimPill = this.add.graphics().setDepth(17)
    this.ice = this.add.image(0, 0, 'arena-ice-disc')
      .setOrigin(.5, 50 / 103)
      .setDepth(1)
    this.aimLabel = this.add.text(0, 0, '', {
      fontFamily: 'system-ui, sans-serif', fontSize: '15px', color: '#12334B',
      fontStyle: '900', padding: { x: 2, y: 1 },
    }).setOrigin(.5).setDepth(18).setVisible(false)

    this.input.on('pointerdown', this.pointerDown, this)
    this.input.on('pointermove', this.pointerMove, this)
    this.input.on('pointerup', this.pointerUp, this)
    this.input.on('pointerupoutside', this.pointerUp, this)
    this.scale.on('resize', this.resize, this)
    this.events.once('shutdown', this.onShutdown, this)
    this.events.once('destroy', this.onShutdown, this)
    this.resize()
  }

  configure(me: string, callbacks: ArenaCallbacks): void {
    this.me = me
    this.callbacks = callbacks
  }

  setState(state: RoomState): void {
    const now = performance.now()
    const phaseChanged = this.activePhase !== state.phase
    const turnChanged = this.activeMatch !== state.matchId || this.activeRound !== state.round
    if (phaseChanged || turnChanged) {
      this.aim = null
      this.dragging = false
      this.acknowledged = false
      this.cancelCameraShake()
      this.aimLabel?.setVisible(false)
      window.removeEventListener('pointerup', this.externalPointerUp)
      this.activeMatch = state.matchId ?? ''
      this.activeRound = state.round
      this.activePhase = state.phase
    }
    for (const player of state.players) {
      const previous = this.motions.get(player.id)
      const displayed = previous ? this.sample(previous, now) : { x: player.x, y: player.y }
      this.motions.set(player.id, {
        fromX: displayed.x, fromY: displayed.y, toX: player.x, toY: player.y, changedAt: now,
      })
      if (state.phase === 'MOVING' && !this.reducedMotion && Math.hypot(player.vx, player.vy) > 38) {
        const lastTrail = this.nextTrailAt.get(player.id) ?? 0
        if (now >= lastTrail) {
          const speed = Math.hypot(player.vx, player.vy) || 1
          for (let trail = 0; trail < 2; trail++) {
            const offset = trail ? 9 : -9
            this.addParticle(
              'snow', displayed.x - (player.vx * 15 + player.vy * offset) / speed,
              displayed.y - (player.vy * 15 - player.vx * offset) / speed,
              -player.vx / speed * (9 + trail * 2) + (Math.random() - .5) * 14,
              -player.vy / speed * (9 + trail * 2) + (Math.random() - .5) * 14,
              now, 250, 2.1 + Math.random() * 2.2, Math.random() * 6, 0xFFFFFF, Math.random() * 10,
            )
          }
          this.nextTrailAt.set(player.id, now + 35)
        }
      }
    }
    for (const id of this.motions.keys()) {
      if (!state.players.some(player => player.id === id)) {
        this.motions.delete(id)
        this.nextTrailAt.delete(id)
        this.nextSmokeAt.delete(id)
        this.impactAt.delete(id)
      }
    }
    const previousRadius = this.state?.radius
    if (previousRadius !== undefined && state.radius < previousRadius && !this.reducedMotion) {
      this.scatterRim(previousRadius, now)
    }
    this.state = state
  }

  clearAim(): void {
    this.aim = null
    this.dragging = false
    this.acknowledged = false
    this.aimLabel?.setVisible(false)
    this.aimLayer?.clear()
    this.aimPill?.clear()
    window.removeEventListener('pointerup', this.externalPointerUp)
  }

  setAcknowledged(value: boolean): void {
    this.acknowledged = value
  }

  addEffect(effect: Effect): void {
    if (this.reducedMotion) return
    const now = performance.now()
    const seed = effect.seq * 1.618
    const burst = (count: number, kind: FxParticle['kind'], speedMin: number, speedMax: number,
      life: number, size: (i: number) => number, colors: readonly number[]): void => {
      for (let i = 0; i < count; i++) {
        const angle = seed + (Math.PI * 2 * i) / count + Math.sin(seed + i * 2.4) * .35
        const speed = speedMin + ((i * 37) % 10) / 10 * (speedMax - speedMin)
        this.addParticle(
          kind, effect.x, effect.y, Math.cos(angle) * speed, Math.sin(angle) * speed, now,
          life + (i % 4) * 28, size(i), angle, colors[i % colors.length], seed + i,
        )
      }
    }
    if (effect.kind === 'CRATE_SPAWN') {
      this.addParticle('ripple', effect.x, effect.y, 0, 0, now, 520, 15 + effect.intensity * 6, 0, 0xFFD166, seed)
      burst(6, 'snow', 8, 26, 380, () => 2.6, [0xFFD166, 0xFFF3C4, 0xFFFFFF])
      return
    }
    if (effect.kind === 'CRATE_PICKUP') {
      const nearest = this.state?.players.filter(p => p.alive).sort((a, b) =>
        Math.hypot(a.x - effect.x, a.y - effect.y) - Math.hypot(b.x - effect.x, b.y - effect.y))[0]
      const colors = nearest?.buff === 'ICE_CLEATS' ? [0x2FD4E8, 0xB8F4FF, 0xFFFFFF]
        : nearest?.buff === 'HEAVY_FISH' ? [0xFFD166, 0xFF9B3D, 0xFFFFFF] : [0xFFFFFF, 0xFFD166, 0xA8EDEF]
      this.addParticle('ripple', effect.x, effect.y, 0, 0, now, 420, 16, 0, colors[0], seed)
      burst(10, 'shard', 28, 72, 400, i => 2.6 + (i % 3), colors)
      burst(4, 'snow', 6, 18, 340, () => 2.4, [0xFFFFFF, 0xE8FFFF])
      return
    }
    if (effect.kind === 'BOMB_BLAST') {
      this.addParticle('ripple', effect.x, effect.y, 0, 0, now, 560, 30, 0, 0xFFB59B, seed)
      this.addParticle('ripple', effect.x, effect.y, 0, 0, now, 420, 19, 0, 0xFFFFFF, seed + 1)
      burst(15, 'shard', 55, 135, 520, i => 3 + (i % 4) * 1.3, [0xFF9B64, 0xFFFFFF, 0x91E7F2, 0xFFD166])
      burst(7, 'snow', 16, 44, 460, () => 3, [0xFFFFFF, 0xE8FFFF])
      for (const player of this.state?.players ?? []) {
        const previousImpact = this.impactAt.get(player.id) ?? -Infinity
        if (now - previousImpact >= 175 && Math.hypot(player.x - effect.x, player.y - effect.y) < 118) {
          this.impactAt.set(player.id, now)
        }
      }
      return
    }
    if (effect.kind === 'DASH_CLASH') {
      this.shakeCamera(now)
      this.addParticle('ripple', effect.x, effect.y, 0, 0, now, 430, 22, 0, 0xFFD166, seed)
      burst(13, 'shard', 65, 150, 440, i => 3 + (i % 4), [0xFFFFFF, 0xFFD166, 0x91E7F2])
      burst(5, 'snow', 18, 48, 380, () => 2.8, [0xFFFFFF, 0xFFF3C4])
      for (const player of this.state?.players ?? []) {
        const previousImpact = this.impactAt.get(player.id) ?? -Infinity
        if (now - previousImpact >= 175 && Math.hypot(player.x - effect.x, player.y - effect.y) < 62) {
          this.impactAt.set(player.id, now)
        }
      }
      return
    }
    const splash = effect.kind === 'SPLASH'
    const count = splash ? 8 : 9
    // EFFECT gives the impact point, not a normal. Use the nearest moving bird for the spray axis.
    const nearest = this.state?.players.filter(p => p.alive).sort((a,b) =>
      Math.hypot(a.x-effect.x,a.y-effect.y)-Math.hypot(b.x-effect.x,b.y-effect.y))[0]
    const axis = nearest ? Math.atan2(nearest.vy, nearest.vx) : seed
    for (let i = 0; i < count; i++) {
      const angle = splash ? seed + (Math.PI * 2 * i) / count
        : axis + (i % 2) * Math.PI + Math.sin(seed + i * 2.4) * .88
      const speed = splash ? 18 + (i % 4) * 7 : 38 + (i % 3) * 13
      this.addParticle(
        splash ? (i === 0 ? 'ripple' : 'drop') : 'shard',
        effect.x, effect.y, Math.cos(angle) * speed, Math.sin(angle) * speed, now,
        splash ? (i === 0 ? 400 : 410 + i * 14) : 380 + i * 12,
        splash ? (i === 0 ? 12 + effect.intensity * 2 : 2.5 + (i % 3)) : 3 + (i % 4),
        angle, splash ? (i === 0 ? 0xE8FFFF : 0x75E5F0) : SHARD_COLORS[i % SHARD_COLORS.length],
        seed + i,
      )
    }
    if (!splash && effect.intensity >= .42) {
      for (const player of this.state?.players ?? []) {
        const previousImpact = this.impactAt.get(player.id) ?? -Infinity
        if (now - previousImpact >= 175 && Math.hypot(player.x - effect.x, player.y - effect.y) < 58) {
          this.impactAt.set(player.id, now)
        }
      }
    }
  }

  private shakeCamera(now: number): void {
    this.shakeEndsAt = now + 120
    this.shakeMagnitude = 3
  }

  private scatterRim(oldRadius: number, now: number): void {
    const pieces = 12
    for (let i = 0; i < pieces; i++) {
      const angle = (i / pieces) * Math.PI * 2 + .1
      const r = oldRadius - 4 + (i % 3) * 3
      const speed = 24 + (i % 4) * 13
      this.addParticle(
        'shard', Math.cos(angle) * r, Math.sin(angle) * r,
        Math.cos(angle) * speed, Math.sin(angle) * speed,
        now, 620, 4 + (i % 3) * 1.4, angle,
        [0xBDF8FA, 0x71D8E3, 0x55B9D0][i % 3], i * .77,
      )
    }
  }

  private onShutdown(): void {
    this.input.off('pointerdown', this.pointerDown, this)
    this.input.off('pointermove', this.pointerMove, this)
    this.input.off('pointerup', this.pointerUp, this)
    this.input.off('pointerupoutside', this.pointerUp, this)
    this.scale.off('resize', this.resize, this)
    window.removeEventListener('pointerup', this.externalPointerUp)
    this.motionQuery?.removeEventListener('change', this.motionChange)
    this.cancelCameraShake()
    this.actors.clear()
    this.motions.clear()
    this.nextSmokeAt.clear()
    this.particleCount = 0
  }

  private cancelCameraShake(): void {
    this.shakeEndsAt = 0
    this.shakeMagnitude = 0
    this.cameras?.main?.setScroll(0, 0)
  }

  private addParticle(
    kind: FxParticle['kind'], x: number, y: number, vx: number, vy: number,
    born: number, life: number, size: number, rotation: number, color: number, seed: number,
  ): void {
    let particle: FxParticle
    if (this.particleCount < this.particlePool.length) {
      particle = this.particlePool[this.particleCount++]
    } else {
      let oldest = 0
      for (let i = 1; i < this.particleCount; i++) {
        if (this.particlePool[i].born < this.particlePool[oldest].born) oldest = i
      }
      particle = this.particlePool[oldest]
    }
    Object.assign(particle, { kind, x, y, vx, vy, born, life, size, rotation, color, seed })
  }

  private resize(): void {
    this.draw()
  }

  private transform(): { cx: number; cy: number; scale: number } {
    const width = this.scale.width, height = this.scale.height
    return {
      cx: width / 2,
      cy: height / 2,
      scale: Math.max(.05, Math.min((width - 80) / 640, (height - 168) / 640)),
    }
  }

  private worldPoint(x: number, y: number): AimPoint {
    const { cx, cy, scale } = this.transform()
    return { x: (x - cx) / scale, y: (y - cy) / scale }
  }

  private pointerDown(pointer: Phaser.Input.Pointer): void {
    const player = this.state?.players.find(item => item.id === this.me)
    if (!player || !player.alive || this.state?.phase !== 'AIMING') return
    const p = this.worldPoint(pointer.x, pointer.y)
    if (Math.hypot(p.x - player.x, p.y - player.y) > 55) return
    this.dragging = true
    this.aim = p
    this.acknowledged = false
    window.addEventListener('pointerup', this.externalPointerUp)
  }

  private pointerMove(pointer: Phaser.Input.Pointer): void {
    if (!this.dragging) return
    this.aim = this.worldPoint(pointer.x, pointer.y)
  }

  private pointerUp(pointer: Phaser.Input.Pointer): void {
    if (!this.dragging) return
    const point = Number.isFinite(pointer.x) ? this.worldPoint(pointer.x, pointer.y) : this.aim
    if (point) this.finishAim(point)
  }

  private finishAim(point: AimPoint): void {
    if (!this.dragging) return
    this.dragging = false
    window.removeEventListener('pointerup', this.externalPointerUp)
    const player = this.state?.players.find(item => item.id === this.me)
    if (!player) return
    const dx = point.x - player.x, dy = point.y - player.y
    const length = Math.hypot(dx, dy)
    const power = Math.min(1, length / 140)
    this.aim = length > 0 ? { x: dx / length, y: dy / length, power } as AimPoint & { power: number } : null
    this.acknowledged = false
    this.callbacks?.aim(length ? dx / length : 0, length ? dy / length : 0, power)
  }

  update(time: number): void {
    const elapsed = this.lastFrame ? Math.min(50, time - this.lastFrame) : 16
    this.lastFrame = time
    this.draw(elapsed)
  }

  private draw(_elapsed = 16): void {
    if (!this.state || !this.rink) return
    const now = performance.now()
    if (this.shakeEndsAt > now) {
      const decay = Math.max(0, (this.shakeEndsAt - now) / 120)
      const magnitude = this.shakeMagnitude * decay
      this.cameras.main.setScroll(Math.sin(now * .9) * magnitude, Math.cos(now * 1.13) * magnitude)
    } else if (this.cameras.main.scrollX || this.cameras.main.scrollY) {
      this.cameras.main.setScroll(0, 0)
    }
    const { cx, cy, scale } = this.transform()
    const radius = this.state.radius

    this.sea.clear()
    // Local light pool and a quiet, irregular spray halo; Vue owns the full ocean.
    this.sea.fillStyle(0x50D7E0, .08)
    this.sea.fillCircle(cx, cy + 4 * scale, (radius + 14) * scale)
    for (let i = 0; i < 14; i++) {
      const angle = i * 2.399 + (this.reducedMotion ? 0 : now * .000055)
      const ring = radius + 10 + (i % 3) * 6
      const x = cx + Math.cos(angle) * ring * scale
      const y = cy + Math.sin(angle) * ring * scale
      this.sea.lineStyle(1.3, i % 3 ? 0xA2F5F3 : 0xFFFFFF, .17)
      this.sea.beginPath()
      this.sea.arc(x, y, (3 + i % 4) * scale, angle - .75, angle + .72)
      this.sea.strokePath()
    }

    this.ice.setPosition(cx, cy)
      .setOrigin(.5, 50 / 103)
      .setDisplaySize(radius * 2 * scale, radius * 2 * scale * ICE_WALL_RATIO)
      .setAlpha(this.state.phase === 'FINISHED' ? .94 : 1)

    this.rink.clear()
    this.rink.lineStyle(Math.max(1, 1.5 * scale), 0x6ED4E2, .45)
    this.rink.strokeCircle(cx, cy, (radius - 15) * scale)
    this.rink.lineStyle(Math.max(1, 1.1 * scale), 0xFFFFFF, .45)
    this.rink.strokeCircle(cx - radius * scale * .01, cy - radius * scale * .01, (radius - 5) * scale)
    for (let i = 0; i < 8; i++) {
      const a = i * .79 + .28
      const r = radius * (.77 + (i % 3) * .055)
      const x = cx + Math.cos(a) * r * scale, y = cy + Math.sin(a) * r * scale
      this.rink.fillStyle(0xFFFFFF, .42)
      this.rink.fillCircle(x, y, Math.max(1.1, 1.8 * scale))
    }
    this.selfMarker.clear()

    this.drawBlackIce(cx, cy, scale)
    this.drawCrates(cx, cy, scale, now)
    this.drawWind(now)

    if (this.state.phase === 'RESOLVING' && radius > 100) this.drawShrinkingWarning(cx, cy, radius, scale)
    this.drawParticles(cx, cy, scale, now)
    this.drawActors(cx, cy, scale, now)
    this.drawAim(cx, cy, scale)
  }

  private drawBlackIce(cx: number, cy: number, scale: number): void {
    const g = this.hazardLayer
    g.clear()
    const bi = this.state?.blackIce
    if (!bi || this.state?.phase === 'FINISHED' || !Number.isFinite(bi.x) || !Number.isFinite(bi.y) || !Number.isFinite(bi.radius) || bi.radius <= 0) return
    const x = cx + bi.x * scale, y = cy + bi.y * scale
    const r = Math.max(4, bi.radius * scale)
    g.fillStyle(0x0A2E4A, .40)
    g.fillCircle(x, y, r)
    g.fillStyle(0x0E3D63, .34)
    g.fillCircle(x - r * .10, y - r * .08, r * .80)
    g.lineStyle(Math.max(2, 5 * scale), 0x7FD8F2, .12)
    g.strokeCircle(x, y, r * 1.01)
    g.lineStyle(Math.max(1, 2.2 * scale), 0xBFEFFF, .30)
    g.strokeCircle(x, y, r * .97)
    g.lineStyle(Math.max(1, 2 * scale), 0xFFFFFF, .20)
    g.beginPath(); g.arc(x - r * .16, y - r * .16, r * .44, Math.PI * 1.02, Math.PI * 1.48); g.strokePath()
    g.lineStyle(Math.max(1, 1.4 * scale), 0xFFFFFF, .13)
    g.beginPath(); g.arc(x + r * .12, y + r * .14, r * .60, Math.PI * .08, Math.PI * .42); g.strokePath()
  }

  private drawCrates(cx: number, cy: number, scale: number, now: number): void {
    const g = this.crateLayer
    g.clear()
    if (this.state?.phase === 'FINISHED') return
    for (const crate of this.state?.crates ?? []) {
      if (!Number.isFinite(crate.x) || !Number.isFinite(crate.y) || !Number.isFinite(crate.radius) || crate.radius <= 0) continue
      const half = Math.max(10, crate.radius * scale)
      const phase = crate.x * .011 + crate.y * .017
      const bob = this.reducedMotion ? 0 : Math.sin(now * .004 + phase) * 1.8
      const x = cx + crate.x * scale, baseY = cy + crate.y * scale, y = baseY + bob
      const pulse = this.reducedMotion ? .5 : .5 + .5 * Math.sin(now * .004 + phase)
      const glow = crate.kind === 'ICE_CLEATS' ? 0x2FD4E8 : crate.kind === 'SNOW_BOMB' ? 0xFF756B : 0xFFD166
      g.fillStyle(glow, .08 + .07 * pulse)
      g.fillCircle(x, y, half * 1.45)
      g.fillStyle(0x12334B, .18)
      g.fillEllipse(x, baseY + half * 1.04, half * 2, half * .5)
      const inset = Math.max(1.5, 2 * scale)
      g.fillStyle(0x8A5A30, 1)
      g.fillRect(x - half, y - half, half * 2, half * 2)
      g.fillStyle(0xC08A52, 1)
      g.fillRect(x - half + inset * 2, y - half + inset * 2, half * 2 - inset * 4, half * 2 - inset * 4)
      g.lineStyle(Math.max(1, 1.2 * scale), 0x5D3A1E, .50)
      for (const yy of [y - half * .34, y + half * .34]) {
        g.beginPath(); g.moveTo(x - half + inset * 2, yy); g.lineTo(x + half - inset * 2, yy); g.strokePath()
      }
      g.lineStyle(Math.max(1, 1.1 * scale), 0x5D3A1E, .38)
      g.beginPath(); g.moveTo(x - half + inset * 2, y - half + inset * 2); g.lineTo(x + half - inset * 2, y + half - inset * 2); g.strokePath()
      g.beginPath(); g.moveTo(x + half - inset * 2, y - half + inset * 2); g.lineTo(x - half + inset * 2, y + half - inset * 2); g.strokePath()
      g.lineStyle(Math.max(1.2, 2 * scale), 0x5D3A1E, 1)
      g.strokeRect(x - half, y - half, half * 2, half * 2)
      g.fillStyle(0x5D3A1E, 1)
      const nail = Math.max(1.5, 2.4 * scale), no = half - inset * 2.4
      for (const nx of [x - no, x + no]) for (const ny of [y - no, y + no]) g.fillRect(nx - nail / 2, ny - nail / 2, nail, nail)
      this.drawCrateIcon(crate.kind, x, y, half, scale, now)
    }
  }

  private drawCrateIcon(kind: Crate['kind'], x: number, y: number, u: number, scale: number, now: number): void {
    const g = this.crateLayer
    if (kind === 'HEAVY_FISH') {
      g.fillStyle(0xE86A1E, 1)
      g.fillTriangle(x - u * .60, y, x - u * .26, y - u * .36, x - u * .26, y + u * .36)
      g.fillTriangle(x - u * .06, y - u * .26, x + u * .16, y - u * .55, x + u * .34, y - u * .24)
      g.fillStyle(0xFF8A3D, 1)
      g.fillEllipse(x + u * .08, y, u * 1.18, u * .64)
      g.fillStyle(0xFFFFFF, .85)
      g.fillCircle(x + u * .40, y - u * .10, Math.max(1.2, u * .12))
      g.fillStyle(0x17334D, 1)
      g.fillCircle(x + u * .42, y - u * .10, Math.max(.7, u * .06))
      g.lineStyle(Math.max(1, 1.3 * scale), 0x8A3D08, .85)
      g.beginPath(); g.arc(x + u * .24, y, u * .26, -Math.PI * .42, Math.PI * .42); g.strokePath()
      return
    }
    if (kind === 'ICE_CLEATS') {
      g.fillStyle(0x1593A8, 1)
      g.fillRect(x - u * .52, y - u * .44, u * .44, u * .70)
      g.fillTriangle(x - u * .08, y + u * .14, x + u * .64, y + u * .24, x - u * .08, y - u * .10)
      g.fillStyle(0x3FD2E8, 1)
      g.fillTriangle(x + u * .30, y + u * .20, x + u * .64, y + u * .24, x + u * .42, y + u * .02)
      g.fillStyle(0x22384F, 1)
      g.fillRect(x - u * .56, y + u * .24, u * 1.22, u * .15)
      for (const sx of [-.42, -.06, .30]) {
        g.fillTriangle(x + u * sx, y + u * .39, x + u * (sx + .17), y + u * .39, x + u * (sx + .085), y + u * .60)
      }
      g.fillStyle(0xFFFFFF, .9)
      g.fillCircle(x + u * .08, y - u * .02, Math.max(1, u * .07))
      g.fillCircle(x + u * .22, y + u * .08, Math.max(1, u * .07))
      return
    }
    // SNOW_BOMB: dark round bomb, cap and a flickering spark on the fuse.
    g.fillStyle(0x243447, 1)
    g.fillCircle(x, y + u * .10, u * .48)
    g.lineStyle(Math.max(1.2, 1.8 * scale), 0x101B29, 1)
    g.strokeCircle(x, y + u * .10, u * .48)
    g.fillStyle(0xFFFFFF, .85)
    g.fillCircle(x - u * .17, y - u * .08, Math.max(1.2, u * .12))
    g.fillStyle(0xFFFFFF, .35)
    g.fillCircle(x + u * .10, y + u * .26, Math.max(1, u * .08))
    g.fillStyle(0x5A6B7C, 1)
    g.fillRect(x - u * .14, y - u * .50, u * .28, u * .20)
    g.lineStyle(Math.max(1.2, 2 * scale), 0x8A5A30, 1)
    g.beginPath(); g.moveTo(x, y - u * .50); g.lineTo(x + u * .16, y - u * .68); g.lineTo(x + u * .34, y - u * .60); g.strokePath()
    const flicker = this.reducedMotion ? .16 : .15 + .07 * Math.sin(now * .03)
    const sx = x + u * .36, sy = y - u * .60
    g.fillStyle(0xFFD166, 1)
    g.fillCircle(sx, sy, Math.max(1.2, u * flicker * .55))
    g.lineStyle(Math.max(1, 1.4 * scale), 0xFFD166, .95)
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2 + Math.PI / 4
      const len = u * flicker * (i % 2 ? .8 : 1.15)
      g.beginPath(); g.moveTo(sx + Math.cos(a) * u * .08, sy + Math.sin(a) * u * .08)
      g.lineTo(sx + Math.cos(a) * len, sy + Math.sin(a) * len); g.strokePath()
    }
  }

  private drawWind(now: number): void {
    const wind = this.state?.wind
    const phase = this.state?.phase
    if (!wind || (phase !== 'AIMING' && phase !== 'MOVING')) return
    if (!Number.isFinite(wind.dx) || !Number.isFinite(wind.dy) || !Number.isFinite(wind.strength)) return
    const len = Math.hypot(wind.dx, wind.dy)
    if (len < .0001) return
    const ux = wind.dx / len, uy = wind.dy / len
    const raw = Math.abs(wind.strength)
    const sn = raw > 1 ? Math.min(1, raw / 100) : Math.max(0, raw)
    const chipX = 70, chipY = Math.max(96, this.scale.height - 150)
    const drift = this.reducedMotion ? 0 : Math.sin(now * .003) * 3 * sn
    const ax = chipX + ux * drift, ay = chipY + uy * drift
    const g = this.rink
    g.fillStyle(0x0B3B57, .62 + .18 * sn)
    g.fillRoundedRect(chipX - 46, chipY - 17, 92, 34, 10)
    g.lineStyle(1.5, 0xBFEFFF, .55)
    g.strokeRoundedRect(chipX - 46, chipY - 17, 92, 34, 10)
    const arrowLen = 18 + 26 * sn
    const tailX = ax - ux * arrowLen / 2, tailY = ay - uy * arrowLen / 2
    const tipX = ax + ux * arrowLen / 2, tipY = ay + uy * arrowLen / 2
    const alpha = .72 + .28 * sn
    g.lineStyle(Math.max(2, 2.2 + 1.4 * sn), 0xE8FBFF, alpha)
    g.beginPath(); g.moveTo(tailX, tailY); g.lineTo(tipX, tipY); g.strokePath()
    const px = -uy, py = ux
    const backX = tipX - ux * 13, backY = tipY - uy * 13
    g.fillStyle(0xFFD166, alpha)
    g.fillTriangle(tipX, tipY, backX - px * 7, backY - py * 7, backX + px * 7, backY + py * 7)
    g.lineStyle(1.8, 0xE8FBFF, alpha * .85)
    g.beginPath(); g.moveTo(tailX, tailY); g.lineTo(tailX - ux * 7 - px * 5, tailY - uy * 7 - py * 5); g.strokePath()
    g.beginPath(); g.moveTo(tailX, tailY); g.lineTo(tailX - ux * 7 + px * 5, tailY - uy * 7 + py * 5); g.strokePath()
  }

  private drawShrinkingWarning(cx: number, cy: number, radius: number, scale: number): void {
    const nextRadius = Math.max(100, radius - 20)
    const g = this.rink
    g.fillStyle(0xFF756B, .10)
    for (let i = 0; i < 48; i++) {
      const a0 = i / 48 * Math.PI * 2, a1 = (i + 1.05) / 48 * Math.PI * 2
      const points = this.warningPoints
      points[0].setTo(cx + Math.cos(a0) * radius * scale, cy + Math.sin(a0) * radius * scale)
      points[1].setTo(cx + Math.cos(a1) * radius * scale, cy + Math.sin(a1) * radius * scale)
      points[2].setTo(cx + Math.cos(a1) * nextRadius * scale, cy + Math.sin(a1) * nextRadius * scale)
      points[3].setTo(cx + Math.cos(a0) * nextRadius * scale, cy + Math.sin(a0) * nextRadius * scale)
      g.fillPoints(points, true)
    }
    g.lineStyle(4 * scale, 0x7C3244, .32)
    g.strokeCircle(cx, cy, nextRadius * scale)
    g.lineStyle(2.2 * scale, 0xFF756B, .98)
    for (let i = 0; i < 48; i++) {
      const a0 = i / 48 * Math.PI * 2, a1 = (i + .62) / 48 * Math.PI * 2
      g.beginPath()
      g.arc(cx, cy, nextRadius * scale, a0, a1)
      g.strokePath()
    }
  }

  private drawParticles(cx: number, cy: number, scale: number, now: number): void {
    const g = this.fxLayer
    g.clear()
    const gravity = this.reducedMotion ? 0 : 72
    for (let index = this.particleCount - 1; index >= 0; index--) {
      const p = this.particlePool[index]
      if (now - p.born >= p.life) {
        this.particleCount--
        this.particlePool[index] = this.particlePool[this.particleCount]
        this.particlePool[this.particleCount] = p
        continue
      }
      const age = Math.max(0, (now - p.born) / p.life)
      const xw = p.x + p.vx * age * .34
      const yw = p.y + p.vy * age * .34 + gravity * age * age * .18
      const x = cx + xw * scale, y = cy + yw * scale
      const alpha = (1 - age) ** 1.35
      if (p.kind === 'ripple') {
        g.lineStyle(Math.max(1, 2.2 * scale), p.color, alpha)
        g.strokeCircle(x, y, p.size * (1 + age * 3.2) * scale)
      } else if (p.kind === 'shard') {
        const size = p.size * (1 - age * .46) * scale
        const angle = p.rotation + age * 4
        const dx = Math.cos(angle) * size * 1.65, dy = Math.sin(angle) * size * 1.65
        g.fillStyle(p.color, alpha)
        g.fillTriangle(x + dx, y + dy, x - dy * .65, y + dx * .65, x + dy * .65, y - dx * .65)
        g.lineStyle(Math.max(1, .7 * scale), 0xFFFFFF, alpha * .8)
        g.beginPath(); g.moveTo(x - dx * .45, y - dy * .45); g.lineTo(x + dx * .55, y + dy * .55); g.strokePath()
      } else if (p.kind === 'smoke') {
        const size = Math.max(1, p.size * (.65 + age * 1.3) * scale)
        g.fillStyle(p.color, alpha * .80)
        g.fillRect(x - size, y - size, size * 2, size * 2)
        g.fillStyle(0xFFFFFF, alpha * .45)
        g.fillRect(x - size * .4, y - size * .7, size * .7, size * .7)
      } else {
        const size = Math.max(1, p.size * (1 - age) * scale)
        g.fillStyle(p.color, alpha)
        if (p.kind === 'snow') g.fillCircle(x, y, size)
        else g.fillEllipse(x, y, size * 1.2, size * 1.65)
      }
    }
  }

  private drawActors(cx: number, cy: number, scale: number, now: number): void {
    const players = this.state?.players ?? []
    for (const view of this.actors.values()) {
      view.sprite.setVisible(false); view.shadow.setVisible(false)
      view.name.setVisible(false); view.number.setVisible(false); view.numberBadge.setVisible(false)
      view.buffBadge.setVisible(false); view.you.setVisible(false); view.youPlate.setVisible(false)
    }
    for (const player of players) {
      if (!player.alive) continue
      const view = this.getActor(player)
      const motion = this.motions.get(player.id)
      const pos = motion ? this.sample(motion, now) : { x: player.x, y: player.y }
      const baseX = cx + pos.x * scale, baseY = cy + pos.y * scale
      // Charge telegraphing for opponents only: shake amplitude in screen px, never direction.
      const chargeLevel = !this.reducedMotion && player.id !== this.me && this.state?.phase === 'AIMING'
        ? Phaser.Math.Clamp(Math.round(player.chargeLevel ?? 0), 0, 3) : 0
      let shakeX = 0, shakeY = 0
      if (chargeLevel > 0) {
        const amp = chargeLevel === 1 ? 1 : chargeLevel === 2 ? 2 : 2.6
        shakeX = Math.sin(now * .09 + player.number * 1.7) * amp
        shakeY = Math.cos(now * .113 + player.number * 2.3) * amp * .7
      }
      const x = baseX + shakeX, y = baseY + shakeY
      const speed = Math.hypot(player.vx, player.vy)
      const breathPhase = (now / 1800 + player.number * .173) * Math.PI * 2
      const breathing = this.reducedMotion ? 1 : 1 + Math.sin(breathPhase) * .018
      const lean = this.state?.phase === 'MOVING'
        ? Phaser.Math.Clamp(player.vx / 620 * 10, -10, 10)
        : this.dragging && player.id === this.me && this.aim && !this.reducedMotion
          ? Phaser.Math.Clamp((this.aim.x - player.x) / 14, -10, 10) : 0
      const impactAge = now - (this.impactAt.get(player.id) ?? -Infinity)
      let squash = 1
      if (impactAge >= 0 && impactAge < 65) {
        const t = impactAge / 65
        squash = 1 - .1 * (t * (2 - t))
      } else if (impactAge >= 65 && impactAge < 175) {
        const t = Phaser.Math.Clamp((impactAge - 65) / 110, 0, 1)
        squash = .9 + .1 * (t * t * (3 - 2 * t)) + .026 * Math.sin(t * Math.PI) * (1 - t)
      }
      const puff = chargeLevel === 2 ? 1.04 : chargeLevel === 3 ? 1.07 : 1
      const bodyWidth = 48 * scale * breathing * puff * (2 - squash)
      const bodyHeight = 56 * scale * breathing * puff * squash
      if (chargeLevel === 3) {
        const lastSmoke = this.nextSmokeAt.get(player.id) ?? 0
        if (now >= lastSmoke) {
          this.addParticle(
            'smoke', pos.x + (Math.random() - .5) * 10, pos.y - 30,
            (Math.random() - .5) * 16, -55 - Math.random() * 25, now,
            520 + Math.random() * 260, 3.4 + Math.random() * 2.6, Math.random() * 6,
            Math.random() < .35 ? 0xFFD166 : 0xFFFFFF, Math.random() * 10,
          )
          this.nextSmokeAt.set(player.id, now + 90)
        }
      }
      const depth = 8 + pos.y * .001
      view.shadow.setPosition(baseX + shakeX * .3 + 2 * scale, baseY + shakeY * .3 + 19 * scale)
        .setDisplaySize(47 * scale, 16 * scale).setAlpha(.27).setDepth(depth).setVisible(true)
      view.sprite.setPosition(x, y)
        .setDisplaySize(bodyWidth, bodyHeight)
        .setRotation(Phaser.Math.DegToRad(lean))
        .setDepth(depth + .1).setVisible(true)
      const face: PenguinFace = impactAge >= 0 && impactAge < 175 ? 'stunned'
        : (this.dragging && player.id === this.me) || (this.state?.phase === 'MOVING' && speed > 45) ? 'determined'
          : !this.reducedMotion && ((now / 1000 + player.number * 1.37) % 4.2) > 4.02 ? 'blink' : 'open'
      const texture = penguinTextureKey(player.number, face)
      if (view.texture !== texture) {
        view.sprite.setTexture(texture)
        view.texture = texture
      }
      if (view.lastName !== player.name) {
        view.name.setText(player.name)
        view.lastName = player.name
      }
      view.name.setPosition(Math.round(x), Math.round(y + 37 * scale)).setDepth(depth + .3)
        .setScale(Math.min(Math.max(.86, scale), 122 * scale / view.name.width)).setVisible(true)
      if (view.lastBadgeColor !== player.color) this.paintNumberBadge(view, player)
      const leanRad = Phaser.Math.DegToRad(lean)
      const leanCos = Math.cos(leanRad), leanSin = Math.sin(leanRad)
      const badgeX = x + (NUMBER_BADGE_X * leanCos - NUMBER_BADGE_Y * leanSin) * scale
      const badgeY = y + (NUMBER_BADGE_X * leanSin + NUMBER_BADGE_Y * leanCos) * scale
      const badgeScale = Math.max(.86, scale)
      view.numberBadge.setPosition(badgeX, badgeY).setDepth(depth + .38)
        .setScale(badgeScale).setVisible(true)
      view.number.setPosition(badgeX, badgeY).setDepth(depth + .42)
        .setScale(badgeScale).setVisible(true)
      const buff: BuffKind = player.buff ?? 'NONE'
      if (buff !== 'NONE') {
        if (view.lastBuff !== buff) this.paintBuffBadge(view, buff)
        const buffX = x + (-NUMBER_BADGE_X * leanCos - NUMBER_BADGE_Y * leanSin) * scale
        const buffY = y + (-NUMBER_BADGE_X * leanSin + NUMBER_BADGE_Y * leanCos) * scale
        view.buffBadge.setPosition(buffX, buffY).setDepth(depth + .38)
          .setScale(badgeScale * .9).setVisible(true)
        const ringColor = buff === 'HEAVY_FISH' ? 0xFF9B3D : 0x2FD4E8
        this.rink.lineStyle(Math.max(1.5, 2.4 * scale), ringColor, .95)
        this.rink.strokeEllipse(x, y + 20 * scale, 60 * scale, 20 * scale)
        this.rink.lineStyle(Math.max(1, 1 * scale), 0xFFFFFF, .55)
        this.rink.strokeEllipse(x, y + 20 * scale, 54 * scale, 16 * scale)
      } else {
        if (view.lastBuff !== 'NONE') this.paintBuffBadge(view, 'NONE')
        view.buffBadge.setVisible(false)
      }
      const isMe = player.id === this.me
      if (isMe) {
        this.rink.lineStyle(Math.max(2, 2.3 * scale), 0xFFD166, .98)
        this.rink.strokeEllipse(x, y + 20 * scale, 52 * scale, 17 * scale)
        this.rink.lineStyle(Math.max(1, .9 * scale), 0xFFF7D6, .85)
        this.rink.strokeEllipse(x, y + 20 * scale, 46 * scale, 12 * scale)
        this.drawSelfTriangle(x, y, scale)
        const badge = this.selfBadgePosition(player, view, x, y, scale)
        const badgeScale = Math.max(.9, scale)
        const badgeWidth = view.you.width * badgeScale + 16 * scale
        const badgeHeight = view.you.height * badgeScale + 8 * scale
        view.youPlate.clear()
        view.youPlate.fillStyle(0xFFD166, .98)
        view.youPlate.fillRoundedRect(badge.x - badgeWidth / 2, badge.y - badgeHeight / 2, badgeWidth, badgeHeight, 8 * scale)
        view.youPlate.lineStyle(Math.max(1, 1.4 * scale), 0xFFF6D8, .96)
        view.youPlate.strokeRoundedRect(badge.x - badgeWidth / 2, badge.y - badgeHeight / 2, badgeWidth, badgeHeight, 8 * scale)
        view.you.setPosition(badge.x, badge.y).setDepth(depth + .5).setScale(badgeScale).setVisible(true)
        view.youPlate.setDepth(depth + .45).setVisible(true)
      } else {
        view.you.setVisible(false)
        view.youPlate.setVisible(false)
      }
    }
  }

  private getActor(player: Player): ActorView {
    const existing = this.actors.get(player.id)
    if (existing) return existing
    const shadow = this.add.ellipse(0, 0, 44, 14, 0x12334B, .25).setDepth(8)
    shadow.setStrokeStyle(1.2, 0x17425C, .2)
    const sprite = this.add.image(0, 0, penguinTextureKey(player.number, 'open')).setOrigin(.5).setDepth(9)
    sprite.setTint(0xFFFFFF)
    const name = this.add.text(0, 0, player.name, {
      fontFamily: 'system-ui, sans-serif', fontSize: '14px', fontStyle: '800',
      color: '#173451', stroke: '#F4FEFF', strokeThickness: 4,
      align: 'center',
    }).setOrigin(.5).setDepth(9)
    const number = this.add.text(0, 0, `${player.number}`, {
      fontFamily: 'system-ui, sans-serif', fontSize: '12px', fontStyle: '900',
      color: '#17334D',
    }).setOrigin(.5).setDepth(10)
    const numberBadge = this.add.graphics().setDepth(9.8)
    const buffBadge = this.add.graphics().setDepth(9.8)
    const you = this.add.text(0, 0, 'BẠN', {
      fontFamily: 'system-ui, sans-serif', fontSize: '12px', fontStyle: '900',
      color: '#173451', padding: { x: 1, y: 0 },
    }).setOrigin(.5).setDepth(11)
    const youPlate = this.add.graphics().setDepth(10.9)
    const actor: ActorView = {
      sprite, shadow, number, numberBadge, buffBadge, name, you, youPlate,
      texture: penguinTextureKey(player.number, 'open'), lastName: player.name, lastBadgeColor: '', lastBuff: '',
    }
    this.paintNumberBadge(actor, player)
    this.actors.set(player.id, actor)
    return actor
  }

  // Circular jersey badge: dark outer ring, white ring, then the player's colour.
  // Repainted only when the colour changes; per frame we only move/scale it.
  private paintNumberBadge(view: ActorView, player: Player): void {
    const g = view.numberBadge
    g.clear()
    g.fillStyle(0x12334B, 1)
    g.fillCircle(0, 0, NUMBER_BADGE_RADIUS)
    g.fillStyle(0xFFFFFF, 1)
    g.fillCircle(0, 0, NUMBER_BADGE_RADIUS * .86)
    g.fillStyle(this.hexColor(player.color), 1)
    g.fillCircle(0, 0, NUMBER_BADGE_RADIUS * .74)
    view.lastBadgeColor = player.color
  }

  // Tiny glyph badge opposite the number badge: fish silhouette or cleats shoe.
  // Repainted only when the buff changes; NONE clears it.
  private paintBuffBadge(view: ActorView, buff: BuffKind): void {
    const g = view.buffBadge
    g.clear()
    view.lastBuff = buff
    if (buff === 'NONE') return
    const r = 8.5
    g.fillStyle(0x12334B, 1)
    g.fillCircle(0, 0, r)
    g.fillStyle(0xFFFFFF, 1)
    g.fillCircle(0, 0, r * .86)
    g.fillStyle(buff === 'HEAVY_FISH' ? 0xFFC84D : 0x4FD8EC, 1)
    g.fillCircle(0, 0, r * .74)
    if (buff === 'HEAVY_FISH') {
      g.fillStyle(0xB85A14, 1)
      g.fillTriangle(-4.6, 0, -2, -2.8, -2, 2.8)
      g.fillStyle(0xE86A1E, 1)
      g.fillEllipse(.6, 0, 8.4, 4.6)
      g.fillStyle(0xFFFFFF, 1)
      g.fillCircle(3, -.8, 1)
      g.fillStyle(0x17334D, 1)
      g.fillCircle(3.2, -.8, .55)
    } else {
      g.fillStyle(0x0E6E82, 1)
      g.fillRect(-4, -3.4, 3.2, 5.4)
      g.fillTriangle(-.8, 1, 4.8, 1.8, -.8, -.8)
      g.fillStyle(0x17334D, 1)
      g.fillRect(-4.4, 1.8, 9.4, 1.2)
      for (const sx of [-3.4, -.6, 2.2]) g.fillTriangle(sx, 3, sx + 1.3, 3, sx + .65, 4.8)
    }
  }

  private hexColor(value: string): number {
    const hex = value?.trim().replace(/^#/, '') ?? ''
    return /^[0-9a-fA-F]{6}$/.test(hex) ? parseInt(hex, 16) : 0xFFD166
  }

  private drawSelfTriangle(x: number, y: number, scale: number): void {
    const g = this.selfMarker
    g.fillStyle(0x17324E, .78)
    g.fillTriangle(x, y - 24 * scale, x - 9 * scale, y - 41 * scale, x + 9 * scale, y - 41 * scale)
    g.fillStyle(0xFFD166, 1)
    g.fillTriangle(x, y - 27 * scale, x - 6.2 * scale, y - 39 * scale, x + 6.2 * scale, y - 39 * scale)
  }

  private lastYouBadge: AimPoint | null = null

  private selfBadgePosition(player: Player, view: ActorView, x: number, y: number, scale: number): AimPoint {
    const badgeScale = Math.max(.9, scale)
    const badgeW = view.you.width * badgeScale + 16 * scale
    const badgeH = view.you.height * badgeScale + 8 * scale
    const width = this.scale.width, height = this.scale.height
    const currentAim = this.aim
    // No aim locked in yet: park the badge above the triangle with a clear gap.
    if (!currentAim) {
      const parked = {
        x: Phaser.Math.Clamp(x, badgeW / 2 + 6, Math.max(badgeW / 2 + 6, width - badgeW / 2 - 6)),
        y: Phaser.Math.Clamp(y - 62 * scale, badgeH / 2 + 6, Math.max(badgeH / 2 + 6, height - badgeH / 2 - 6)),
      }
      this.lastYouBadge = parked
      return parked
    }
    // Aim geometry in screen space, mirroring drawAim so penalties match what is drawn.
    const dx = this.dragging ? currentAim.x - player.x : currentAim.x
    const dy = this.dragging ? currentAim.y - player.y : currentAim.y
    const length = Math.hypot(dx, dy)
    const ux = length > .001 ? dx / length : 0
    const uy = length > .001 ? dy / length : -1
    const power = this.dragging ? Math.min(1, length / 140) : (currentAim.power ?? 0)
    const drawnLength = Math.max(8, power * 140)
    const tipX = x + ux * (22 + drawnLength) * scale
    const tipY = y + uy * (22 + drawnLength) * scale
    const labelScale = Math.max(.9, scale)
    const pillW = Math.max(36 * scale, this.aimLabel.width * labelScale + 18 * scale)
    const pillH = Math.max(22 * scale, this.aimLabel.height * labelScale + 10 * scale)
    const gap = 32 * scale
    const pillX = Phaser.Math.Clamp(tipX + ux * gap, pillW / 2 + 8, Math.max(pillW / 2 + 8, width - pillW / 2 - 8))
    const pillY = Phaser.Math.Clamp(tipY + uy * gap, pillH / 2 + 10, Math.max(pillH / 2 + 10, height - pillH / 2 - 10))
    const pad = 5 * scale
    type Rect = { l: number; t: number; r: number; b: number }
    const rect = (cx: number, cy: number, w: number, h: number): Rect => ({ l: cx - w / 2 - pad, t: cy - h / 2 - pad, r: cx + w / 2 + pad, b: cy + h / 2 + pad })
    const overlapPenalty = (a: Rect, b: Rect): number => {
      const ow = Math.min(a.r, b.r) - Math.max(a.l, b.l)
      const oh = Math.min(a.b, b.b) - Math.max(a.t, b.t)
      return ow > 0 && oh > 0 ? (ow * oh) / Math.max(1, scale * scale) : 0
    }
    const nameScaleFor = (nameView: Phaser.GameObjects.Text): number =>
      nameView.width > 0 ? Math.min(Math.max(.86, scale), 122 * scale / nameView.width) : Math.max(.86, scale)
    const obstacles: { rect: Rect; weight: number }[] = [
      // Own sprite (48x56 world units), gold foot ring and the marker triangle.
      { rect: rect(x, y, 48 * scale, 56 * scale), weight: 30 },
      { rect: rect(x, y + 20 * scale, 52 * scale, 17 * scale), weight: 30 },
      { rect: { l: x - 9 * scale - pad, t: y - 41 * scale - pad, r: x + 9 * scale + pad, b: y - 24 * scale + pad }, weight: 30 },
      // Own circular number badge on the upper-right shoulder — the BẠN badge must never cover it.
      { rect: rect(x + NUMBER_BADGE_X * scale, y + NUMBER_BADGE_Y * scale, NUMBER_BADGE_RADIUS * 2 * Math.max(.86, scale), NUMBER_BADGE_RADIUS * 2 * Math.max(.86, scale)), weight: 40 },
      // Own name label — the badge must never cover it.
      { rect: rect(x, y + 37 * scale, view.name.width * nameScaleFor(view.name), 22 * scale), weight: 40 },
      // Power pill.
      { rect: rect(pillX, pillY, pillW, pillH), weight: 30 },
    ]
    // Own buff glyph badge on the upper-left shoulder (opposite the number badge).
    if ((player.buff ?? 'NONE') !== 'NONE') {
      const buffD = 17 * Math.max(.86, scale)
      obstacles.push({ rect: rect(x - NUMBER_BADGE_X * scale, y + NUMBER_BADGE_Y * scale, buffD, buffD), weight: 40 })
    }
    const now = performance.now()
    for (const other of this.state?.players ?? []) {
      if (!other.alive || other.id === player.id) continue
      const motion = this.motions.get(other.id)
      const pos = motion ? this.sample(motion, now) : { x: other.x, y: other.y }
      const ox = width / 2 + pos.x * scale, oy = height / 2 + pos.y * scale
      obstacles.push({ rect: rect(ox, oy, 48 * scale, 56 * scale), weight: 22 })
      obstacles.push({ rect: rect(ox, oy + 20 * scale, 52 * scale, 17 * scale), weight: 22 })
      const otherView = this.actors.get(other.id)
      const nameW = otherView ? otherView.name.width * nameScaleFor(otherView.name) : Math.max(50 * scale, other.name.length * 8 * scale)
      obstacles.push({ rect: rect(ox, oy + 37 * scale, nameW, 22 * scale), weight: 26 })
    }
    // 8 compass directions on two rings, far enough out to clear sprite, triangle and name.
    const dirs = [
      { x: 0, y: -1 }, { x: .7071, y: -.7071 }, { x: 1, y: 0 }, { x: .7071, y: .7071 },
      { x: 0, y: 1 }, { x: -.7071, y: .7071 }, { x: -1, y: 0 }, { x: -.7071, y: -.7071 },
    ]
    const radii = [66, 82]
    let best = { x, y: y - 62 * scale }
    let bestScore = -Infinity
    for (const radiusUnits of radii) {
      for (const dir of dirs) {
        const cx = x + dir.x * radiusUnits * scale
        const cy = y + dir.y * radiusUnits * scale
        const badge = rect(cx, cy, badgeW, badgeH)
        let score = 1000 - radiusUnits * 1.5
        // Viewport: heavy penalty for leaving the screen, small reward for margin.
        const margin = Math.min(badge.l, badge.t, width - badge.r, height - badge.b)
        if (margin < 0) score += margin * 30
        else score += Math.min(margin, 40 * scale) * .15
        for (const obstacle of obstacles) {
          score -= overlapPenalty(badge, obstacle.rect) * obstacle.weight
        }
        // Aim ray: distance from badge centre to the bird→tip segment.
        const segX = tipX - x, segY = tipY - y
        const segLenSq = segX * segX + segY * segY
        const tSeg = segLenSq > 0 ? Phaser.Math.Clamp(((cx - x) * segX + (cy - y) * segY) / segLenSq, 0, 1) : 0
        const closestX = x + segX * tSeg, closestY = y + segY * tSeg
        const rayDist = Math.hypot(cx - closestX, cy - closestY)
        const rayClear = Math.hypot(badgeW, badgeH) / 2 + 14 * scale
        if (rayDist < rayClear) score -= (rayClear - rayDist) * 12
        // Tiny preference for staying put from frame to frame (no flickering between sides).
        if (this.lastYouBadge && Math.hypot(cx - this.lastYouBadge.x, cy - this.lastYouBadge.y) < 8 * scale) score += 6
        if (score > bestScore) { bestScore = score; best = { x: cx, y: cy } }
      }
    }
    const chosen = {
      x: Phaser.Math.Clamp(best.x, badgeW / 2 + 6, Math.max(badgeW / 2 + 6, width - badgeW / 2 - 6)),
      y: Phaser.Math.Clamp(best.y, badgeH / 2 + 6, Math.max(badgeH / 2 + 6, height - badgeH / 2 - 6)),
    }
    this.lastYouBadge = chosen
    return chosen
  }

  private sample(motion: Motion, now: number): AimPoint {
    const t = Phaser.Math.Clamp((now - motion.changedAt) / 80, 0, 1)
    return {
      x: motion.fromX + (motion.toX - motion.fromX) * t,
      y: motion.fromY + (motion.toY - motion.fromY) * t,
    }
  }

  private drawAim(cx: number, cy: number, scale: number): void {
    const player = this.state?.players.find(item => item.id === this.me)
    const retained = this.aim
    const visible = player && player.alive && this.state?.phase === 'AIMING' && retained && (this.dragging || retained.power !== undefined)
    this.aimLayer.clear()
    this.aimPill.clear()
    this.aimLabel.setVisible(false)
    if (!visible || !player || !retained) return
    const dx = this.dragging ? retained.x - player.x : retained.x
    const dy = this.dragging ? retained.y - player.y : retained.y
    const length = Math.hypot(dx, dy)
    if (!length) return
    const power = this.dragging ? Math.min(1, length / 140) : (retained.power ?? 0)
    const ux = dx / length, uy = dy / length
    const startDistance = 22
    const drawnLength = Math.max(8, power * 140)
    const startX = cx + (player.x + ux * startDistance) * scale
    const startY = cy + (player.y + uy * startDistance) * scale
    const endX = cx + (player.x + ux * (startDistance + drawnLength)) * scale
    const endY = cy + (player.y + uy * (startDistance + drawnLength)) * scale
    const g = this.aimLayer
    const opacity = this.dragging ? 1 : .65
    const dots = Math.max(0, Math.ceil((drawnLength - 22) / 13))
    for (let i = 0; i < dots; i++) {
      const t = (i + .15) / dots * (drawnLength - 22) / drawnLength
      const x = startX + (endX - startX) * t, y = startY + (endY - startY) * t
      const r = (2.4 + t * 2.2) * scale
      g.fillStyle(0xFFFFFF, .9 * opacity); g.fillCircle(x, y, r + Math.max(1.3, 1.4 * scale))
      g.fillStyle(0x17425C, opacity); g.fillCircle(x, y, r)
      g.fillStyle(0xFFFFFF, .85 * opacity); g.fillCircle(x - r * .24, y - r * .28, Math.max(1, r * .28))
    }
    const headX = endX, headY = endY
    const headLength = 17 * scale, halfWidth = 12 * scale
    g.fillStyle(0x17324E, .78 * opacity)
    g.fillTriangle(
      headX + ux * 2 * scale, headY + uy * 2 * scale,
      headX - ux * headLength - uy * halfWidth, headY - uy * headLength + ux * halfWidth,
      headX - ux * headLength + uy * halfWidth, headY - uy * headLength - ux * halfWidth,
    )
    g.fillStyle(0xFFD166, opacity)
    g.fillTriangle(
      headX, headY,
      headX - ux * headLength + uy * halfWidth * .74, headY - uy * headLength - ux * halfWidth * .74,
      headX - ux * headLength - uy * halfWidth * .74, headY - uy * headLength + ux * halfWidth * .74,
    )
    const text = `${Math.round(power * 100)}%${this.acknowledged ? '  ✓' : ''}`
    if (this.aimLabel.text !== text) this.aimLabel.setText(text)
    const labelScale = Math.max(.9, scale)
    const pillWidth = this.aimLabel.width * labelScale + 18 * scale
    const pillHeight = this.aimLabel.height * labelScale + 10 * scale
    const gap = headLength + 15 * scale
    const px = -uy, py = ux
    const candidates = this.aimLabelCandidates
    candidates[0].x = endX + ux * gap; candidates[0].y = endY + uy * gap
    candidates[1].x = endX + px * gap; candidates[1].y = endY + py * gap
    candidates[2].x = endX - px * gap; candidates[2].y = endY - py * gap
    candidates[3].x = endX - ux * gap; candidates[3].y = endY - uy * gap
    candidates[4].x = endX + px * gap * 1.65; candidates[4].y = endY + py * gap * 1.65
    candidates[5].x = endX - px * gap * 1.65; candidates[5].y = endY - py * gap * 1.65
    let labelX = Phaser.Math.Clamp(candidates[0].x, pillWidth / 2 + 8, this.scale.width - pillWidth / 2 - 8)
    let labelY = Phaser.Math.Clamp(candidates[0].y, pillHeight / 2 + 10, this.scale.height - pillHeight / 2 - 10)
    let bestScore = -Infinity
    for (const candidate of candidates) {
      const candidateX = Phaser.Math.Clamp(candidate.x, pillWidth / 2 + 8, this.scale.width - pillWidth / 2 - 8)
      const candidateY = Phaser.Math.Clamp(candidate.y, pillHeight / 2 + 10, this.scale.height - pillHeight / 2 - 10)
      let score = Math.min(candidateX, this.scale.width - candidateX, candidateY, this.scale.height - candidateY)
      for (const other of this.state?.players ?? []) {
        if (!other.alive) continue
        const motion = this.motions.get(other.id)
        const position = motion ? this.sample(motion, performance.now()) : { x: other.x, y: other.y }
        const ox = cx + position.x * scale, oy = cy + position.y * scale
        const bodyGap = Math.hypot(
          Math.max(0, Math.abs(candidateX - ox) - pillWidth / 2),
          Math.max(0, Math.abs(candidateY - oy) - pillHeight / 2),
        ) - 31 * scale
        const nameGap = Math.hypot(
          Math.max(0, Math.abs(candidateX - ox) - pillWidth / 2 - 55 * scale),
          Math.max(0, Math.abs(candidateY - (oy + 37 * scale)) - pillHeight / 2),
        ) - 16 * scale
        score = Math.min(score, bodyGap, nameGap)
      }
      if (score > bestScore) { bestScore = score; labelX = candidateX; labelY = candidateY }
    }
    this.aimLabel
      .setPosition(labelX, labelY)
      .setScale(labelScale)
      .setAlpha(opacity)
      .setVisible(true)
    const pillX = labelX - pillWidth / 2, pillY = labelY - pillHeight / 2
    this.aimPill.fillStyle(0x17324E, .9 * opacity)
    this.aimPill.fillRoundedRect(pillX - 1.5 * scale, pillY - 1.5 * scale, pillWidth + 3 * scale, pillHeight + 3 * scale, 11 * scale)
    this.aimPill.fillStyle(this.acknowledged ? 0xB8EACA : 0xFFD166, opacity)
    this.aimPill.fillRoundedRect(pillX, pillY, pillWidth, pillHeight, 9 * scale)
  }

}
