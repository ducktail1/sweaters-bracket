// Снимки сетки для бота: открывает сайт из текущей копии репозитория так, как его видит зритель,
// и снимает только саму сетку. Нужен Chrome (CHROME или /usr/bin/google-chrome).
//   node shot.mjs <адрес сайта> <папка> general — общий снимок bracket.jpg (его выкладываем первым, это пара секунд);
//   node shot.mjs <адрес сайта> <папка> teams   — по снимку на каждую команду (её матчи обведены зелёным, как на сайте),
//                                               teams/<хэш>.jpg и index.json { teams: { команда: 'teams/<хэш>.jpg' } }.
import { chromium } from 'playwright-core';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';

const [url, out, mode = 'general'] = process.argv.slice(2);
const root = new URL('../../', import.meta.url);
// bracket.js — ES-модуль без package.json, поэтому подключаем его текстом (работает в любой версии Node).
const { clean } = await import('data:text/javascript,' + encodeURIComponent(readFileSync(new URL('bracket.js', root), 'utf8')));
const S = clean(JSON.parse(readFileSync(new URL('bracket.json', root), 'utf8')));
// До жеребьёвки состав скрыт, поэтому снимков по командам нет.
const teams = mode === 'teams' && S.drawn ? S.teams.filter(Boolean) : [];
// Имя файла команды: первые 16 символов sha256 от названия.
const fileOf = name => 'teams/' + createHash('sha256').update(name, 'utf8').digest('hex').slice(0, 16) + '.jpg';
mkdirSync(out + '/teams', { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
async function open() {
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: S.teams.length > 64 ? 1 : 1.5 }); // картинку 128 команд Telegram иначе не примет
  await page.route(/mc\.yandex\.ru/, r => r.abort()); // снимки не считаем посещениями
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.querySelector('#rounds')?.children.length > 0);
  await page.evaluate(() => document.fonts.ready);
  await page.addStyleTag({ content: '.board{overflow:visible;max-height:none}#rounds{padding:4px}' }); // рамки крайних матчей не обрезаются
  return page;
}
async function shot(page, name, path) {
  await page.evaluate(n => { const s = document.getElementById('my'); s.value = n; s.dispatchEvent(new Event('change')); }, name);
  await page.waitForTimeout(50);
  const b = await page.locator('#rounds').boundingBox(), pad = 16; // поля вокруг сетки
  await page.screenshot({ path, type: 'jpeg', quality: 85, fullPage: true, clip: { x: Math.max(0, b.x - pad), y: b.y, width: b.width + 2 * pad, height: b.height + pad } });
}

if (mode === 'general') await shot(await open(), '', out + '/bracket.jpg');
else {
  // Четыре вкладки параллельно, каждая снимает свою часть команд.
  const index = { teams: {} }, queue = [...teams];
  await Promise.all(Array.from({ length: Math.min(4, teams.length) }, async () => {
    const page = await open();
    for (let t; (t = queue.shift()) !== undefined; ) { await shot(page, t, out + '/' + fileOf(t)); index.teams[t] = fileOf(t); }
  }));
  writeFileSync(out + '/index.json', JSON.stringify(index));
}
console.log(mode, 'снимков:', mode === 'general' ? 1 : teams.length);
await browser.close();
