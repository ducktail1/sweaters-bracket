// Общая логика сетки: используется страницей и скриптом оповещений.
export const ROUNDS = ['1/16 финала', '1/8 финала', 'Четвертьфинал', 'Полуфинал', 'Финал'];
export const R = ROUNDS.length;

export function blank() {
  return { title: 'Турнирная сетка', teams: Array(32).fill(''), res: {}, regOpen: true, drawn: false, tables: { n: 4, on: {} }, renamed: {} };
}

const num = v => (v === '' || v == null || isNaN(+v) ? null : Math.max(0, Math.floor(+v)));

export function clean(x) {
  const o = blank();
  if (!x || typeof x !== 'object') return o;
  if (typeof x.title === 'string') o.title = x.title.slice(0, 80);
  if (Array.isArray(x.teams)) o.teams = Array.from({ length: 32 }, (_, i) => (typeof x.teams[i] === 'string' ? x.teams[i].slice(0, 60) : ''));
  if (typeof x.regOpen === 'boolean') o.regOpen = x.regOpen;
  // Прошла ли жеребьёвка. До неё состав и число команд видит только организатор. В старых файлах поля нет: закрыта регистрация = жеребьёвка была.
  o.drawn = typeof x.drawn === 'boolean' ? x.drawn : !o.regOpen;
  if (x.tables && typeof x.tables === 'object') {
    o.tables.n = Math.min(16, Math.max(1, Math.floor(+x.tables.n) || 4));
    const on = x.tables.on && typeof x.tables.on === 'object' ? x.tables.on : {};
    for (const k in on) if (+k >= 1 && +k <= o.tables.n && /^(\d-\d+|3rd)$/.test(on[k])) o.tables.on[+k] = on[k];
  }
  // Переименования с сайта: старое имя → новое. По ним бот находит капитана переименованной команды.
  if (x.renamed && typeof x.renamed === 'object')
    for (const [k, v] of Object.entries(x.renamed).slice(-100)) if (typeof v === 'string' && k !== v) o.renamed[k.slice(0, 60)] = v.slice(0, 60);
  if (x.res && typeof x.res === 'object')
    for (const k in x.res) {
      const r = x.res[k];
      if (/^(\d-\d+|3rd)$/.test(k) && r && typeof r === 'object') o.res[k] = { a: num(r.a), b: num(r.b), w: r.w === 0 || r.w === 1 ? r.w : null };
    }
  // Есть результаты — значит, жеребьёвка была: сетку видят все, регистрация закрыта (защита от случайного «Открыть регистрацию»).
  if (Object.keys(o.res).length) { o.drawn = true; o.regOpen = false; }
  return o;
}

// Есть ли в ветке матча (раунд r, номер i) хоть одна команда из первого круга.
function alive(S, r, i) {
  const w = 2 << r;
  for (let k = i * w; k < i * w + w; k++) if (S.teams[k]?.trim()) return true;
  return false;
}

function mk(S, id, A, B, first) {
  const r = S.res[id] || {};
  const m = { id, A, B, a: r.a ?? null, b: r.b ?? null, win: null, lose: null, wi: null, bye: false, ready: !!(A && B) };
  const [rr, ii] = id === '3rd' ? [] : id.split('-').map(Number);
  // Пустая ветка соперника: команда проходит дальше без игры (и в первом круге, и позже).
  const deadA = first ? !A : id !== '3rd' && !alive(S, rr - 1, 2 * ii);
  const deadB = first ? !B : id !== '3rd' && !alive(S, rr - 1, 2 * ii + 1);
  if (A && !B && deadB) { m.bye = true; m.wi = 0; }
  else if (B && !A && deadA) { m.bye = true; m.wi = 1; }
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
    S.teams.map(t => '    ' + JSON.stringify(t)).join(',\n') + '\n  ],\n  "regOpen": ' + JSON.stringify(S.regOpen ?? true) +
    ',\n  "drawn": ' + JSON.stringify(!!S.drawn) +
    ',\n  "tables": ' + JSON.stringify(S.tables ?? { n: 4, on: {} }) +
    ',\n  "renamed": ' + JSON.stringify(S.renamed ?? {}) +
    ',\n  "res": {' + (res ? '\n' + res + '\n  ' : '') + '}\n}\n';
}

// Порядок игры: раунд за раундом, матч за 3-е место перед финалом.
export const ORDER = (() => {
  const o = [];
  for (let r = 0; r < R - 1; r++) for (let i = 0; i < 16 >> r; i++) o.push(r + '-' + i);
  return [...o, '3rd', '4-0'];
})();

// Матчи, которые можно играть сейчас и которые ещё не на столе.
export function queue(S, M = compute(S)) {
  const busy = new Set(Object.values(S.tables.on));
  return ORDER.filter(id => M[id].ready && M[id].wi == null && !busy.has(id));
}

// Освобождает столы с сыгранными матчами и сажает следующих из очереди. Возвращает [[стол, матч], …] новых.
export function assign(S) {
  if (S.regOpen) { S.tables.on = {}; return []; } // до жеребьёвки за столы не сажаем
  const M = compute(S), on = S.tables.on, added = [];
  for (const k in on) { const m = M[on[k]]; if (!m || !m.ready || m.wi != null || +k > S.tables.n) delete on[k]; }
  const q = queue(S, M);
  for (let t = 1; t <= S.tables.n && q.length; t++) if (!on[t]) { on[t] = q.shift(); added.push([t, on[t]]); }
  return added;
}

