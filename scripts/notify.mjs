// Сравнивает bracket.json до и после коммита и шлёт новости в Telegram.
// Запуск: node scripts/notify.mjs <старый.json> <новый.json>
// Переменные: TELEGRAM_TOKEN, TELEGRAM_CHAT_ID, PAGE_URL. Без токена печатает сообщения в консоль.
import { readFileSync } from 'node:fs';
import { clean, compute, roundName, nextId, ROUNDS } from '../bracket.js';

const read = p => { try { return clean(JSON.parse(readFileSync(p, 'utf8'))); } catch { return null; } };
const prev = read(process.argv[2]);
const cur = read(process.argv[3]);
if (!cur) { console.log('Нет нового bracket.json'); process.exit(0); }

const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const b = s => '<b>' + esc(s) + '</b>';
const P = prev ? compute(prev) : null;
const C = compute(cur);
const msgs = [];

const pairs = r => {
  const n = 16 >> r, out = [];
  for (let i = 0; i < n; i++) { const m = C[r + '-' + i]; if (m.A && m.B) out.push(`${i + 1}. ${esc(m.A)} — ${esc(m.B)}`); else if (m.bye) out.push(`${i + 1}. ${esc(m.A || m.B)} — свободный проход`); }
  return out.join('\n');
};

// 1. Жеребьёвка: состав пар 1/16 изменился
const teamsChanged = !prev || cur.teams.some((t, i) => t !== prev.teams[i]);
if (teamsChanged && cur.teams.some(t => t.trim() && !/^Команда \d+$/.test(t))) {
  msgs.push(`🎲 ${b(cur.title)}: жеребьёвка готова\n\n${b('Пары 1/16 финала')}\n${pairs(0)}`);
}

// 2. Новые и исправленные результаты
const order = [];
for (let r = 0; r < ROUNDS.length; r++) for (let i = 0; i < (16 >> r); i++) order.push(r + '-' + i);
order.splice(order.indexOf('4-0'), 0, '3rd');

if (!teamsChanged) {
  for (const id of order) {
    const c = C[id], p = P?.[id];
    if (!c.ready || c.wi == null) continue;
    if (p && p.wi === c.wi && p.a === c.a && p.b === c.b && p.A === c.A && p.B === c.B) continue;
    const fix = p && p.wi != null ? ' (исправлено)' : '';
    const score = c.a != null && c.b != null ? ` ${c.a}:${c.b} ` : ' — ';
    let t = `${roundName(id)}${fix}\n${c.wi === 0 ? b(c.A) : esc(c.A)}${score}${c.wi === 1 ? b(c.B) : esc(c.B)}`;
    if (c.a === c.b && c.a != null) t += `\nПрошли дальше: ${b(c.win)}`;
    if (id === '4-0') t = `🏆 ${b(c.win)} — победитель турнира!\n\nФинал: ${esc(c.A)}${score}${esc(c.B)}`;
    else if (id === '3rd') t = `🥉 ${b(c.win)} — третье место\n\n${esc(c.A)}${score}${esc(c.B)}`;
    else {
      const n = C[nextId(id)];
      const opp = n.A === c.win ? n.B : n.A;
      t += `\n➡️ ${esc(c.win)} проходят дальше (${roundName(n.id)}). Соперник: ` + (opp ? b(opp) : 'пока неизвестен');
      if (id === '3-0' || id === '3-1') t += `\n${esc(c.lose)} сыграет за 3-е место`;
    }
    msgs.push(t);
  }
  // 3. Раунд завершён → пары следующего
  for (let r = 0; r < ROUNDS.length - 1; r++) {
    const done = S => { for (let i = 0; i < (16 >> r); i++) if (S[r + '-' + i].wi == null) return false; return true; };
    if (done(C) && !(P && done(P))) {
      let t = `✅ Раунд «${ROUNDS[r]}» завершён\n\n${b('Пары: ' + ROUNDS[r + 1])}\n${pairs(r + 1)}`;
      if (r === 3) t += `\n\n${b('За 3-е место')}\n${esc(C['3rd'].A)} — ${esc(C['3rd'].B)}`;
      msgs.push(t);
    }
  }
}

if (!msgs.length) { console.log('Новостей нет'); process.exit(0); }
const url = process.env.PAGE_URL;
const { TELEGRAM_TOKEN: tok, TELEGRAM_CHAT_ID: chat } = process.env;
for (let i = 0; i < msgs.length; i++) {
  let text = msgs[i];
  if (url && i === msgs.length - 1) text += `\n\n<a href="${esc(url)}">Сетка онлайн</a>`;
  if (!tok || !chat) { console.log('---\n' + text); continue; }
  const r = await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true })
  });
  if (!r.ok) { console.error('Telegram:', r.status, await r.text()); process.exitCode = 1; }
}
