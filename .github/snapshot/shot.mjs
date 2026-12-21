// Снимок сетки для бота: открывает сайт из текущей копии репозитория так, как его видит зритель, и сохраняет bracket.jpg.
// Запуск: node shot.mjs <адрес сайта> <файл>. Нужен Chrome (CHROME или /usr/bin/google-chrome).
import { chromium } from 'playwright-core';
const [url, out] = process.argv.slice(2);
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: 1.5 });
await page.goto(url, { waitUntil: 'networkidle' });
await page.waitForFunction(() => document.querySelector('#rounds')?.children.length > 0);
await page.evaluate(() => document.fonts.ready);
// Для картинки убираем элементы управления, внизу — время снимка по Москве.
await page.evaluate(() => {
  for (const s of ['.tools', '#liveTg']) document.querySelectorAll(s).forEach(e => e.remove());
  const t = new Date().toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  document.getElementById('note').textContent = 'Снимок ' + t + ' МСК. Онлайн-сетка — по кнопке в боте.';
});
await page.waitForTimeout(500);
await page.screenshot({ path: out, type: 'jpeg', quality: 85, fullPage: true });
await browser.close();
