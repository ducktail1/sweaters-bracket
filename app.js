import { blank, clean, compute, serialize, ROUNDS, roundName, assign, queue, tableOf, draw } from './bracket.js';

// Где лежит bracket.json. На github.io берётся из адреса страницы.
const host = location.hostname.match(/^([^.]+)\.github\.io$/);
const OWNER = host ? host[1] : 'ducktail1';
const REPO = host ? (location.pathname.split('/')[1] || OWNER + '.github.io') : 'sweaters-bracket';
const FILE = 'bracket.json';
const BRANCH = 'main'; // ветка, с которой работает GitHub Pages
const API = `https://api.github.com/repos/${OWNER}/${REPO}/contents/${FILE}`;
const TK = 'sweaters-bracket-token';

const $ = i => document.getElementById(i);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} } };

let S = blank(), M = {}, token = store.get(TK), loaded = false, busy = false, q = '', hist = [], lastOk = 0;

// ---------- отрисовка ----------
function team(name, score, cls) {
  const hl = q && name && name.toLowerCase().includes(q) ? ' hl' : '';
  return `<div class="t ${cls}${hl}"><span class="n">${name ? esc(name) : '—'}</span><span class="s">${score == null ? '' : score}</span></div>`;
}
function box(m, label) {
  const st = i => (m.wi == null ? '' : m.wi === i ? 'w' : 'l');
  const inner = m.bye ? team(m.A || m.B, '', 'w') + team(null, '', 'e')
    : team(m.A, m.a, m.A ? st(0) : 'e') + team(m.B, m.b, m.B ? st(1) : 'e');
  const tb = tableOf(S, m.id);
  const al = esc(`${label}: ${m.A || 'ожидается'} против ${m.B || 'ожидается'}` + (tb ? `, стол ${tb}` : ''));
  const tag = tb ? `<div class="tb">Стол ${tb}</div>` : '';
  return token && m.ready
    ? `<button class="m${m.wi != null ? ' done' : ''}${tb ? ' live' : ''}" data-id="${m.id}" aria-label="${al}">${tag}${inner}</button>`
    : `<div class="m${m.wi != null ? ' done' : ''}${tb ? ' live' : ''}" aria-label="${al}">${tag}${inner}</div>`;
}
function render() {
  M = compute(S);
  $('ttl').textContent = S.title || 'Турнирная сетка';
  document.title = (S.title || 'Турнирная сетка') + ' · The Sweaters';
  let h = '';
  for (let r = 0; r < ROUNDS.length - 1; r++) {
    const n = 16 >> r; let done = 0;
    for (let i = 0; i < n; i++) if (M[r + '-' + i].wi != null) done++;
    h += `<div><div class="rh">${ROUNDS[r]}<span>${done} из ${n}</span></div><div class="col${r === 0 ? ' first' : ''}">`;
    for (let i = 0; i < n; i++) h += `<div class="slot">${box(M[r + '-' + i], ROUNDS[r] + ' ' + (i + 1))}</div>`;
    h += '</div></div>';
  }
  const f = M['4-0'], t = M['3rd'];
  h += `<div><div class="rh">Финал</div><div class="col last side" style="justify-content:center">
    <div class="final">${box(f, 'Финал')}</div>
    <div class="cup"><div class="lbl">Чемпион</div><div class="nm">${f.win ? esc(f.win) : '—'}</div></div>
    <div><div class="rh" style="font-size:14px">За 3-е место</div>${box(t, 'Матч за 3-е место')}</div>
    ${t.win ? `<div class="cup" style="border-color:var(--line)"><div class="lbl">3-е место</div><div class="nm" style="font-size:18px">${esc(t.win)}</div></div>` : ''}
  </div></div>`;
  $('rounds').innerHTML = h;
  const on = Object.entries(S.tables.on).sort((a, b) => a[0] - b[0]);
  const nx = queue(S, M).slice(0, 4);
  $('live').hidden = !on.length && !nx.length;
  $('live').innerHTML = on.map(([t, id]) => `<div class="q"><span class="qt">Стол ${t}</span>${esc(M[id].A)} — ${esc(M[id].B)}</div>`).join('') +
    nx.map((id, i) => `<div class="q nx"><span class="qt">${i ? 'Потом' : 'Следующие'}</span>${esc(M[id].A)} — ${esc(M[id].B)}</div>`).join('');
  $('champ').hidden = !f.win; $('champName').textContent = f.win || '';
  $('editTeams').hidden = !token;
  $('undo').hidden = !token || !hist.length;
  $('login').textContent = token ? 'Организатор ✓' : 'Организатор';
  $('note').textContent = token
    ? 'Нажмите на матч, чтобы вписать счёт. Победитель проходит дальше сам. При ничьей отметьте, кто прошёл. Сохранение уходит в GitHub, зрители увидят его примерно через минуту.'
    : 'Сетка обновляется сама каждые 20 секунд.';
  status();
}
function status(msg, kind) {
  let cur = null;
  for (let r = 0; r < ROUNDS.length && cur == null; r++) for (let i = 0; i < (16 >> r); i++) { const m = M[r + '-' + i]; if (m.ready && m.wi == null) { cur = r; break; } }
  const f = M['4-0'];
  $('dot').className = 'sync' + (kind === 'busy' ? ' busy' : kind === 'off' || !loaded ? ' off' : '');
  $('stText').innerHTML = msg ? esc(msg) : S.regOpen ? `Идёт регистрация: <b>${S.teams.filter(Boolean).length} из 32</b> команд. Пары появятся после жеребьёвки.` : f?.win ? '<b>Турнир завершён.</b>' : cur != null ? `Сейчас идёт: <b>${ROUNDS[cur]}</b>` : '';
}

