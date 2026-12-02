// Renders the pictures that ship with the site and the README:
//   public/og.png                 square link preview, from docs/og/og.html
//   docs/assets/screens/*.png     README screenshots of the room "platform"
// Usage: npm run images. It starts its own wrangler dev with empty storage (PORT, default 8799).
// Set CHROME to your Chrome or Chromium binary if it isn't at the default path.
import { chromium } from 'playwright-core';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT) || 8799;
// Room pages turn away headless browsers by user agent, so look like a normal one.
const userAgent = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const base = `http://localhost:${port}`;
const state = mkdtempSync(path.join(tmpdir(), 'cardsdown-images-'));
const server = spawn('npx', ['wrangler', 'dev', '--port', String(port), '--persist-to', state], { cwd: root, stdio: 'ignore', detached: true });
const stop = () => { try { process.kill(-server.pid); } catch { /* gone */ } rmSync(state, { recursive: true, force: true }); };
process.on('exit', stop);
for (let i = 0; ; i++) {
  try { if ((await fetch(base)).ok) break; } catch { /* not up yet */ }
  if (i > 120) throw new Error('wrangler dev did not start');
  await new Promise((r) => setTimeout(r, 500));
}
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome-stable' });

// Link preview
{
  const page = await browser.newPage({ viewport: { width: 800, height: 800 } });
  await page.goto(pathToFileURL(path.join(root, 'docs/og/og.html')).href);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(root, 'public/og.png') });
  await page.close();
}

// A room mid-game: six teammates, a split vote, revealed.
const room = 'platform';
const people = ['Ana', 'Ben', 'Chloe', 'Dev', 'Eli', 'Fatima'];
const votes = ['3', '5', '5', '8', '5', '13'];

async function seat(name, i, { viewport = { width: 1280, height: 800 }, scheme = 'light', scale = 1 } = {}) {
  const ctx = await browser.newContext({ viewport, colorScheme: scheme, deviceScaleFactor: scale, userAgent });
  await ctx.addInitScript(([n, id]) => {
    localStorage.setItem('cd-name', n);
    localStorage.setItem('cd-cid', id);
  }, [name, `readme-${i}-seat-0000`]);
  const page = await ctx.newPage();
  await page.goto(`${base}/r/${room}`);
  return page;
}

const others = [];
for (let i = 0; i < people.length; i++) others.push(await seat(people[i], i));
const me = await seat('Jo', 9, { viewport: { width: 1600, height: 900 }, scale: 2 });
const phone = await seat('Jo', 9, { viewport: { width: 390, height: 844 }, scheme: 'dark', scale: 3 });
await me.waitForFunction(() => document.querySelectorAll('.seat').length === 7);

// Round 1, finished, so the log has an entry.
for (let i = 0; i < people.length; i++) await others[i].click('.hc[data-v="8"]');
await me.click('.hc[data-v="8"]');
await me.fill('#label', 'PLAT-198 SSO for the admin console');
await me.locator('#label').blur();
await me.keyboard.press('r');
await me.waitForTimeout(400);
await me.keyboard.press('n');
await me.waitForFunction(() => document.getElementById('round').textContent === 'Round 2');

// Round 2: voting in progress.
await me.fill('#label', 'PLAT-212 Rate-limit the CSV export');
await me.locator('#label').blur();
for (let i = 0; i < 4; i++) await others[i].click(`.hc[data-v="${votes[i]}"]`);
await me.click('.hc[data-v="5"]');
await me.waitForTimeout(600);
await me.screenshot({ path: path.join(root, 'docs/assets/screens/voting.png') });

// Everyone in, reveal.
for (let i = 4; i < people.length; i++) await others[i].click(`.hc[data-v="${votes[i]}"]`);
await me.keyboard.press('r');
await me.waitForTimeout(1600);
await me.screenshot({ path: path.join(root, 'docs/assets/screens/revealed.png') });
await phone.waitForTimeout(300);
await phone.screenshot({ path: path.join(root, 'docs/assets/screens/phone.png') });

const home = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', deviceScaleFactor: 2, userAgent })).newPage();
await home.goto(`${base}/`);
await home.evaluate(() => { document.getElementById('slug').value = 'platform'; });
await home.waitForTimeout(400);
await home.screenshot({ path: path.join(root, 'docs/assets/screens/home.png') });

await browser.close();
console.log('wrote public/og.png and docs/assets/screens/*.png');
process.exit(0);
