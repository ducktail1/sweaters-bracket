// Новости турнира: сравнивает два состояния сетки и возвращает тексты для Telegram (HTML).
import { compute, roundName, nextId, order, rounds, finalId, semiIds } from './bracket.js';

export function news(prev, cur) {
  const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const b = s => '<b>' + esc(s) + '</b>';
  const P = prev ? compute(prev) : null;
  const C = compute(cur);
  const names = rounds(cur), R = names.length, final = finalId(cur);
  const msgs = [];

  const pairs = r => {
    const n = cur.teams.length >> (r + 1), out = [];
    for (let i = 0; i < n; i++) { const m = C[r + '-' + i]; if (m.A && m.B) out.push(`${i + 1}. ${esc(m.A)} — ${esc(m.B)}`); else if (m.bye) out.push(`${i + 1}. ${esc(m.A || m.B)} — свободный проход`); }
    return out.join('\n');
  };

  // 1. Жеребьёвка: состав пар первого круга изменился
  // Объявляем только саму жеребьёвку: закрытие регистрации без неё молчит.
  const teamsChanged = cur.drawn && (!prev || !prev.drawn || cur.teams.length !== prev.teams.length || cur.teams.some((t, i) => t !== prev.teams[i]));
  if (teamsChanged && cur.teams.some(t => t.trim() && !/^Команда \d+$/.test(t))) {
    msgs.push(`🎲 ${b(cur.title)}: жеребьёвка готова\n\n${b('Пары: ' + names[0])}\n${pairs(0)}`);
  }

  // 2. Новые и исправленные результаты
  if (!teamsChanged && cur.drawn) {
    for (const id of order(cur)) {
      const c = C[id], p = P?.[id];
      if (!c.ready || c.wi == null) continue;
      if (p && p.wi === c.wi && p.A === c.A && p.B === c.B) continue;
      const fix = p && p.wi != null ? ' (исправлено)' : '';
      let t = `${roundName(cur, id)}${fix}\n${c.wi === 0 ? b(c.A) : esc(c.A)} — ${c.wi === 1 ? b(c.B) : esc(c.B)}\nПобеда: ${b(c.win)}`;
      if (id === final) t = `🏆 ${b(c.win)} — победитель турнира!\n\nФинал: ${esc(c.A)} — ${esc(c.B)}`;
      else if (id === '3rd') t = `🥉 ${b(c.win)} — третье место\n\n${esc(c.A)} — ${esc(c.B)}`;
      else {
        const n = C[nextId(cur, id)];
        const opp = n.A === c.win ? n.B : n.A;
        t += `\n➡️ ${esc(c.win)} проходят дальше (${roundName(cur, n.id)}). Соперник: ` + (opp ? b(opp) : 'пока неизвестен');
        if (semiIds(cur).includes(id)) t += `\n${esc(c.lose)} сыграет за 3-е место`;
      }
      msgs.push(t);
    }
    // 3. Раунд завершён → пары следующего
    for (let r = 0; r < R - 1; r++) {
      const done = M => { for (let i = 0; i < (cur.teams.length >> (r + 1)); i++) if (M[r + '-' + i]?.wi == null) return false; return true; };
      if (done(C) && !(P && done(P))) {
        let t = `✅ Раунд «${names[r]}» завершён\n\n${b('Пары: ' + names[r + 1])}\n${pairs(r + 1)}`;
        if (r === R - 2) t += `\n\n${b('За 3-е место')}\n${esc(C['3rd'].A)} — ${esc(C['3rd'].B)}`;
        msgs.push(t);
      }
    }
  }


  return msgs;
}
