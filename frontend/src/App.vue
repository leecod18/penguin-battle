<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Phaser from 'phaser'
import { ArenaScene } from './arena'
import { iceUrl, penguin } from './art'
import { GameTransport, type RoomState, type ServerMessage } from './protocol'

const name = ref('')
const roomCode = ref('')
const state = ref<RoomState | null>(null)
const playerId = ref('')
const connection = ref<'connecting' | 'open' | 'closed'>('connecting')
const error = ref('')
const copied = ref(false)
const copyHint = ref('')
const acknowledged = ref(false)
const sendingAim = ref(false)
const now = ref(Date.now())
const serverOffset = ref(0)
const latestAimRequestId = ref('')
const arenaRoot = ref<HTMLElement | null>(null)
let game: Phaser.Game | null = null
let arenaResizeObserver: ResizeObserver | null = null
let timer: number | undefined
const transport = new GameTransport()

const self = computed(() => state.value?.players.find(p => p.id === playerId.value))
const isHost = computed(() => state.value?.hostId === playerId.value)
const online = computed(() => connection.value === 'open')
const remaining = computed(() => Math.max(0, Math.ceil(((state.value?.deadline ?? now.value + serverOffset.value) - (now.value + serverOffset.value)) / 1000)))
const aliveCount = computed(() => state.value?.players.filter(p => p.alive).length ?? 0)
const matchesPlayed = computed(() => state.value?.matchesPlayed ?? 0)
const seriesLength = computed(() => state.value?.seriesLength ?? 13)
const seriesComplete = computed(() => matchesPlayed.value >= seriesLength.value)
// Standings are a view of server totals: wins, then draws, then jersey number.
const standings = computed(() => [...(state.value?.players ?? [])].sort((a, b) =>
  ((b.wins ?? 0) - (a.wins ?? 0)) || ((b.draws ?? 0) - (a.draws ?? 0)) || (a.number - b.number)))
const seriesLeader = computed(() => standings.value[0] ?? null)
const joinUrl = computed(() => `${location.origin}/room/${state.value?.code ?? roomCode.value}`)
const errorText = computed(() => {
  const raw = error.value
  if (/NAME|name.*taken|duplicate/i.test(raw)) return 'Tên này đã có trong phòng. Chọn tên khác nhé.'
  if (/FULL/i.test(raw)) return 'Phòng đã đủ 8 người.'
  if (/NOT_FOUND|invalid.*room|room.*not/i.test(raw)) return 'Không tìm thấy phòng này. Kiểm tra lại mã nhé.'
  if (/PHASE|playing/i.test(raw)) return 'Ván đang diễn ra, hãy chờ chủ phòng chơi lại.'
  return raw
})
function onMessage(message: ServerMessage): void {
  if (message.type === 'WELCOME') {
    playerId.value = message.playerId; roomCode.value = message.code; error.value = ''
    history.replaceState(null, '', `/room/${message.code}`)
    return
  }
  if (message.type === 'STATE') {
    const previous = state.value
    if (!previous || previous.matchId !== message.matchId || previous.round !== message.round || previous.phase !== message.phase) {
      latestAimRequestId.value = ''
      acknowledged.value = false
      sendingAim.value = false
    }
    serverOffset.value = message.serverTime - Date.now()
    state.value = message
    roomCode.value = message.code
    if (game) (game.scene.getScene('arena') as ArenaScene).setState(message)
    return
  }
  if (message.type === 'EFFECT') {
    if (game) (game.scene.getScene('arena') as ArenaScene).addEffect(message)
    return
  }
  if (message.type === 'ACK') {
    if (message.requestId === latestAimRequestId.value) {
      sendingAim.value = false
      acknowledged.value = true
      if (game) (game.scene.getScene('arena') as ArenaScene).setAcknowledged(true)
    }
    return
  }
  if (message.type === 'ERROR') {
    error.value = message.message
    if (!message.requestId || message.requestId === latestAimRequestId.value) sendingAim.value = false
  }
}
transport.onMessage = onMessage
transport.onStatus = status => { connection.value = status }
transport.onExpired = () => {
  state.value = null
  playerId.value = ''
  error.value = 'Phòng hoặc chỗ giữ của bạn đã hết hạn. Bạn có thể tạo phòng mới hoặc nhập mã để vào lại.'
  history.replaceState(null, '', '/')
}

