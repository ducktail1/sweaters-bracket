// Общая логика сетки: используется страницей и скриптом оповещений.
export const ROUNDS = ['1/16 финала', '1/8 финала', 'Четвертьфинал', 'Полуфинал', 'Финал'];
export const R = ROUNDS.length;

export function blank() {
  return { title: 'Турнирная сетка', teams: Array.from({ length: 32 }, (_, i) => 'Команда ' + (i + 1)), res: {} };
}

const num = v => (v === '' || v == null || isNaN(+v) ? null : Math.max(0, Math.floor(+v)));

export function clean(x) {
  const o = blank();
  if (!x || typeof x !== 'object') return o;
  if (typeof x.title === 'string') o.title = x.title.slice(0, 80);
  if (Array.isArray(x.teams)) o.teams = Array.from({ length: 32 }, (_, i) => (typeof x.teams[i] === 'string' ? x.teams[i].slice(0, 60) : ''));
  if (x.res && typeof x.res === 'object')
    for (const k in x.res) {
      const r = x.res[k];
      if (/^(\d-\d+|3rd)$/.test(k) && r && typeof r === 'object') o.res[k] = { a: num(r.a), b: num(r.b), w: r.w === 0 || r.w === 1 ? r.w : null };
    }
  return o;
}

function mk(S, id, A, B, first) {
  const r = S.res[id] || {};
  const m = { id, A, B, a: r.a ?? null, b: r.b ?? null, win: null, lose: null, wi: null, bye: false, ready: !!(A && B) };
  if (first && (A || B) && !(A && B)) { m.bye = true; m.wi = A ? 0 : 1; }
  else if (A && B) {
    if (r.w === 0 || r.w === 1) m.wi = r.w;
    else if (r.a != null && r.b != null && r.a !== r.b) m.wi = r.a > r.b ? 0 : 1;
  }
  if (m.wi != null) { m.win = m.wi ? B : A; m.lose = m.wi ? A : B; }
  return m;
}

// Все матчи: ключ "раунд-номер" (0-0 … 4-0) и "3rd".
export function compute(S) {
  const M = {};
  for (let r = 0; r < R; r++) {
    const n = 16 >> r;
    for (let i = 0; i < n; i++) {
      const id = r + '-' + i;
      let A, B;
      if (r === 0) { A = S.teams[2 * i]?.trim() || null; B = S.teams[2 * i + 1]?.trim() || null; }
      else { A = M[r - 1 + '-' + 2 * i].win; B = M[r - 1 + '-' + (2 * i + 1)].win; }
      M[id] = mk(S, id, A, B, r === 0);
    }
  }
  M['3rd'] = mk(S, '3rd', M['3-0'].lose, M['3-1'].lose, false);
  return M;
}

export const roundName = id => (id === '3rd' ? 'Матч за 3-е место' : ROUNDS[+id[0]]);

// Следующий матч, куда попадает победитель матча id.
export function nextId(id) {
  if (id === '3rd' || id === '4-0') return null;
  const [r, i] = id.split('-').map(Number);
  return r + 1 + '-' + (i >> 1);
}

// Сохраняем так, чтобы каждая команда и каждый результат были на своей строке (читаемая история в гите).
export function serialize(S) {
  const keys = Object.keys(S.res).sort((x, y) => {
    const k = s => (s === '3rd' ? 3.5 : +s.split('-')[0]) * 100 + (s === '3rd' ? 0 : +s.split('-')[1]);
    return k(x) - k(y);
  });
  const res = keys.map(k => '    ' + JSON.stringify(k) + ': ' + JSON.stringify(S.res[k])).join(',\n');
  return '{\n  "title": ' + JSON.stringify(S.title) + ',\n  "teams": [\n' +
    S.teams.map(t => '    ' + JSON.stringify(t)).join(',\n') + '\n  ],\n  "res": {' + (res ? '\n' + res + '\n  ' : '') + '}\n}\n';
}