export function tableOf(S, id) { for (const k in S.tables.on) if (S.tables.on[k] === id) return +k; return null; }

// Пустые места равномерно: сначала по одной команде в каждую пару, потом вторые.
export function draw(names) {
  const l = names.map(x => x.trim()).filter(Boolean).slice(0, 32);
  for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; }
  // Пары заполняются вразброс (0, 8, 4, 12, …), чтобы команды и пропуски делились поровну между половинами сетки.
  const rev = p => ((p & 1) << 3) | ((p & 2) << 1) | ((p & 4) >> 1) | ((p & 8) >> 3);
  const out = Array(32).fill(''); let k = 0;
  for (let p = 0; p < 16 && k < l.length; p++) out[2 * rev(p)] = l[k++];
  for (let p = 0; p < 16 && k < l.length; p++) out[2 * rev(p) + 1] = l[k++];
  return out;
}

// Нынешнее имя команды по имени, под которым её знает бот (с учётом переименований); null, если команды больше нет.
export function teamOf(S, name) {
  let n = name;
  for (let i = 0; i < 20 && n && S.renamed?.[n]; i++) n = S.renamed[n];
  return n && S.teams.includes(n) ? n : null;
}

// Изменения организатора с сайта. Одна и та же логика для сайта и для бота. Возвращает текст ошибки или null.
export function applyOp(st, op) {
  if (op.type === 'result') {
    const id = String(op.id || '');
    if (!/^(\d-\d+|3rd)$/.test(id)) return 'Неизвестный матч';
    const m = compute(st)[id];
    if (!m || m.A !== op.A || m.B !== op.B) return 'Пара в этом матче уже изменилась, обновите страницу';
    if (op.val) st.res[id] = clean({ res: { [id]: op.val } }).res[id]; else delete st.res[id];
    return null;
  }
  if (op.type === 'teams') {
    const teams = Array.from({ length: 32 }, (_, i) => String(op.teams?.[i] ?? '').trim().slice(0, 60));
    if (teams.some((x, i) => x !== st.teams[i])) { st.res = {}; st.tables.on = {}; }
    st.teams = teams;
    st.title = String(op.title || '').trim().slice(0, 80) || 'Турнирная сетка';
    if (op.close !== false) { st.regOpen = false; st.drawn = true; }
    return null;
  }
  if (op.type === 'add') {
    const name = String(op.name || '').replace(/\s+/g, ' ').trim();
    if (name.length < 2 || name.length > 40) return 'Название от 2 до 40 символов';
    if (!st.regOpen || Object.keys(st.res).length) return 'Жеребьёвка уже прошла. Добавьте команду через «Команды и жеребьёвка».';
    if (st.teams.some(t => t && t.toLowerCase() === name.toLowerCase())) return 'Такая команда уже есть';
    const i = st.teams.findIndex(t => !t);
    if (i < 0) return 'Все 32 места заняты';
    st.teams[i] = name;
    return null;
  }
  if (op.type === 'rename') {
    const from = String(op.from || ''), to = String(op.to || '').replace(/\s+/g, ' ').trim();
    const i = st.teams.indexOf(from);
    if (!from || i < 0) return 'Такой команды уже нет, обновите страницу';
    if (to.length < 2 || to.length > 40) return 'Название от 2 до 40 символов';
    if (to === from) return null;
    if (st.teams.some((t, j) => j !== i && t && t.toLowerCase() === to.toLowerCase())) return 'Такая команда уже есть';
    st.teams[i] = to; // результаты привязаны к месту в сетке, поэтому сохраняются
    st.renamed = { ...(st.renamed || {}), [from]: to };
    delete st.renamed[to];
    return null;
  }
  if (op.type === 'remove') {
    const i = st.teams.indexOf(String(op.name || ''));
    if (i < 0) return 'Такой команды уже нет, обновите страницу';
    if (!st.regOpen || Object.keys(st.res).length) return 'После жеребьёвки команду не удалить. Если она не пришла, отметьте победителем соперника.';
    st.teams[i] = '';
    return null;
  }
  if (op.type === 'tables') {
    const n = Math.floor(+op.n);
    if (!(n >= 1 && n <= 16)) return 'Столов может быть от 1 до 16';
    st.tables.n = n;
    return null;
  }
  if (op.type === 'restore') {
    const p = clean(op.state);
    st.title = p.title; st.teams = p.teams; st.res = p.res; st.regOpen = p.regOpen; st.drawn = p.drawn; st.tables = p.tables; st.renamed = p.renamed;
    return null;
  }
  return 'Неизвестное действие';
}

export function opMessage(op) {
  if (op.type === 'result') return `${roundName(op.id)}: ${op.val ? 'победа ' + (op.val.w ? op.B : op.A) : 'результат стёрт'} (${op.A} — ${op.B}, сайт)`;
  if (op.type === 'teams') return 'Команды и жеребьёвка (сайт)';
  if (op.type === 'add') return `Регистрация: ${op.name} (сайт)`;
  if (op.type === 'tables') return `Столов: ${op.n} (сайт)`;
  if (op.type === 'rename') return `Переименование: ${op.from} → ${op.to} (сайт)`;
  if (op.type === 'remove') return `Удалена команда: ${op.name} (сайт)`;
  return 'Отмена последнего изменения (сайт)';
}
