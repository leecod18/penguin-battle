// Black-box verification against the packaged application. Node.js 22+; no dependencies.
import assert from 'node:assert/strict';
const base = process.env.BASE_URL ?? 'http://localhost:8080';
const wsUrl = base.replace(/^http/, 'ws') + '/ws';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const clients = [];
let requestNumber = 0;

class Client {
  constructor() {
    this.socket = new WebSocket(wsUrl);
    this.pending = new Map();
    this.lastState = null;
    this.welcome = null;
    this.lastSeq = -1;
    this.failures = [];
    clients.push(this);
    this.opened = new Promise((resolve, reject) => {
      this.socket.addEventListener('open', resolve, { once: true });
      this.socket.addEventListener('error', reject, { once: true });
    });
    this.socket.addEventListener('message', event => {
      const data = JSON.parse(event.data);
      if (data.type === 'WELCOME') this.welcome = data;
      if (data.type === 'STATE' || data.type === 'EFFECT') {
        if (!(data.seq > this.lastSeq)) this.failures.push('seq không tăng');
        this.lastSeq = data.seq;
        const text = JSON.stringify(data);
        for (const key of ['resumeToken', '"dx"', '"dy"', '"power"']) {
          if (text.includes(key)) this.failures.push(`Broadcast lộ ${key}`);
        }
      }
      if (data.type === 'STATE') this.lastState = data;
      if (data.requestId && this.pending.has(data.requestId)) {
        this.pending.get(data.requestId)(data);
        this.pending.delete(data.requestId);
      }
    });
  }
  async command(type, fields = {}) {
    await this.opened;
    const requestId = `smoke-${++requestNumber}`;
    let timeout;
    try {
      return await new Promise((resolve, reject) => {
        timeout = setTimeout(() => reject(new Error(`${type}: hết thời gian nhận ACK/ERROR`)), 5000);
        this.pending.set(requestId, resolve);
        this.socket.send(JSON.stringify({ type, requestId, ...fields }));
      });
    } finally {
      clearTimeout(timeout);
      this.pending.delete(requestId);
    }
  }
  async state(predicate, label, timeout = 12000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (this.lastState && predicate(this.lastState)) return this.lastState;
      await delay(25);
    }
    throw new Error(`${label}: state=${this.lastState?.phase ?? 'none'}`);
  }
  close() { this.socket.close(); }
}
const ack = result => assert.equal(result.type, 'ACK', result.message);
const error = result => assert.equal(result.type, 'ERROR', 'Server phải từ chối');
const passed = text => console.log(`PASS ${text}`);

try {
  assert.equal((await fetch(`${base}/room/ABC234`)).status, 200);
  const html = await (await fetch(base)).text();
  assert.match(html, /<script[^>]+src=/);
  passed('JAR phục vụ frontend và route phòng trực tiếp');

  const a = new Client(), b = new Client();
  ack(await a.command('CREATE', { name: 'Hải Âu' }));
  await a.state(() => a.welcome !== null, 'WELCOME A');
  const code = a.welcome.code;
  error(await b.command('JOIN', { code, name: 'HẢI ÂU' }));
  ack(await b.command('JOIN', { code, name: 'Cánh Cụt' }));
  await a.state(s => s.players.length === 2, 'Hai người trong phòng');
  assert.equal(a.lastState.hostId, a.welcome.playerId);
  error(await b.command('START'));
  passed('Tên NFC/hoa thường, hai người thật, quyền chủ phòng');

  const outsider = new Client();
  ack(await outsider.command('CREATE', { name: 'Phòng khác' }));
  const isolatedCode = outsider.welcome?.code ?? (await outsider.state(() => outsider.welcome, 'Phòng khác')).code;
  assert.notEqual(isolatedCode, code);
  let priorMatch = '';
  for (let game = 0; game < 3; game++) {
    ack(await a.command('START'));
    const s = await a.state(s => s.phase === 'AIMING', 'Bắt đầu');
    assert.notEqual(s.matchId, priorMatch);
    await b.state(t => t.matchId === s.matchId, 'B cùng trận');
    const joiner = new Client();
    error(await joiner.command('JOIN', { code, name: `Khách ${game}` }));
    joiner.close();
    const fields = { matchId: s.matchId, round: s.round };
    error(await a.command('AIM', { ...fields, matchId: priorMatch || 'wrong', dx: 1, dy: 0, power: 1 }));
    error(await a.command('AIM', { ...fields, round: 0, dx: 1, dy: 0, power: 1 }));
    error(await a.command('AIM', { ...fields, dx: 0, dy: 0, power: 1 }));
    error(await a.command('AIM', { ...fields, dx: 1, dy: 0, power: 1.1 }));
    ack(await a.command('AIM', { ...fields, dx: 0, dy: 0, power: 0 }));
    for (const c of [a, b]) {
      const p = s.players.find(p => p.id === c.welcome.playerId);
      ack(await c.command('AIM', { ...fields, dx: p.x, dy: p.y, power: 1 }));
    }
    const result = await a.state(t => t.phase === 'FINISHED', 'Hai người tự trượt');
    await b.state(t => t.phase === 'FINISHED', 'B nhận kết quả');
    assert.equal(result.draw, true);
    assert.equal(b.lastState.draw, true);
    assert.equal(result.players.filter(p => p.alive).length, 0);
    assert.equal(outsider.lastState.phase, 'LOBBY');
    assert.equal(outsider.lastState.players.length, 1);
    priorMatch = s.matchId;
    ack(await a.command('REMATCH'));
    await a.state(t => t.phase === 'LOBBY', 'Chơi lại');
    passed(`Ván ${game + 1}: lệnh cuối, từ chối sai ván/lượt/lực, hòa đồng thời, rematch, cô lập phòng`);
  }
  // A replacement must not be marked disconnected when the old socket closes.
  const replacement = new Client();
  ack(await replacement.command('RESUME', { code, resumeToken: a.welcome.resumeToken }));
  await replacement.state(s => s.players.find(p => p.id === a.welcome.playerId)?.connected, 'Thay socket');
  a.close();
  await delay(200);
  assert.equal(replacement.lastState.players.find(p => p.id === a.welcome.playerId).connected, true);
  replacement.close();
  await delay(5000);
  const resumed = new Client();
  ack(await resumed.command('RESUME', { code, resumeToken: a.welcome.resumeToken }));
  assert.equal(resumed.welcome.playerId, a.welcome.playerId);
  await resumed.state(s => s.players.some(p => p.id === a.welcome.playerId && p.connected), 'Resume');
  passed('Thay socket an toàn và resume sau 5 giây đúng danh tính');
  resumed.close();
  await b.state(s => s.players.length === 1 && s.hostId === b.welcome.playerId, 'Hết giữ chỗ, chuyển chủ', 18000);
  const expired = new Client();
  error(await expired.command('RESUME', { code, resumeToken: a.welcome.resumeToken }));
  expired.close();
  ack(await b.command('LEAVE'));
  const gone = new Client();
  error(await gone.command('JOIN', { code, name: 'Đến muộn' }));
  gone.close();
  passed('Hết 15 giây mất chỗ, chuyển chủ và xóa phòng trống');
  for (const c of clients) assert.deepEqual(c.failures, []);
  passed('seq tăng, không broadcast hướng ngắm/lực/token');
  ack(await outsider.command('LEAVE'));
  console.log('SMOKE MULTIPLAYER OK');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  for (const c of clients) c.close();
}
