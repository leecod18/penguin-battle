import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const images = path.resolve('..', 'artifacts', 'browser');

function observe(page) {
  const evidence = { state: null, playerId: '', errors: [], aims: [], effects: [] };
  page.on('pageerror', error => evidence.errors.push(error.message));
  page.on('websocket', socket => {
    socket.on('framereceived', ({ payload }) => {
      try {
        const data = JSON.parse(payload.toString());
        if (data.type === 'STATE') evidence.state = data;
        if (data.type === 'WELCOME') evidence.playerId = data.playerId;
        if (data.type === 'EFFECT') evidence.effects.push(data.kind);
      } catch { /* Non-JSON frame is irrelevant here. */ }
    });
    socket.on('framesent', ({ payload }) => {
      try {
        const data = JSON.parse(payload.toString());
        if (data.type === 'AIM') evidence.aims.push(data);
      } catch { /* Non-JSON frame is irrelevant here. */ }
    });
  });
  return evidence;
}

async function dragAim(page, evidence, multiplier, screenshot, releaseOutside = false) {
  const canvas = page.locator('.arena-canvas canvas');
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  const player = evidence.state.players.find(p => p.id === evidence.playerId);
  const scale = Math.min((box.width - 80) / 640, (box.height - 168) / 640);
  const length = Math.hypot(player.x, player.y);
  const start = { x: box.x + box.width / 2 + player.x * scale, y: box.y + box.height / 2 + player.y * scale };
  const ux = player.x / length, uy = player.y / length;
  const edgeX = Math.abs(ux) < 1e-6 ? Infinity : (ux > 0 ? box.x + box.width - start.x : box.x - start.x) / ux;
  const edgeY = Math.abs(uy) < 1e-6 ? Infinity : (uy > 0 ? box.y + box.height - start.y : box.y - start.y) / uy;
  const distance = releaseOutside ? Math.min(edgeX, edgeY) + 4 : 145 * multiplier * scale;
  const end = { x: start.x + ux * distance, y: start.y + uy * distance };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 5 });
  if (screenshot) await page.screenshot({ path: screenshot });
  await page.mouse.up();
}

