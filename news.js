// Новости турнира: сравнивает два состояния сетки и возвращает тексты для Telegram (HTML).
import { compute, roundName, nextId, ROUNDS } from './bracket.js';

export function news(prev, cur) {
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
  const teamsChanged = !cur.regOpen && (!prev || prev.regOpen || cur.teams.some((t, i) => t !== prev.teams[i]));
  if (teamsChanged && cur.teams.some(t => t.trim() && !/^Команда \d+$/.test(t))) {
    msgs.push(`🎲 ${b(cur.title)}: жеребьёвка готова\n\n${b('Пары 1/16 финала')}\n${pairs(0)}`);
  }

  // 2. Новые и исправленные результаты
  const order = [];
  for (let r = 0; r < ROUNDS.length; r++) for (let i = 0; i < (16 >> r); i++) order.push(r + '-' + i);
  order.splice(order.indexOf('4-0'), 0, '3rd');

  if (!teamsChanged && !cur.regOpen) {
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


  return msgs;
}