function validName(): string | null {
  const value = name.value.trim().normalize('NFC')
  if (!value || [...value].length > 16) { error.value = 'Tên cần từ 1 đến 16 ký tự.'; return null }
  return value
}
function createRoom(): void {
  const clean = validName(); if (!clean) return
  error.value = ''; name.value = clean; transport.send('CREATE', { name: clean })
}
function joinRoom(): void {
  const clean = validName(); if (!clean) return
  const code = roomCode.value.trim().toUpperCase()
  if (!/^[A-Z0-9]{6}$/.test(code)) { error.value = 'Mã phòng gồm 6 chữ hoặc số.'; return }
  error.value = ''; name.value = clean; roomCode.value = code
  transport.send('JOIN', { code, name: clean })
}
function command(type: string): void { error.value = ''; acknowledged.value = false; sendingAim.value = false; transport.send(type) }
function leaveRoom(): void {
  transport.leave()
  state.value = null
  playerId.value = ''
  latestAimRequestId.value = ''
  acknowledged.value = false
  sendingAim.value = false
  error.value = ''
  roomCode.value = ''
  history.replaceState(null, '', '/')
}
function aim(dx: number, dy: number, power: number): void {
  const current = state.value
  if (!current || !online.value) return
  acknowledged.value = false
  sendingAim.value = true
  if (game) (game.scene.getScene('arena') as ArenaScene).setAcknowledged(false)
  latestAimRequestId.value = transport.send('AIM', { matchId: current.matchId, round: current.round, dx, dy, power })
}
function standStill(): void {
  const current = state.value
  if (!current || !online.value) return
  acknowledged.value = false
  sendingAim.value = true
  if (game) (game.scene.getScene('arena') as ArenaScene).clearAim()
  latestAimRequestId.value = transport.send('AIM', { matchId: current.matchId, round: current.round, dx: 0, dy: 0, power: 0 })
}
async function copyInvite(): Promise<void> {
  copied.value = false
  copyHint.value = ''
  try { await navigator.clipboard.writeText(joinUrl.value); copied.value = true }
  catch {
    copyHint.value = 'Link đã được chọn. Nhấn Ctrl+C (hoặc Cmd+C) để sao chép.'
    await nextTick()
    const input = document.querySelector<HTMLInputElement>('#invite-link')
    input?.focus(); input?.select()
  }
}
function mountArena(): void {
  if (!arenaRoot.value || game) return
  const scene = new ArenaScene()
  game = new Phaser.Game({
    type: Phaser.CANVAS, parent: arenaRoot.value, transparent: true,
    // ResizeObserver owns the backing store; RESIZE would reapply cached parent bounds.
    scale: { mode: Phaser.Scale.NONE, width: arenaRoot.value.clientWidth, height: arenaRoot.value.clientHeight },
    render: { antialias: true, pixelArt: false, roundPixels: false },
    scene: [scene],
  })
  scene.configure(playerId.value, { aim, stop: standStill })
  if (state.value) scene.setState(state.value)
  arenaResizeObserver?.disconnect()
  arenaResizeObserver = new ResizeObserver(entries => {
    const rect = entries[0]?.contentRect
    if (rect && game && rect.width > 0 && rect.height > 0) {
      game.scale.resize(Math.round(rect.width), Math.round(rect.height))
    }
  })
  arenaResizeObserver.observe(arenaRoot.value)
}
watch(() => state.value?.phase, async phase => {
  if (!phase || phase === 'LOBBY') {
    arenaResizeObserver?.disconnect()
    arenaResizeObserver = null
    game?.destroy(true)
    game = null
    return
  }
  if (phase === 'AIMING' || phase === 'MOVING' || phase === 'RESOLVING' || phase === 'FINISHED') {
    await nextTick()
    mountArena()
  }
})
onMounted(() => {
  const match = location.pathname.match(/^\/room\/([A-Za-z0-9]{6})\/?$/)
  if (match) roomCode.value = match[1].toUpperCase()
  timer = window.setInterval(() => { now.value = Date.now() }, 100)
  transport.connect(match?.[1].toUpperCase() ?? '')
})
onBeforeUnmount(() => {
  if (timer !== undefined) window.clearInterval(timer)
  arenaResizeObserver?.disconnect()
  arenaResizeObserver = null
  transport.stop()
  game?.destroy(true)
})
</script>

