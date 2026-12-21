// Снимки сетки для бота: открывает сайт из текущей копии репозитория так, как его видит зритель,
// и снимает только саму сетку. Общий снимок + по снимку на каждую команду (её строки подсвечены зелёным, как на сайте).
// Запуск: node shot.mjs <адрес сайта> <папка>. Нужен Chrome (CHROME или /usr/bin/google-chrome).
// В папку пишет bracket.jpg, teams/<хэш>.jpg и index.json { teams: { команда: 'teams/<хэш>.jpg' } }.
import { chromium } from 'playwright-core';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { clean } from '../../bracket.js';

const [url, out] = process.argv.slice(2);
mkdirSync(out + '/teams', { recursive: true });
// Имя файла команды: те же 16 символов sha256, что считает бот.
const fileOf = name => 'teams/' + createHash('sha256').update(name, 'utf8').digest('hex').slice(0, 16) + '.jpg';

const S = clean(JSON.parse(readFileSync(new URL('../../bracket.json', import.meta.url), 'utf8')));
// До жеребьёвки состав скрыт, поэтому снимков по командам нет.
const teams = S.drawn ? S.teams.filter(Boolean) : [];

const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: 1.5 });
await page.goto(url, { waitUntil: 'networkidle' });
await page.waitForFunction(() => document.querySelector('#rounds')?.children.length > 0);
await page.evaluate(() => document.fonts.ready);
await page.addStyleTag({ content: '.board{overflow:visible}#rounds{padding:4px}' }); // рамки крайних матчей не обрезаются
const board = page.locator('#rounds');
const shot = async (name, path) => {
  await page.evaluate(n => { const s = document.getElementById('my'); s.value = n; s.dispatchEvent(new Event('change')); }, name);
  await page.waitForTimeout(150);
  const b = await board.boundingBox(), pad = 16; // поля вокруг сетки
  await page.screenshot({ path, type: 'jpeg', quality: 85, fullPage: true, clip: { x: Math.max(0, b.x - pad), y: Math.max(0, b.y - pad), width: b.width + 2 * pad, height: b.height + 2 * pad } });
};
await shot('', out + '/bracket.jpg');
const index = { teams: {} };
for (const t of teams) { await shot(t, out + '/' + fileOf(t)); index.teams[t] = fileOf(t); }
writeFileSync(out + '/index.json', JSON.stringify(index));
console.log('снимков:', 1 + teams.length);
await browser.close();