test('hai context thật: tạo/vào, đứng yên, kết quả, chơi lại và resize', async ({ browser }) => {
  test.setTimeout(180000);
  await mkdir(images, { recursive: true });
  const aContext = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const bContext = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  const a = await aContext.newPage(), b = await bContext.newPage();
  const ea = observe(a), eb = observe(b);
  try {
    await a.goto('/');
    await a.getByRole('textbox').first().fill('Chim Cánh Cụt 01');
    await a.getByRole('button', { name: /^Tạo phòng/ }).click();
    await expect.poll(() => ea.state?.phase).toBe('LOBBY');
    const code = ea.state.code;
    await b.goto(`/room/${code}`);
    await b.getByRole('textbox').first().fill('Chim Cánh Cụt 02');
    await b.getByRole('button', { name: /^Vào phòng/ }).click();
    await expect.poll(() => ea.state?.players.length).toBe(2);
    await expect.poll(() => eb.state?.players.length).toBe(2);
    await expect(b.getByRole('button', { name: /^Bắt đầu/ })).toHaveCount(0);
    await a.screenshot({ path: path.join(images, 'lobby-1366.png') });
    await b.screenshot({ path: path.join(images, 'lobby-1024.png') });

    await a.getByRole('button', { name: /^Bắt đầu/ }).click();
    await expect.poll(() => ea.state?.phase).toBe('AIMING');
    await a.getByRole('button', { name: /Đứng yên/ }).click();
    await expect.poll(() => ea.aims.length).toBe(1);
    expect(ea.aims[0].power).toBe(0);
    await expect(a.getByText(/Đã nhận/i).first()).toBeVisible();
    await a.screenshot({ path: path.join(images, 'aiming-1366.png') });
    await b.screenshot({ path: path.join(images, 'aiming-1024.png') });

    // No input in later rounds: both default to stationary. Shrinking ice must end the game.
    await expect.poll(() => ea.state?.phase, {intervals:[60]}).toBe('RESOLVING');
    await a.screenshot({path:path.join(images,'shrink.png')});
    await expect.poll(() => ea.state?.phase, { timeout: 100000, intervals: [200] }).toBe('FINISHED');
    await expect.poll(() => eb.state?.phase).toBe('FINISHED');
    expect(eb.state.draw).toBe(ea.state.draw);
    expect(eb.state.winnerId).toBe(ea.state.winnerId);
    await expect(a.getByRole('button', {name:/^Chơi lại/})).toBeVisible();
    await a.waitForTimeout(600);
    await a.screenshot({ path: path.join(images, 'results-1366.png') });
    await b.screenshot({ path: path.join(images, 'results-1024.png') });
    await a.getByRole('button', { name: /^Chơi lại/ }).click();
    await expect.poll(() => ea.state?.phase).toBe('LOBBY');
    await expect.poll(() => eb.state?.phase).toBe('LOBBY');
    for (let match = 2; match <= 3; match++) {
      await a.getByRole('button', { name: /^Bắt đầu/ }).click();
      await expect.poll(() => ea.state?.phase).toBe('AIMING');
      await expect.poll(() => eb.state?.phase).toBe('AIMING');
      await expect(a.locator('canvas')).toHaveCount(1);
      await expect(b.locator('canvas')).toHaveCount(1);
      if (match === 2) {
        const collisionsBefore = ea.effects.filter(kind => kind === 'COLLISION').length;
        await dragAim(a, ea, -1);
        await dragAim(b, eb, -1);
        await expect.poll(()=>ea.effects.filter(kind=>kind==='COLLISION').length,
          {timeout:8000,intervals:[35]}).toBeGreaterThan(collisionsBefore);
        await a.screenshot({path:path.join(images,'collision.png')});
        await expect.poll(() => ea.state?.phase === 'AIMING' && ea.state?.round === 2, { timeout: 15000 }).toBe(true);
        await expect.poll(() => eb.state?.round).toBe(2);
        expect(ea.effects.filter(kind => kind === 'COLLISION').length).toBeGreaterThan(collisionsBefore);
        expect(ea.state.players.filter(p => p.alive)).toHaveLength(2);
      }
      const priorAims = ea.aims.length;
      const priorSplashes = ea.effects.filter(kind=>kind==='SPLASH').length;
      // First inward, then outward: exercise replacement with actual pointer input.
      await dragAim(a, ea, -0.2);
      await dragAim(a, ea, 1, path.join(images, `drag-match-${match}.png`), match === 3);
      await dragAim(b, eb, 1);
      await expect.poll(() => ea.aims.length).toBe(priorAims + 2);
      expect(ea.aims.at(-1).power).toBeCloseTo(1, 2);
      await expect.poll(() => ea.state?.phase, { timeout: 15000 }).toBe('FINISHED');
      await expect.poll(() => eb.state?.phase).toBe('FINISHED');
      expect(ea.state.draw).toBe(true);
      expect(ea.effects.filter(kind=>kind==='SPLASH').length-priorSplashes).toBe(2);
      await a.getByRole('button', { name: /^Chơi lại/ }).click();
      await expect.poll(() => ea.state?.phase).toBe('LOBBY');
    }
    const originalPlayer = ea.playerId;
    ea.state = null;
    ea.playerId = '';
    await a.reload();
    await expect.poll(() => ea.state?.phase).toBe('LOBBY');
    await expect.poll(() => ea.playerId).toBe(originalPlayer);
    await expect(a.locator('#invite-link')).toHaveValue(new RegExp(`/room/${code}$`));
    await a.setViewportSize({ width: 1024, height: 768 });
    expect(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await b.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(ea.errors).toEqual([]);
    expect(eb.errors).toEqual([]);
  } finally {
    await aContext.close();
    await bContext.close();
  }
});
