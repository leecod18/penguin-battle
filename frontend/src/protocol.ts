export type Phase = 'LOBBY' | 'AIMING' | 'MOVING' | 'RESOLVING' | 'FINISHED'
export type BuffKind = 'NONE' | 'HEAVY_FISH' | 'ICE_CLEATS'
export type CrateKind = 'HEAVY_FISH' | 'ICE_CLEATS' | 'SNOW_BOMB'
export interface Crate {
  id: string | number; kind: CrateKind; x: number; y: number; radius: number
}
export interface BlackIce { x: number; y: number; radius: number }
export interface WindState { dx: number; dy: number; strength: number }
export interface Player {
  id: string; name: string; color: string; number: number; connected: boolean
  alive: boolean; x: number; y: number; vx: number; vy: number
  // Series standings; optional so older servers that omit them still parse (callers default to 0).
  wins?: number; draws?: number
  // v3 gameplay; optional for older servers (callers default to 0 / "NONE").
  chargeLevel?: number; buff?: BuffKind
}
export interface RoomState {
  type: 'STATE'; seq: number; serverTime: number; code: string; hostId: string
  matchId: string | null; phase: Phase; round: number; deadline: number; radius: number
  players: Player[]; winnerId: string | null; draw: boolean
  // Series progress; optional for the same reason (callers default to 0 / 13).
  matchesPlayed?: number; seriesLength?: number
  // v3 arena hazards; optional/absent on older servers (callers default to none).
  crates?: Crate[]; blackIce?: BlackIce | null; wind?: WindState | null
}
export interface Effect { type: 'EFFECT'; seq: number; kind: string; x: number; y: number; intensity: number }
export type ServerMessage = RoomState | Effect | { type: 'WELCOME'; code: string; playerId: string; resumeToken: string }
  | { type: 'ACK'; requestId: string; message?: string } | { type: 'ERROR'; requestId?: string; errorCode?: string; message: string }
export interface Command { type: string; requestId: string; [key: string]: unknown }

export class GameTransport {
  socket: WebSocket | null = null
  onMessage: ((message: ServerMessage) => void) | null = null
  onStatus: ((status: 'connecting' | 'open' | 'closed') => void) | null = null
  onExpired: (() => void) | null = null
  private retries = [1000, 2000, 4000]
  private retryIndex = 0
  private deliberate = false
  private startedAt = 0
  private retryTimer: number | undefined
  private tokenKey = ''
  private code = ''
  private welcomed = false
  private queued: string[] = []
  private resumeRequestId = ''

  connect(code = ''): void {
    this.deliberate = false
    this.startedAt = Date.now()
    this.retryIndex = 0
    this.code = code
    this.tokenKey = code ? `penguin-battle:${code}` : ''
    this.open()
  }

  private open(): void {
    if (this.deliberate) return
    this.onStatus?.('connecting')
    const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const ws = new WebSocket(`${scheme}//${location.host}/ws`)
    this.socket = ws
    ws.onopen = () => {
      if (this.socket !== ws) return
      this.onStatus?.('open')
      if (this.code && this.tokenKey) {
        const token = sessionStorage.getItem(this.tokenKey)
        if (token) {
          this.resumeRequestId = this.sendNow(ws, 'RESUME', { code: this.code, resumeToken: token })
          this.queued = []
          return
        }
      }
      for (const frame of this.queued.splice(0)) ws.send(frame)
    }
    ws.onmessage = (event: MessageEvent<string>) => {
      if (this.socket !== ws) return
      try {
        const message = JSON.parse(event.data) as ServerMessage
        if (message.type === 'ERROR' && message.requestId === this.resumeRequestId) {
          if (this.tokenKey) sessionStorage.removeItem(this.tokenKey)
          this.code = ''
          this.tokenKey = ''
          this.resumeRequestId = ''
          this.welcomed = false
          this.onExpired?.()
        }
        if (message.type === 'WELCOME') {
          this.code = message.code
          this.tokenKey = `penguin-battle:${message.code}`
          sessionStorage.setItem(this.tokenKey, message.resumeToken)
          this.retryIndex = 0
          this.welcomed = true
        }
        this.onMessage?.(message)
      } catch { /* Ignore malformed frames; the server owns protocol validation. */ }
    }
    ws.onclose = () => {
      if (this.socket !== ws || this.deliberate) return
      this.onStatus?.('closed')
      if (this.welcomed) {
        this.startedAt = Date.now()
        this.retryIndex = 0
        this.welcomed = false
      }
      if (Date.now() - this.startedAt < 15000 && this.retryIndex < this.retries.length) {
        const delay = this.retries[this.retryIndex++]
        this.retryTimer = window.setTimeout(() => this.open(), delay)
      }
    }
    ws.onerror = () => ws.close()
  }

  send(type: string, payload: Record<string, unknown> = {}): string {
    if (this.socket?.readyState === WebSocket.OPEN) return this.sendNow(this.socket, type, payload)
    const requestId = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
    if (type === 'CREATE' || type === 'JOIN') this.queued.push(JSON.stringify({ type, requestId, ...payload }))
    return requestId
  }

  private sendNow(ws: WebSocket, type: string, payload: Record<string, unknown>): string {
    const requestId = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
    ws.send(JSON.stringify({ type, requestId, ...payload }))
    return requestId
  }

  leave(): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.send('LEAVE')
    if (this.tokenKey) sessionStorage.removeItem(this.tokenKey)
    this.code = ''
    this.tokenKey = ''
    this.welcomed = false
    this.queued = []
  }

  hasResumeToken(code: string): boolean {
    return Boolean(sessionStorage.getItem(`penguin-battle:${code}`))
  }

  stop(): void {
    this.deliberate = true
    if (this.retryTimer !== undefined) window.clearTimeout(this.retryTimer)
    this.socket?.close()
  }
}
