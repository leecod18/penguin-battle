// Capture the live room, not a mocked Phaser scene. Run from verification/.
import { chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const stage = process.argv[2] || 'after';
const baseURL = process.env.BASE_URL || 'http://localhost:8080';
const dir = path.resolve('../artifacts/browser', stage);
await mkdir(dir, {recursive:true});
const browser = await chromium.launch();
const peers = [];
const sockets = [];
const errors = [];
const viewport = {width:1366, height:768};
const names = ['Bông Tuyết', 'Sóc Nâu', 'Hải Đăng', 'Kem Dâu'];
async function open(index) {
  const page = await browser.newPage({baseURL, viewport, deviceScaleFactor: index === 1 ? 2 : 1,
    reducedMotion:index===1?'reduce':'no-preference'});
  const peer = {page, aims:[]};
  peers.push(peer);
  page.on('pageerror', e => errors.push(e.stack || e.message));
  page.on('websocket', socket => {
    if(new URL(socket.url()).pathname !== '/ws') return;
    socket.on('framereceived', ({payload}) => {
      const data = JSON.parse(String(payload));
      if (data.type === 'STATE') peer.state = data;
      if (data.type === 'WELCOME') peer.id = data.playerId;
      if (data.type === 'AIM' || (data.type === 'STATE' && data.players.some(p => 'dx' in p || 'power' in p))) errors.push('Aim leak');
    });
    socket.on('framesent', ({payload}) => {
      const data = JSON.parse(String(payload));
      if (data.type === 'AIM') peer.aims.push(data);
    });
  });
  await page.goto(index ? '/room/'+peers[0].state.code : '/');
  await page.locator('#player-name').waitFor();
  if (!index) {
    await page.waitForTimeout(650);
    await shot(peer,'home');
  }
  await page.locator('#player-name').fill(names[index]);
  await page.getByRole('button',{name:index ? /^Vào phòng/ : /^Tạo phòng/}).click();
  await expect.poll(()=>peer.state?.phase).toBe('LOBBY');
}
async function joinExtra(index) {
  const socket=new WebSocket(baseURL.replace(/^http/,'ws')+'/ws');
  sockets.push(socket);
  let id;
  socket.onopen=()=>socket.send(JSON.stringify({type:'JOIN',requestId:'join',name:names[index],code:peers[0].state.code}));
  socket.onmessage=({data})=>{
    const frame=JSON.parse(data);
    if(frame.type==='WELCOME') id=frame.playerId;
    if(frame.type==='STATE' && frame.phase==='AIMING' && socket.onmessage) {
      const me=frame.players.find(p=>p.id===id);
      socket.send(JSON.stringify({type:'AIM',requestId:'outward',matchId:frame.matchId,
        round:frame.round,dx:me.x,dy:me.y,power:1}));
      socket.onmessage=null;
    }
  };
  await expect.poll(()=>peers[0].state.players.length).toBe(index+1);
}
async function shot(peer,name) {
  await peer.page.evaluate(async () => {
    await Promise.all([...document.images].map(i=>i.decode().catch(()=>{})));
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
  });
  await peer.page.screenshot({path:path.join(dir,name+'.png'),scale:'css'});
}
async function drag(peer, power, capture=false, steps=4) {
  const {page,id,state}=peer;
  const box=await page.locator('.arena-canvas canvas').boundingBox();
  const scale=stage==='before' ? Math.min((box.width-48)/700,(box.height-48)/700)
    : Math.min((box.width-80)/640,(box.height-168)/640);
  const p=state.players.find(p=>p.id===id);
  const x=box.x+box.width/2+p.x*scale, y=box.y+box.height/2+p.y*scale;
  const factor=140*scale*power/Math.hypot(p.x,p.y);
  const n=peer.aims.length;
  await page.mouse.move(x,y);
  await page.mouse.down();
  let tx=x+p.x*factor, ty=y+p.y*factor;
  if(capture) {
    // Choose a whole CSS pixel to avoid rounding a 75% mousemove to 74/76%.
    let best=Infinity;
    for(let dx=-5;dx<=5;dx++) for(let dy=-5;dy<=5;dy++) {
      const X=Math.round(x+p.x*factor)+dx, Y=Math.round(y+p.y*factor)+dy;
      const delta=Math.abs(Math.hypot(X-x,Y-y)-105*scale);
      if(delta<best) {best=delta;tx=X;ty=Y;}
    }
  }
  await page.mouse.move(tx,ty,{steps});
  if(capture) await shot(peer,'aim75');
  await page.mouse.up();
  await expect.poll(()=>peer.aims.length,{timeout:1500}).toBe(n+1);
  expect(Math.abs(peer.aims.at(-1).power-Math.min(Math.abs(power),1))).toBeLessThan(.02);
}
try {
  await open(0);
  await open(1);
  await joinExtra(2);
  await joinExtra(3);
  const [host,other]=peers;
  await host.page.waitForTimeout(450);
  await shot(host,'lobby');
  const started = Date.now();
  const mark = label => console.log(`+${String(Date.now()-started).padStart(4)}ms ${label} (left ${host.state?.deadline ? host.state.deadline-Date.now() : '?'}ms)`);
  await host.page.getByRole('button',{name:/^Bắt đầu/}).click();
  await Promise.all(peers.map(p=>p.page.locator('.arena-canvas canvas').waitFor()));
  mark('canvas visible');
  await other.page.setViewportSize({width:1024,height:768});
  if(stage!=='before') await expect.poll(()=>other.page.locator('.arena-canvas canvas').evaluate(c=>c.width)).toBe(1024);
  mark('resized');
  await host.page.waitForTimeout(400); // let SVG decode and resize settle before real input
  mark('settled');
  if(stage!=='before'){
    // One round trip per page: AIMING lasts 5s, so the harness must stay well under it.
    const inspect = peer => peer.page.evaluate(players => {
      const c=document.querySelector('.arena-canvas canvas');
      if(!c) return null;
      const r=c.getBoundingClientRect(), ctx=c.getContext('2d'), w=c.width, h=c.height;
      const scale=Math.min((w-80)/640,(h-168)/640);
      const row=ctx.getImageData(0,Math.floor(h/2),w,1).data;
      let first=-1,last=-1;
      for(let x=0;x<w;x++) if(row[x*4]>165 && row[x*4+1]>200 && row[x*4+2]>220 && row[x*4+3]>230) { if(first<0) first=x; last=x; }
      // A loaded canvas and a successful input ACK do not guarantee visible sprites.
      const ink=players.map(p=>{
        const data=ctx.getImageData(Math.round(w/2+p.x*scale-17),Math.round(h/2+p.y*scale-19),34,38).data;
        let n=0;
        for(let i=0;i<data.length;i+=4)
          if(data[i]<85 && data[i+1]<105 && data[i+2]<145 && data[i+3]>175) n++;
        return n;
      });
      return {cssW:r.width, cssH:r.height, w, diameter:first<0?0:(last-first+1)*innerWidth/w, ink};
    }, peer.state.players);
    for(const peer of [host,other]){
      const info=await inspect(peer);
      expect(info.cssW).toBe(peer.page.viewportSize().width);
      expect(info.cssH).toBe(viewport.height);
      expect(info.w).toBe(peer.page.viewportSize().width);
      console.log('Ice diameter CSS px:',info.diameter);
      expect(info.diameter).toBeGreaterThanOrEqual(580);
      expect(info.diameter).toBeLessThanOrEqual(610);
      if(Math.min(...info.ink)<100) await shot(peer,'missing-sprite');
      expect(Math.min(...info.ink),`Ink pixels per bird: ${info.ink}`).toBeGreaterThanOrEqual(100);
    }
  }
  const hostWorld = () => {
    const actor=other.state.players.find(p=>p.id===host.id);
    if(!actor) throw new Error('host actor missing from opponent state');
    return {x:actor.x,y:actor.y};
  };
  const opponentCanvas = () => other.page.locator('.arena-canvas canvas').evaluate((canvas,actor) => {
    // The opponent's own "BẠN" pill bobs near the arena centre, so only inspect the annulus
    // around the HOST's bird, where a leaked aim arrow and its gold power pill would appear.
    const {width:w,height:h}=canvas, scale=Math.min((w-80)/640,(h-168)/640);
    const cx=w/2+actor.x*scale, cy=h/2+actor.y*scale, r=130*scale/0.9375;
    const x0=Math.max(0,Math.floor(cx-r)), y0=Math.max(0,Math.floor(cy-r));
    const side=Math.min(w-x0,Math.ceil(cx+r)-x0), height=Math.min(h-y0,Math.ceil(cy+r)-y0);
    const pixels=canvas.getContext('2d').getImageData(x0,y0,side,height).data;
    let yellow=0;
    for(let i=0;i<pixels.length;i+=4) {
      const dist=Math.hypot(i/4%side+x0-cx,Math.floor(i/4/side)+y0-cy);
      if(dist<34*scale || dist>r) continue;
      if(pixels[i]>225 && pixels[i+1]>155 && pixels[i+2]<140 && pixels[i+3]>90) yellow++;
    }
    return yellow;
  },hostWorld());
  mark('checks done');
  const before = await opponentCanvas();
  await drag(host,-.75,true,2);
  mark('host dragged');
  await expect(host.page.getByText(/Đã nhận/i).first()).toBeVisible({timeout:1000});
  mark('host acknowledged');
  await shot(other,'opponent');
  mark('opponent shot');
  expect(await opponentCanvas()).toBe(before);
  await drag(other,1.1,false,1);
  mark('other dragged');
  // The host's retained aim and "ĐÃ NHẬN" pill persist until the phase changes.
  await shot(host,'sent');
  mark('sent shot');
  await expect.poll(()=>host.state.phase,{timeout:12000}).toBe('FINISHED');
  expect(host.state.winnerId).toBe(host.id);
  await host.page.waitForTimeout(650);
  await shot(host,'result');
  expect(errors).toEqual([]);
  console.log(stage, 'OK: four players, private aim, power',host.aims[0].power,'DPR2 resize, winner',dir);
} finally {
  if(errors.length) console.error(errors);
  for(const s of sockets) s.close();
  await browser.close();
}