<template>
  <main class="app-shell" :class="{ 'in-game': state && state.phase !== 'LOBBY' }">
    <header class="topbar">
      <a class="brand" href="/" aria-label="Penguin Battle, về trang đầu">
        <span class="brand-badge"><img :src="penguin(1)" alt=""></span>
        <span class="brand-name">PENGUIN <b>BATTLE</b></span>
      </a>
      <div class="top-note"><span class="live-dot" :class="connection"></span>{{ connection === 'open' ? 'SÂN BĂNG ĐANG MỞ' : connection === 'connecting' ? 'ĐANG KẾT NỐI' : 'ĐANG THỬ KẾT NỐI LẠI' }}</div>
    </header>

    <section v-if="!state" class="landing">
      <div class="hero-copy">
        <div class="eyebrow"><i></i> MỘT TRẬN TRƯỢT BĂNG, CẢ ĐÀN CƯỜI</div>
        <p class="hero-description">Canh lực, né cú húc — người cuối cùng còn trên băng sẽ thắng.</p>
        <div class="join-card">
          <div class="form-intro"><span class="form-stamp">✦</span><div><b>Vào sân nào!</b><small>Chọn tên gọi trước khi trượt.</small></div></div>
          <label for="player-name">TÊN CỦA BẠN</label>
          <input id="player-name" v-model="name" maxlength="32" autocomplete="nickname" placeholder="Ví dụ: Bông Tuyết" @keydown.enter="createRoom">
          <button class="primary-button" :disabled="!online" @click="createRoom"><span>{{ online ? 'Tạo phòng' : 'Đang kết nối…' }}</span><b>↗</b></button>
          <div class="divider"><span></span> HOẶC VÀO PHÒNG CÓ SẴN <span></span></div>
          <div class="join-row">
            <input v-model="roomCode" aria-label="Mã phòng" placeholder="MÃ PHÒNG" maxlength="6" @input="roomCode = roomCode.toUpperCase()" @keydown.enter="joinRoom">
            <button class="secondary-button" :disabled="!online" @click="joinRoom">Vào phòng <b>→</b></button>
          </div>
          <p v-if="errorText" class="error-message" role="alert">{{ errorText }}</p>
          <div class="card-foot"><span>2–8 NGƯỜI</span><span>KHÔNG CẦN TÀI KHOẢN</span><span>~3 PHÚT / VÁN</span></div>
        </div>
      </div>
      <div class="hero-scene" aria-label="Chim cánh cụt trượt trên tảng băng">
        <h1 class="hero-wordmark scene-wordmark"><span>PENGUIN</span><span>BATTLE<span class="wordmark-snow">✦</span></span></h1>
        <span class="hero-sun"></span><span class="hero-star star-a">✦</span><span class="hero-star star-b">✧</span>
        <svg class="hero-trail" viewBox="0 0 640 420" aria-hidden="true"><defs><linearGradient id="trail" x1="0" x2="1"><stop stop-color="#e8ffff" stop-opacity=".18"/><stop offset=".4" stop-color="#f4ffff" stop-opacity=".98"/><stop offset="1" stop-color="#a7f6ee" stop-opacity=".16"/></linearGradient></defs><path d="M5 317C86 232 112 167 190 183c75 15 82 120 156 104 82-18 82-166 165-156 52 6 69 75 123 67" fill="none" stroke="url(#trail)" stroke-width="7" stroke-linecap="round"/><path d="M34 347c73-70 98-119 171-110 47 6 62 56 100 51 54-6 87-113 142-122 39-6 64 33 85 45" fill="none" stroke="#e1ffff" stroke-opacity=".65" stroke-width="3" stroke-linecap="round"/></svg>
        <div class="hero-ice"><img :src="iceUrl" alt=""><span class="ice-glint glint-one"></span><span class="ice-glint glint-two"></span></div>
        <img class="hero-penguin" :src="penguin(1)" alt="Chim cánh cụt khăn đỏ đang trượt">
        <span class="hero-flake flake-one">✳</span><span class="hero-flake flake-two">✧</span><span class="hero-flake flake-three">✳</span>
      </div>
    </section>

    <section v-else-if="state.phase === 'LOBBY'" class="lobby">
      <div class="lobby-heading"><div class="eyebrow"><i></i> ĐANG TẬP HỢP</div><button class="leave-button lobby-leave" @click="leaveRoom">Rời phòng <span>↗</span></button></div>
      <div class="lobby-disk">
        <img class="lobby-ice" :src="iceUrl" alt="">
        <div class="lobby-roomline">
          <div class="lobby-roomcode"><span>MÃ PHÒNG</span><b>{{ state.code }}</b></div>
          <button class="copy-button" @click="copyInvite"><span>{{ copied ? '✓' : '↗' }}</span>{{ copied ? 'ĐÃ CHÉP LINK' : 'SAO CHÉP LINK MỜI' }}</button>
          <input id="invite-link" class="invite-link" :class="{ 'invite-visible': copyHint }" readonly :value="joinUrl" aria-label="Link mời có thể chọn để sao chép">
          <p v-if="copyHint" class="copy-hint">{{ copyHint }}</p>
        </div>
        <div class="lobby-players" :style="{ gridTemplateColumns: `repeat(${Math.min(4,state.players.length)},minmax(0,1fr))` }">
          <div class="lobby-penguin" v-for="player in state.players" :key="player.id" :class="{ 'is-host': player.id === state.hostId }">
            <span class="contact-shadow"></span>
            <svg v-if="player.id === state.hostId" class="host-crown" viewBox="0 0 32 24" aria-label="Chủ phòng"><path d="M3 18 1 5l8 6 7-10 7 10 8-6-2 13z" fill="#FFD166" stroke="#B87827" stroke-width="1.6" stroke-linejoin="round"/><path d="M4 21h24" stroke="#B87827" stroke-width="2" stroke-linecap="round"/></svg>
            <img :src="penguin(player.number)" alt="">
            <span class="shirt-number">#{{ String(player.number).padStart(2, '0') }}</span>
            <b class="penguin-name">{{ player.name }}</b>
            <small class="penguin-status">{{ player.id === state.hostId ? 'CHỦ PHÒNG' : player.connected ? 'SẴN SÀNG' : 'ĐANG KẾT NỐI…' }}</small>
          </div>
        </div>
        <div class="lobby-bottomline">
          <span class="lobby-count"><b>{{ state.players.length }}</b><span>/ 8<br>TRÊN BĂNG</span></span>
          <button v-if="isHost" class="primary-button start-button" :disabled="state.players.length < 2 || !online" @click="command('START')"><span>{{ !online ? 'Đang kết nối…' : state.players.length < 2 ? 'Chờ thêm người' : 'Bắt đầu trận' }}</span><b>↗</b></button>
          <div v-else class="host-wait"><span>✳</span><b>Chủ phòng sẽ bắt đầu</b></div>
        </div>
      </div>
      <p v-if="errorText" class="error-message lobby-error" role="alert">{{ errorText }}</p>
    </section>

    <section v-else class="game-view" :class="{ 'is-finished': state.phase === 'FINISHED' }">
      <div ref="arenaRoot" class="arena-canvas" aria-label="Sân băng. Kéo từ chim cánh cụt theo hướng muốn trượt."></div>
      <header class="match-topbar">
        <div class="match-chip match-round"><span class="chip-kicker">LƯỢT</span><b>{{ String(state.round).padStart(2, '0') }}</b><i>／15</i></div>
        <div class="match-clock" :class="{ urgent: state.phase === 'AIMING' && remaining <= 2 }" aria-live="polite">
          <span class="clock-orbit"></span>
          <small>{{ state.phase === 'AIMING' ? 'CHỌN HƯỚNG' : state.phase === 'MOVING' ? 'LAO ĐI!' : state.phase === 'RESOLVING' ? 'THU HẸP SÂN' : 'KẾT THÚC' }}</small>
          <strong>{{ state.phase === 'AIMING' ? remaining : state.phase === 'MOVING' ? '✦' : state.phase === 'RESOLVING' ? '↓' : '✓' }}</strong>
        </div>
        <div class="match-chip match-alive"><span class="chip-kicker">CÒN TRÊN BĂNG</span><b>{{ aliveCount }}<i>/{{ state.players.length }}</i></b><span class="alive-spark">✦</span></div>
      </header>
      <div class="match-edge"><span class="ice-badge">❄</span><div><b>{{ state.code }}</b><small>ĐẤU TRƯỜNG BĂNG</small></div></div>
      <button class="leave-button game-leave" @click="leaveRoom">Rời phòng <span>↗</span></button>
      <aside class="standings" aria-label="Bảng xếp hạng chuỗi 13 ván">
        <div class="standings-heading"><span>BẢNG XẾP HẠNG</span><b>{{ matchesPlayed }}/{{ seriesLength }} VÁN</b></div>
        <div class="standings-list">
          <div v-for="(p, index) in standings" :key="p.id" class="standing-row" :class="{ 'is-me': p.id === playerId, 'is-leader': index === 0, eliminated: !p.alive }">
            <span class="rank-medal" :class="`rank-${index + 1}`">{{ index + 1 }}</span>
            <span class="standing-avatar" :style="{ '--scarf': p.color }"><img :src="penguin(p.number)" alt=""><span class="avatar-number">{{ p.number }}</span></span>
            <span class="standing-info"><b>{{ p.name }}<small v-if="p.id === playerId"> · BẠN</small></b><small class="standing-sub"><i :class="p.alive ? 'on-ice' : 'is-out'">{{ p.alive ? '●' : '×' }}</i>{{ p.alive ? 'Trên băng' : 'Đã rơi' }} · Hòa {{ p.draws ?? 0 }}</small></span>
            <span class="standing-wins"><b>{{ p.wins ?? 0 }}</b><small>THẮNG</small></span>
          </div>
        </div>
      </aside>
      <div v-if="state.phase === 'AIMING' && self?.alive" class="aim-instruction"><span class="aim-icon">↗</span><div><b>Kéo chim để chọn hướng</b><small>Càng xa, cú trượt càng mạnh</small></div><span class="secret-tag">CHỈ BẠN THẤY</span></div>
      <div v-if="(sendingAim || acknowledged) && state.phase === 'AIMING'" class="ack-pill" :class="{ 'is-sending': sendingAim }"><span>{{ acknowledged ? '✓' : '·' }}</span>{{ acknowledged ? 'ĐÃ NHẬN' : 'ĐANG GỬI…' }}</div>
      <button v-if="state.phase === 'AIMING' && self?.alive" class="stand-button" :disabled="!online" @click="standStill"><span class="stand-symbol">Ⅱ</span><span>Đứng yên<small>lượt này</small></span><b>↵</b></button>
      <div v-if="self && !self.alive && state.phase !== 'FINISHED'" class="spectator-toast"><span aria-hidden="true"><svg viewBox="0 0 48 48"><circle cx="18" cy="28" r="10" fill="#79d9e0" stroke="#3196a6" stroke-width="2.5"/><circle cx="33" cy="33" r="6.5" fill="#a8edef" stroke="#3196a6" stroke-width="2"/><circle cx="31" cy="13" r="4.5" fill="#d8ffff" stroke="#3196a6" stroke-width="1.8"/><path d="M14 24q4-4 8 0" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/></svg></span><div><b>Bạn đã rơi xuống biển</b><small>Cổ vũ đồng đội nhé!</small></div></div>
      <div v-if="state.phase === 'FINISHED'" class="result-scene">
        <div class="result-backdrop"></div>
        <div class="result-art" v-if="!state.draw">
          <img class="result-penguin" :src="penguin(state.players.find(p => p.id === state?.winnerId)?.number ?? 1)" alt="">
          <img class="result-podium" :src="iceUrl" alt="">
          <span class="result-confetti confetti-a">✦</span><span class="result-confetti confetti-b">✧</span><span class="result-confetti confetti-c">✳</span>
        </div>
        <div class="draw-heads" v-else><span class="draw-head" v-for="p in state.players" :key="p.id"><img :src="penguin(p.number)" alt=""><i></i></span></div>
        <div class="result-card"><span v-if="state.draw" class="result-icon result-bubbles" aria-hidden="true"><svg viewBox="0 0 48 48"><circle cx="17" cy="27" r="9" fill="#79d9e0" stroke="#3196a6" stroke-width="2"/><circle cx="31" cy="31" r="6" fill="#a8edef" stroke="#3196a6" stroke-width="2"/><circle cx="29" cy="13" r="4" fill="#d8ffff" stroke="#3196a6" stroke-width="1.5"/><path d="M14 24q3-4 6 0" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"/></svg></span><span v-else class="result-icon result-crown" aria-hidden="true"><svg viewBox="0 0 48 48"><path d="m7 31-3-18 12 9 8-15 8 15 12-9-3 18z" fill="#FFD166" stroke="#A86D21" stroke-width="2.5" stroke-linejoin="round"/><path d="M9 36h30M10 41h28" stroke="#A86D21" stroke-width="3" stroke-linecap="round"/><circle cx="24" cy="13" r="2" fill="#fff7cf"/></svg></span><small>{{ state.draw ? 'CẢ ĐÀN XUỐNG BIỂN' : 'NHÀ VÔ ĐỊCH' }}</small><h2 v-if="state.draw">Cả đàn đi bơi!</h2><h2 v-else>{{ state.players.find(p => p.id === state?.winnerId)?.name ?? 'Chiến thắng' }}<br>trụ vững!</h2><p v-if="seriesLeader" class="series-line">{{ seriesComplete ? `Chuỗi ${seriesLength} ván đã kết thúc — ${seriesLeader.name} dẫn đầu chung cuộc với ${seriesLeader.wins ?? 0} thắng.` : `${seriesLeader.name} đang dẫn đầu · ${seriesLeader.wins ?? 0} thắng · ${matchesPlayed}/${seriesLength} ván` }}</p><button v-if="isHost" class="primary-button rematch-button" :disabled="!online" @click="command('REMATCH')"><span>Chơi lại</span><b>↻</b></button><p v-else>Chờ chủ phòng mở ván mới.</p><p v-if="seriesComplete" class="series-rematch-note">Chơi lại sẽ mở chuỗi {{ seriesLength }} ván mới.</p></div>
      </div>
      <p v-if="errorText" class="error-message match-error" role="alert">{{ errorText }}</p>
      <div class="match-foot"><span><i></i>{{ connection === 'open' ? 'KẾT NỐI ỔN ĐỊNH' : 'ĐANG KẾT NỐI LẠI' }}</span><span>KÉO · THẢ · CÙNG LAO</span></div>
    </section>
  </main>
</template>
