import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

test('tám người, tên dài, lỗi nhập tên và clipboard bị chặn', async ({ browser, baseURL }) => {
  const directory = path.resolve('..', 'artifacts', 'browser');
  await mkdir(directory, { recursive: true });
  const hostContext = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  const guestContext = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const host = await hostContext.newPage(), guest = await guestContext.newPage();
  const sockets = [];
  const errors = [];
  let state;
  host.on('pageerror', error => errors.push(error.message));
  host.on('websocket', ws => new URL(ws.url()).pathname === '/ws' && ws.on('framereceived', ({ payload }) => {
    const data = JSON.parse(payload.toString());
    if (data.type === 'STATE') state = data;
  }));
  try {
    await host.goto('/');
    await host.locator('#player-name').fill('Chim Cánh Cụt 01');
    await host.getByRole('button', { name: /^Tạo phòng/ }).click();
    await expect.poll(() => state?.phase).toBe('LOBBY');
    const code = state.code;
    await guest.goto(`/room/${code}`);
    await guest.locator('#player-name').fill('CHIM CÁNH CỤT 01');
    await guest.getByRole('button', { name: /^Vào phòng/ }).click();
    await expect(guest.getByRole('alert')).toContainText(/Tên/);
    await guest.locator('#player-name').fill('Chim Cánh Cụt 02');
    await guest.getByRole('button', { name: /^Vào phòng/ }).click();
    await expect.poll(() => state?.players.length).toBe(2);
    for (let i = 3; i <= 8; i++) {
      await new Promise((resolve, reject) => {
        const socket = new WebSocket(baseURL.replace(/^http/, 'ws') + '/ws');
        sockets.push(socket);
        const timer = setTimeout(() => reject(new Error('JOIN timeout')), 5000);
        socket.addEventListener('open', () => socket.send(JSON.stringify({
          type: 'JOIN', requestId: `layout-${i}`, code, name: `Chim Cánh Cụt 0${i}`
        })));
        socket.addEventListener('message', event => {
          const data = JSON.parse(event.data);
          if (data.type === 'ACK' && data.requestId === `layout-${i}`) { clearTimeout(timer); resolve(); }
          if (data.type === 'ERROR') { clearTimeout(timer); reject(new Error(data.message)); }
        });
      });
    }
    await expect.poll(() => state?.players.length).toBe(8);
    await host.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
      configurable: true, value: { writeText: async () => { throw new Error('Clipboard blocked for test'); } }
    }));
    await host.getByRole('button', { name: /Sao chép/i }).click();
    await expect(host.getByText(/Link đã được chọn/)).toBeVisible();
    await expect(host.locator('#invite-link')).toBeInViewport();
    expect(await host.locator('#invite-link').evaluate(input =>
      input.getBoundingClientRect().width > 140 && Number(getComputedStyle(input).opacity)>0
    )).toBe(true);
    expect(await host.locator('#invite-link').evaluate(input =>
      input.selectionStart === 0 && input.selectionEnd === input.value.length
    )).toBe(true);
    await host.waitForTimeout(450);
    await host.screenshot({ path: path.join(directory, 'eight-lobby-1024.png') });
    await guest.screenshot({ path: path.join(directory, 'eight-lobby-1366.png') });
    await host.getByRole('button', { name: /^Bắt đầu/ }).click();
    await expect.poll(() => state?.phase).toBe('AIMING');
    await expect(host.locator('canvas')).toBeVisible();
    const stop = host.getByRole('button', { name: /Đứng yên/ });
    await expect(stop).toBeVisible();
    await host.waitForTimeout(600);
    const box = await stop.boundingBox();
    expect(box.y + box.height).toBeLessThanOrEqual(768);
    expect(Math.hypot(Math.max(0,box.x-512,512-box.x-box.width),
      Math.max(0,box.y-384,384-box.y-box.height))).toBeGreaterThan(300);
    await host.screenshot({ path: path.join(directory, 'eight-aiming-1024.png') });
    await host.setViewportSize({ width: 1366, height: 768 });
    await expect.poll(()=>host.locator('.arena-canvas canvas').evaluate(c=>c.getBoundingClientRect().width)).toBe(1366);
    await host.waitForTimeout(300);
    await host.screenshot({ path: path.join(directory, 'eight-aiming-1366.png') });
    expect(await host.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await host.getByRole('button', { name: /^Rời phòng/ }).click();
    await expect(host.locator('#player-name')).toBeVisible();
    await expect(host.locator('canvas')).toHaveCount(0);
  } finally {
    for (const socket of sockets) socket.close();
    await hostContext.close();
    await guestContext.close();
  }
});