// ---------- чтение ----------
async function pull() {
  if (busy || document.querySelector('dialog[open]')) return;
  try {
    const r = await fetch(`${FILE}?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    const x = clean(await r.json());
    // Не откатываемся на старую копию с сервера сразу после своего сохранения.
    if (Date.now() - lastOk < 90000 && serialize(x) !== serialize(S)) return;
    S = x; loaded = true; render();
  } catch (e) { if (!loaded) { loaded = true; render(); } status('Нет связи, показываю последнюю загруженную сетку', 'off'); }
}

// ---------- запись в GitHub ----------
const b64e = s => { const u = new TextEncoder().encode(s); let b = ''; for (let i = 0; i < u.length; i += 0x8000) b += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(b); };
const b64d = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\\n/g, '')), c => c.charCodeAt(0)));
const gh = (url, opt = {}) => fetch(url, { ...opt, headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(opt.headers || {}) }, cache: 'no-store' });

async function readRemote() {
  const r = await gh(API + '?ref=' + BRANCH + '&t=' + Date.now());
  if (r.status === 404) return { sha: null, S: blank() };
  if (!r.ok) throw new Error(r.status === 401 ? 'Токен не подходит' : 'GitHub ответил ' + r.status);
  const j = await r.json();
  return { sha: j.sha, S: clean(JSON.parse(b64d(j.content))) };
}

// change(state) меняет копию свежего состояния. При конфликте читаем заново и повторяем.
async function commit(change, message) {
  busy = true; status('Сохраняю…', 'busy');
  try {
    for (let n = 0; n < 4; n++) {
      const { sha, S: remote } = await readRemote();
      const before = JSON.parse(JSON.stringify(remote));
      change(remote);
      assign(remote);
      const body = { message, content: b64e(serialize(remote)), branch: BRANCH };
      if (sha) body.sha = sha;
      const r = await gh(API, { method: 'PUT', body: JSON.stringify(body) });
      if (r.ok) { hist.push(before); if (hist.length > 30) hist.shift(); S = remote; lastOk = Date.now(); render(); status('Сохранено'); return true; }
      if (r.status === 409 || r.status === 422) continue;
      throw new Error(r.status === 401 || r.status === 403 ? 'Нет прав на запись: проверьте токен' : 'GitHub ответил ' + r.status);
    }
    throw new Error('Не удалось сохранить: кто-то сохраняет одновременно. Попробуйте ещё раз.');
  } catch (e) { status(e.message, 'off'); return false; }
  finally { busy = false; }
}

// ---------- матч ----------
let cur = null;
$('rounds').addEventListener('click', e => {
  const b = e.target.closest('button.m'); if (!b || !token || busy) return;
  cur = M[b.dataset.id]; if (!cur) return;
  $('mTitle').textContent = roundName(cur.id);
  for (const [i, v] of [['lA', cur.A], ['lB', cur.B], ['pA', cur.A], ['pB', cur.B]]) $(i).textContent = v;
  $('sA').value = cur.a ?? ''; $('sB').value = cur.b ?? '';
  const w = S.res[cur.id]?.w;
  (w === 0 ? $('w0') : w === 1 ? $('w1') : $('wAuto')).checked = true;
  $('err').textContent = '';
  $('dlgM').showModal(); $('sA').focus(); $('sA').select();
});
$('mCancel').onclick = () => $('dlgM').close();
const num = v => (v === '' || isNaN(+v) ? null : Math.max(0, Math.floor(+v)));
async function saveMatch(val) {
  const m = cur, label = val ? `${m.A} ${val.a ?? '-'}:${val.b ?? '-'} ${m.B}` : `очищен матч ${m.A} — ${m.B}`;
  $('mSave').disabled = true;
  // Сохраняем по составу команд: если сетка у кого-то уже поменялась, не пишем счёт в чужой матч.
  const ok = await commit(st => {
    const c = compute(st)[m.id];
    if (c.A !== m.A || c.B !== m.B) throw new Error('Пара в этом матче уже изменилась, обновите страницу');
    if (val) st.res[m.id] = val; else delete st.res[m.id];
  }, `${roundName(m.id)}: ${label}`);
  $('mSave').disabled = false;
  if (ok) $('dlgM').close(); else $('err').textContent = $('stText').textContent;
}
$('mClear').onclick = () => saveMatch(null);
$('fM').addEventListener('submit', e => {
  e.preventDefault();
  const a = num($('sA').value), b = num($('sB').value);
  const wv = document.querySelector('input[name=w]:checked').value, w = wv === 'auto' ? null : +wv;
  if (w == null && a != null && b != null && a === b) return ($('err').textContent = 'Ничья: отметьте, кто прошёл дальше.');
  if (w == null && (a == null) !== (b == null)) return ($('err').textContent = 'Впишите счёт обеих команд.');
  saveMatch(a == null && b == null && w == null ? null : { a, b, w });
});

// ---------- команды ----------
function countT() {
  const l = $('tList').value.split('\n');
  $('tCount').textContent = `Команд: ${l.slice(0, 32).filter(x => x.trim()).length} из 32` + (l.slice(32).some(x => x.trim()) ? ' · строки после 32-й не войдут' : '');
}
$('editTeams').onclick = () => { $('tName').value = S.title; $('tList').value = S.teams.join('\n').replace(/\n+$/, ''); $('tErr').textContent = ''; countT(); $('dlgT').showModal(); };
$('tList').addEventListener('input', countT);
$('tCancel').onclick = () => $('dlgT').close();
$('tShuffle').onclick = () => { $('tList').value = draw($('tList').value.split('\n')).join('\n').replace(/\n+$/, ''); countT(); };
$('fT').addEventListener('submit', async e => {
  e.preventDefault();
  const l = $('tList').value.split('\n');
  const teams = Array.from({ length: 32 }, (_, i) => (l[i] || '').trim().slice(0, 60));
  const title = $('tName').value.trim().slice(0, 80) || 'Турнирная сетка';
  const ok = await commit(st => {
    if (teams.some((x, i) => x !== st.teams[i])) { st.res = {}; st.tables.on = {}; }
    st.teams = teams; st.title = title; st.regOpen = false;
  }, 'Команды и жеребьёвка');
  if (ok) $('dlgT').close(); else $('tErr').textContent = $('stText').textContent;
});
$('undo').onclick = async () => {
  const p = hist[hist.length - 1]; if (!p || busy) return;
  const ok = await commit(st => { st.title = p.title; st.teams = p.teams; st.res = p.res; }, 'Отмена последнего изменения');
  if (ok) { hist.pop(); hist.pop(); render(); }
};
$('find').addEventListener('input', e => { q = e.target.value.trim().toLowerCase(); render(); });

// ---------- вход ----------
$('login').onclick = () => { $('tok').value = ''; $('lErr').textContent = ''; $('lOut').hidden = !token; $('dlgL').showModal(); $('tok').focus(); };
$('lCancel').onclick = () => $('dlgL').close();
$('lOut').onclick = () => { token = null; store.set(TK, null); hist = []; $('dlgL').close(); render(); };
$('fL').addEventListener('submit', async e => {
  e.preventDefault();
  const t = $('tok').value.trim(); if (!t) return;
  const old = token; token = t;
  try {
    const r = await gh(`https://api.github.com/repos/${OWNER}/${REPO}`);
    const j = r.ok ? await r.json() : null;
    if (!j?.permissions?.push) throw new Error();
    store.set(TK, t); $('dlgL').close(); render();
  } catch { token = old; $('lErr').textContent = 'Этот токен не даёт записи в ' + OWNER + '/' + REPO + '.'; }
});

render();
pull();
setInterval(pull, 20000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) pull(); });
