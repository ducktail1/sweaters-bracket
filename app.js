import { blank, clean, compute, serialize, rounds, finalId, roundName, queue, tableOf, draw, assign, applyOp, opMessage, sizeFor, MAX_TEAMS } from './bracket.js?v=25';

const FILE = 'bracket.json';
const TK = 'sweaters-bracket-password';
// config.json: api — адрес воркера бота (его записывает деплой), key — GitHub-токен, зашифрованный паролем организатора.
let API_URL = '', CFG = {}, ghToken = null, cfgReady = null;
const host = location.hostname.match(/^([^.]+)\.github\.io$/);
const OWNER = host ? host[1] : 'ducktail1';
const REPO = host ? (location.pathname.split('/')[1] || OWNER + '.github.io') : 'sweaters-bracket';
const BRANCH = 'main';
const GH = `https://api.github.com/repos/${OWNER}/${REPO}`;

const $ = i => document.getElementById(i);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} } };

let S = blank(), M = {}, token = store.get(TK) /* пароль организатора */, loaded = false, busy = false, q = '', hist = [], lastOk = 0;

// ---------- отрисовка ----------
const MY = 'sweaters-bracket-my-team';
let my = store.get(MY) || '';
// Ссылка из бота: ?team=Название — сразу подсвечиваем команду капитана и запоминаем её.
{ const t = new URLSearchParams(location.search).get('team');
  if (t) { my = t.trim().slice(0, 60); store.set(MY, my); history.replaceState(null, '', location.pathname); } }
function team(name, cls, live, bye) {
  const hl = (q && name && name.toLowerCase().includes(q) ? ' hl' : '') + (my && name === my ? ' me' : '') + (live && name ? ' play' : '');
  return `<div class="t ${cls}${hl}"><span class="n">${name ? esc(name) : '—'}</span><span class="s">${cls === 'w' && !bye ? '✓' : ''}</span></div>`;
}
function box(m, label) {
  const st = i => (m.wi == null ? '' : m.wi === i ? 'w' : 'l');
  const tb = tableOf(S, m.id), lv = !!tb && m.ready && m.wi == null;
  const inner = m.bye ? team(m.A || m.B, 'w', false, true) + team(null, 'e')
    : team(m.A, m.A ? st(0) : 'e', lv) + team(m.B, m.B ? st(1) : 'e', lv);
  const al = esc(`${label}: ${m.A || 'ожидается'} против ${m.B || 'ожидается'}` + (tb ? `, стол ${tb}` : ''));
  const qi = !lv && S.drawn && m.ready && m.wi == null ? QN.indexOf(m.id) : -1, nx = qi >= 0;
  const tag = lv ? `<div class="tb" title="Стол ${tb}"><small>стол</small>${tb}</div>` : nx ? `<div class="tq" title="В очереди"><i>⏳</i>${qi + 1}</div>` : '';
  const mine = my && (m.A === my || m.B === my) ? ' mine' : '';
  return token && m.ready
    ? `<button class="m${m.wi != null ? ' done' : ''}${lv ? ' live' : ''}${nx ? ' nxt' : ''}${mine}" data-id="${m.id}" aria-label="${al}">${tag}${inner}</button>`
    : `<div class="m${m.wi != null ? ' done' : ''}${lv ? ' live' : ''}${nx ? ' nxt' : ''}${mine}" aria-label="${al}">${tag}${inner}</div>`;
}
let QN = [];
const LC = 'sweaters-bracket-live-closed'; // свёрнут ли блок столов и очереди

function render() {
  // До жеребьёвки зрители видят пустую сетку: кто и сколько зарегистрировалось, знает только организатор.
  const V = S.drawn || token ? S : blank(), names = rounds(V), R = names.length, size = V.teams.length;
  M = compute(V.teams === S.teams ? S : { ...S, teams: V.teams, res: {} }); QN = queue(S, M).slice(0, S.tables.n); // метим только ближайшие: по одному на каждый стол
  $('ttl').textContent = S.title || 'Турнирная сетка';
  document.title = (S.title || 'Турнирная сетка') + ' · The Sweaters';
  let h = '';
  for (let r = 0; r < R - 1; r++) {
    const n = size >> (r + 1); let done = 0;
    for (let i = 0; i < n; i++) if (M[r + '-' + i].wi != null) done++;
    h += `<div><div class="rh">${names[r]}<span>${done} из ${n}</span></div><div class="col${r === 0 ? ' first' : ''}">`;
    for (let i = 0; i < n; i++) h += `<div class="slot">${box(M[r + '-' + i], names[r] + ' ' + (i + 1))}</div>`;
    h += '</div></div>';
  }
  const f = M[finalId(V)], t = M['3rd'];
  h += `<div><div class="rh">Финал</div><div class="col last side" style="justify-content:center">
    <div class="final">${box(f, 'Финал')}</div>
    <div class="cup"><div class="lbl">Чемпион</div><div class="nm">${f.win ? esc(f.win) : '—'}</div></div>
    <div><div class="rh" style="font-size:14px">За 3-е место</div>${box(t, 'Матч за 3-е место')}</div>
    ${t.win ? `<div class="cup" style="border-color:var(--line)"><div class="lbl">3-е место</div><div class="nm" style="font-size:18px">${esc(t.win)}</div></div>` : ''}
  </div></div>`;
  // Ширина и высота сетки зависят от её размера.
  $('rounds').style.setProperty('--cols', R - 1);
  $('rounds').style.setProperty('--rows', size / 2);
  $('rounds').dataset.base = (R - 1) * 238 + 228;
  $('sub').textContent = 'Moscow Beer Pong Club' + (S.drawn || token ? ` · сетка на ${size} команды` : '').replace('128 команды', '128 команд');
  $('rounds').innerHTML = h;
  // Все столы по номерам: кто играет или «свободен». Пока идёт регистрация — только организатору.
  const nx = S.drawn ? QN : []; // следующих столько же, сколько столов
  const showT = S.drawn || !!token;
  const tbl = [];
  for (let t = 1; t <= S.tables.n; t++) {
    const id = S.tables.on[t];
    tbl.push(id && M[id]?.ready ? `<div class="q"><span class="qt">Стол ${t}</span>${esc(M[id].A)} — ${esc(M[id].B)}</div>` : `<div class="q free"><span class="qt">Стол ${t}</span>свободен</div>`);
  }
  const closed = store.get(LC) === '1';
  $('liveTg').hidden = !showT;
  $('liveTg').textContent = closed ? 'Очередь ▾' : 'Свернуть ▴';
  $('liveTg').setAttribute('aria-expanded', String(!closed));
  $('live').hidden = !showT || closed;
  $('live').innerHTML = (showT ? tbl.join('') : '') +
    (token ? `<button class="q tset" id="tablesBtn">Столов: ${S.tables.n} · изменить</button>` : '') +
    nx.map((id, i) => `<div class="q nx"><span class="qt">⏳ ${i + 1}</span>${esc(M[id].A)} — ${esc(M[id].B)}</div>`).join('');
  $('champ').hidden = !f.win; $('champName').textContent = f.win || '';
  fillMy();
  $('editTeams').hidden = !token;
  $('addTeam').hidden = !token || !S.regOpen;
  $('editTeam').hidden = !token || !S.teams.some(Boolean);
  $('login').hidden = !token;
  $('undo').hidden = !token || !hist.length;
  $('note').textContent = token
    ? 'Нажмите на матч и выберите победителя, он пройдёт дальше сам. Зрители увидят изменение примерно через 20 секунд.'
    : 'Сетка обновляется сама каждые 20 секунд.';
  status();
}
function status(msg, kind) {
  let cur = null;
  const V = S.drawn || token ? S : blank(), names = rounds(V);
  for (let r = 0; r < names.length && cur == null; r++) for (let i = 0; i < (V.teams.length >> (r + 1)); i++) { const m = M[r + '-' + i]; if (m.ready && m.wi == null) { cur = r; break; } }
  const f = M[finalId(V)];
  $('dot').className = 'sync' + (kind === 'busy' ? ' busy' : kind === 'off' || !loaded ? ' off' : '');
  $('stText').innerHTML = msg ? esc(msg) : !S.drawn ? (S.regOpen ? 'Идёт регистрация.' : 'Регистрация закрыта.') + (token ? ` Команд: <b>${S.teams.filter(Boolean).length}</b>, сетка на ${sizeFor(S.teams.filter(Boolean).length)}.` : '') + ' Пары появятся после жеребьёвки.' : f?.win ? '<b>Турнир завершён.</b>' : cur != null ? `Сейчас идёт: <b>${names[cur]}</b>` : '';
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

// ---------- шифрование токена паролем ----------
const te = new TextEncoder(), td = new TextDecoder();
const b64 = u => { let x = ''; for (let i = 0; i < u.length; i += 0x8000) x += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(x); };
const unb64 = x => Uint8Array.from(atob(String(x).replace(/\s/g, '')), c => c.charCodeAt(0));
async function pwKey(pw, salt) {
  const base = await crypto.subtle.importKey('raw', te.encode(pw), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 310000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function seal(text, pw) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await pwKey(pw, salt), te.encode(text)));
  return { v: 1, salt: b64(salt), iv: b64(iv), data: b64(data) };
}
async function unseal(k, pw) {
  try { return td.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(k.iv) }, await pwKey(pw, unb64(k.salt)), unb64(k.data))); }
  catch { return null; }
}

// ---------- GitHub напрямую (когда бот ещё не подключён) ----------
const gh = (path, opt = {}, tok = ghToken) => fetch(GH + path, { ...opt, cache: 'no-store', headers: { Authorization: 'Bearer ' + tok, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } });
const toB64 = t => b64(te.encode(t)), fromB64 = x => td.decode(unb64(x));
async function ghRead(path, tok) {
  const r = await gh(`/contents/${path}?ref=${BRANCH}&t=${Date.now()}`, {}, tok);
  if (r.status === 404) return { sha: null, text: null };
  if (!r.ok) throw new Error(r.status === 401 ? 'GitHub-токен не подходит' : 'GitHub ответил ' + r.status);
  const j = await r.json(); return { sha: j.sha, text: fromB64(j.content) };
}
async function ghWrite(path, text, sha, message, tok) {
  const body = { message, content: toB64(text), branch: BRANCH }; if (sha) body.sha = sha;
  const r = await gh('/contents/' + path, { method: 'PUT', body: JSON.stringify(body) }, tok);
  if (r.ok) return true;
  if (r.status === 409 || r.status === 422) return false;
  throw new Error(r.status === 401 || r.status === 403 ? 'Нет прав на запись: проверьте токен' : 'GitHub ответил ' + r.status);
}
async function ghCommit(op) {
  for (let n = 0; n < 4; n++) {
    const { sha, text } = await ghRead(FILE);
    const st = clean(text ? JSON.parse(text) : null);
    const err = applyOp(st, op); if (err) throw new Error(err);
    assign(st);
    if (await ghWrite(FILE, serialize(st), sha, opMessage(op, st))) return { state: st };
  }
  throw new Error('Кто-то сохраняет одновременно, попробуйте ещё раз');
}

// ---------- запись через воркер бота ----------
async function call(op, password = token) {
  if (!API_URL) throw new Error('Бот ещё не подключён');
  let r;
  try { r = await fetch(API_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password, op }) }); }
  catch { const e = new Error('Нет связи с ботом'); e.net = true; throw e; }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Ошибка ' + r.status);
  return j;
}
// Если воркер недоступен (например, *.workers.dev не открывается у оператора), пишем в GitHub напрямую
// зашифрованным ключом из config.json: бот раз в минуту подхватит изменения и разошлёт новости.
let apiDown = false;
async function viaKey(pw = token) {
  if (!ghToken) ghToken = CFG.key ? await unseal(CFG.key, pw) : null;
  if (!ghToken) throw new Error('Неверный пароль');
}
async function send(op) {
  if (API_URL && !apiDown) {
    try { return await call(op); }
    catch (e) { if (!e.net || !CFG.key) throw e; apiDown = true; }
  }
  await viaKey();
  return ghCommit(op);
}

let phoneWarn = '';
async function commit(op) {
  busy = true; status('Сохраняю…', 'busy');
  try {
    const before = JSON.parse(JSON.stringify(S));
    const j = await send(op);
    if (op.type !== 'restore') { hist.push(before); if (hist.length > 30) hist.shift(); }
    if (j.state) S = clean(j.state);
    lastOk = Date.now(); render(); status('Сохранено');
    // Запись напрямую в GitHub (бот недоступен) телефон не сохраняет: репозиторий публичный.
    phoneWarn = op.phone ? (apiDown || !API_URL ? 'Телефон не сохранён: нет связи с ботом.' : j.warn || '') : '';
    return true;
  } catch (e) {
    if (/пароль|токен/i.test(e.message)) { token = null; ghToken = null; store.set(TK, null); render(); }
    status(e.message, 'off'); return false;
  } finally { busy = false; }
}

// ---------- матч ----------
let cur = null;
$('rounds').addEventListener('click', e => {
  const b = e.target.closest('button.m'); if (!b || !token || busy) return;
  cur = M[b.dataset.id]; if (!cur) return;
  $('mTitle').textContent = roundName(S, cur.id);
  $('pA').textContent = cur.A; $('pB').textContent = cur.B;
  $('w0').classList.toggle('on', cur.wi === 0); $('w1').classList.toggle('on', cur.wi === 1);
  $('mClear').hidden = cur.wi == null;
  $('err').textContent = '';
  $('dlgM').showModal(); $('mTitle').focus(); // фокус на заголовок, чтобы кнопка не подсвечивалась сразу
});
$('mCancel').onclick = () => $('dlgM').close();
async function saveMatch(val) {
  const m = cur;
  for (const b of ['w0', 'w1', 'mClear']) $(b).disabled = true;
  // Сохраняем по составу команд: если сетка у кого-то уже поменялась, не пишем результат в чужой матч.
  const ok = await commit({ type: 'result', id: m.id, A: m.A, B: m.B, val });
  for (const b of ['w0', 'w1', 'mClear']) $(b).disabled = false;
  if (ok) $('dlgM').close(); else $('err').textContent = $('stText').textContent;
}
$('mClear').onclick = () => saveMatch(null);
$('w0').onclick = () => saveMatch({ a: null, b: null, w: 0 });
$('w1').onclick = () => saveMatch({ a: null, b: null, w: 1 });
$('fM').addEventListener('submit', e => e.preventDefault());

// ---------- команды ----------
function countT() {
  const l = $('tList').value.split('\n');
  const used = l.slice(0, MAX_TEAMS);
  let last = used.length; while (last && !used[last - 1].trim()) last--;
  $('tCount').textContent = `Команд: ${used.filter(x => x.trim()).length} · сетка на ${sizeFor(last)}` + (l.slice(MAX_TEAMS).some(x => x.trim()) ? ` · строки после ${MAX_TEAMS}-й не войдут` : '');
}
$('editTeams').onclick = () => { $('tName').value = S.title; $('tList').value = S.teams.join('\n').replace(/\n+$/, ''); $('tErr').textContent = ''; countT(); $('dlgT').showModal(); };
$('tList').addEventListener('input', countT);
$('tCancel').onclick = () => $('dlgT').close();
$('tShuffle').onclick = () => { $('tList').value = draw($('tList').value.split('\n')).join('\n').replace(/\n+$/, ''); countT(); };
$('fT').addEventListener('submit', async e => {
  e.preventDefault();
  const l = $('tList').value.split('\n');
  const teams = Array.from({ length: MAX_TEAMS }, (_, i) => (l[i] || '').trim().slice(0, 60));
  const title = $('tName').value.trim().slice(0, 80) || 'Турнирная сетка';
  const ok = await commit({ type: 'teams', title, teams });
  if (ok) $('dlgT').close(); else $('tErr').textContent = $('stText').textContent;
});
$('undo').onclick = async () => {
  const p = hist[hist.length - 1]; if (!p || busy) return;
  const ok = await commit({ type: 'restore', state: p });
  if (ok) { hist.pop(); render(); }
};
$('addTeam').onclick = () => { $('aName').value = ''; $('aPhone').value = ''; $('aErr').textContent = `Свободно мест: ${S.teams.filter(t => !t).length}. Регистрация в боте останется открытой.`; $('dlgA').showModal(); $('aName').focus(); };
// Количество столов
document.addEventListener('click', e => { if (e.target.closest('#tablesBtn')) { $('tN').value = S.tables.n; $('tnErr').textContent = ''; preview(); $('dlgN').showModal(); $('tN').focus(); $('tN').select(); } });
function preview() {
  const n = Math.max(0, Math.min(16, Math.floor(+$('tN').value) || 0));
  $('tPrev').innerHTML = Array.from({ length: n }, (_, i) => `<span class="tp">Стол ${i + 1}</span>`).join('');
}
$('tN').addEventListener('input', preview);
$('nCancel').onclick = () => $('dlgN').close();
$('fN').addEventListener('submit', async e => {
  e.preventDefault();
  const n = Math.floor(+$('tN').value);
  if (!(n >= 1 && n <= 16)) return ($('tnErr').textContent = 'От 1 до 16 столов.');
  const ok = await commit({ type: 'tables', n });
  if (ok) $('dlgN').close(); else $('tnErr').textContent = $('stText').textContent;
});
// Переименовать или удалить одну команду. Результаты привязаны к месту в сетке и при переименовании сохраняются.
const canDel = () => S.regOpen && !Object.keys(S.res).length;
function eHint() {
  $('eErr').textContent = canDel() ? 'Удалить можно до жеребьёвки. Капитан в боте увидит новое название.' : 'Результаты сохранятся. После жеребьёвки команду не удалить: если она не пришла, отметьте победителем соперника.';
}
$('editTeam').onclick = () => {
  const list = S.teams.filter(Boolean).sort((a, b) => a.localeCompare(b, 'ru'));
  $('eSel').innerHTML = list.map(t => `<option>${esc(t)}</option>`).join('');
  if (my && list.includes(my)) $('eSel').value = my;
  $('eName').value = $('eSel').value; $('eDel').hidden = !canDel(); eHint();
  $('dlgE').showModal(); $('eTitle').focus();
};
$('eSel').addEventListener('change', () => { $('eName').value = $('eSel').value; eHint(); });
$('eCancel').onclick = () => $('dlgE').close();
$('eDel').onclick = async () => {
  const name = $('eSel').value; if (!name) return;
  const ok = await commit({ type: 'remove', name });
  if (ok) $('dlgE').close(); else $('eErr').textContent = $('stText').textContent;
};
$('fE').addEventListener('submit', async e => {
  e.preventDefault();
  const from = $('eSel').value, to = $('eName').value.replace(/\s+/g, ' ').trim();
  if (!from) return;
  if (to === from) return $('dlgE').close();
  const ok = await commit({ type: 'rename', from, to });
  if (ok) { if (my === from) { my = to; store.set(MY, to); render(); } $('dlgE').close(); }
  else $('eErr').textContent = $('stText').textContent;
});
$('aCancel').onclick = () => $('dlgA').close();
$('fA').addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('aName').value.replace(/\s+/g, ' ').trim();
  if (name.length < 2) return ($('aErr').textContent = 'Название от 2 до 40 символов.');
  const phone = $('aPhone').value.trim();
  const ok = await commit({ type: 'add', name, ...(phone && { phone }) });
  if (ok) { $('aName').value = ''; $('aPhone').value = ''; $('aErr').textContent = `Добавлена «${name}». ${phoneWarn || 'Можно ввести следующую.'}`; $('aName').focus(); }
  else $('aErr').textContent = $('stText').textContent;
});
function fillMy() {
  const names = S.teams.filter(Boolean).sort((a, b) => a.localeCompare(b, 'ru'));
  if (my && !names.includes(my)) names.unshift(my);
  const html = '<option value="">Моя команда…</option>' + names.map(n => `<option${n === my ? ' selected' : ''}>${esc(n)}</option>`).join('');
  if ($('my').innerHTML !== html) $('my').innerHTML = html;
  $('my').classList.toggle('set', !!my);
}
$('my').addEventListener('change', e => { my = e.target.value; store.set(MY, my || null); render(); });
$('liveTg').onclick = () => { store.set(LC, store.get(LC) === '1' ? null : '1'); render(); };
$('find').addEventListener('input', e => { q = e.target.value.trim().toLowerCase(); render(); });

// ---------- вход ----------
// Вход организатора спрятан: нажатие на логотип.
$('logo').addEventListener('click', () => $('login').onclick());
// Без бота: первый вход (или «новый токен») просит GitHub-токен и новый пароль.
let setup = false;
function loginMode(on) {
  setup = on;
  $('setupBox').hidden = !on; $('pwLabel').textContent = on ? 'Придумайте пароль организатора' : 'Пароль организатора';
  $('tok').autocomplete = on ? 'new-password' : 'current-password';
  $('lNew').hidden = on;
  $('lErr').textContent = '';
}
$('login').onclick = async () => {
  await cfgReady;
  loginMode(!API_URL && !CFG.key);
  $('tok').value = ''; $('ghTok').value = ''; $('lOut').hidden = !token;
  $('dlgL').showModal(); (setup ? $('ghTok') : $('tok')).focus();
};
$('lNew').onclick = () => { loginMode(true); $('ghTok').focus(); };
$('lCancel').onclick = () => $('dlgL').close();
$('lOut').onclick = () => { token = null; ghToken = null; store.set(TK, null); hist = []; $('dlgL').close(); render(); };
$('fL').addEventListener('submit', async e => {
  e.preventDefault();
  const pw = $('tok').value; if (!pw) return;
  $('lErr').textContent = 'Проверяю…';
  try {
    await cfgReady;
    if (API_URL && !apiDown && !setup) {
      try { await call({ type: 'login' }, pw); }
      catch (e) { if (!e.net || !CFG.key) throw e; apiDown = true; ghToken = null; await viaKey(pw); }
    }
    else if (!setup) { ghToken = await unseal(CFG.key, pw); if (!ghToken) throw new Error('Неверный пароль'); }
    else {
      // Первая настройка или новый токен: проверяем токен, шифруем паролем и кладём в config.json.
      const t = $('ghTok').value.trim();
      if (!t) throw new Error('Вставьте GitHub-токен');
      if (pw.length < 6) throw new Error('Пароль не короче 6 символов');
      const r = await gh('', {}, t), j = r.ok ? await r.json() : null;
      if (!j?.permissions?.push) throw new Error('Этот токен не даёт записи в ' + OWNER + '/' + REPO);
      const cur = await ghRead('config.json', t);
      let c = {}; try { c = cur.text ? JSON.parse(cur.text) : {}; } catch {}
      c.key = await seal(t, pw);
      if (!(await ghWrite('config.json', JSON.stringify(c, null, 2) + '\n', cur.sha, 'Пароль организатора для сайта', t))) throw new Error('Не получилось сохранить, попробуйте ещё раз');
      CFG = c; ghToken = t;
    }
    token = pw; store.set(TK, pw); $('dlgL').close(); render();
  } catch (err) { $('lErr').textContent = err.message; }
});

cfgReady = fetch('config.json?t=' + Date.now(), { cache: 'no-store' }).then(r => (r.ok ? r.json() : {})).catch(() => ({})).then(async c => {
  CFG = c && typeof c === 'object' ? c : {};
  // Счётчик посещений (Яндекс Метрика, работает в России): номер счётчика пишет деплой из переменной METRIKA_ID.
  if (/^\d{5,12}$/.test(String(CFG.metrika || ''))) {
    window.ym = window.ym || function () { (window.ym.a = window.ym.a || []).push(arguments); }; window.ym.l = +new Date();
    const sc = document.createElement('script'); sc.async = true; sc.src = 'https://mc.yandex.ru/metrika/tag.js'; document.head.appendChild(sc);
    window.ym(+CFG.metrika, 'init', { clickmap: false, trackLinks: true, accurateTrackBounce: true });
  }
  if (typeof CFG.api === 'string' && CFG.api.startsWith('https://')) API_URL = CFG.api.replace(/\/$/, '') + '/api';
  // Сохранённый пароль: без бота сразу расшифровываем токен, иначе выходим.
  if (token && !API_URL) { ghToken = CFG.key ? await unseal(CFG.key, token) : null; if (!ghToken) { token = null; store.set(TK, null); render(); } }
});
render();
pull();
setInterval(pull, 20000);

// Масштаб только сетки: ползунок, кнопки, щипок пальцами и Ctrl/трекпад-колесо.
// Масштаб делается через transform: scale — всё, включая шрифт, уменьшается строго пропорционально.
// Обёртка #zw получает размер уменьшенной сетки, чтобы прокрутка .board знала настоящие размеры.
// Во время жеста масштабируется обёртка (плавно, страница стоит на месте), в конце масштаб фиксируется,
// а прокрутка сетки подгоняется так, чтобы картинка не сдвинулась.
{
  const board = document.querySelector('.board'), zw = $('zw'), rounds = $('rounds'), R = $('zR');
  const MIN = 25, MAX = 100, base = () => +rounds.dataset.base || 1180; // минимальная ширина сетки, зависит от числа кругов
  const clamp = v => Math.min(MAX, Math.max(MIN, v));
  let z = clamp(+store.get('zoom') || 100), live = null; // live: {v, cx, cy, fx, fy} — жест в процессе
  const show = v => { R.value = Math.round(v); $('zV').textContent = Math.round(v) + '%'; };
  const center = () => { const b = board.getBoundingClientRect(); return [b.left + b.width / 2, (Math.max(b.top, 0) + Math.min(b.bottom, innerHeight)) / 2]; };
  const apply = () => {
    if (z >= 100) { zw.className = ''; zw.style.width = zw.style.height = rounds.style.width = rounds.style.transform = ''; return; }
    // Сначала высота обёртки, потом всё остальное: иначе на миг страница становится короче и браузер сбрасывает прокрутку.
    const k = z / 100, w = Math.max(base(), board.clientWidth / k);
    zw.style.height = rounds.offsetHeight * k + 'px';
    zw.style.width = w * k + 'px';
    rounds.style.width = w + 'px';
    rounds.style.transform = `scale(${k})`;
    zw.className = 'z';
  };
  new ResizeObserver(() => { if (z < 100) apply(); }).observe(rounds); // сетка перерисовалась — пересчитать обёртку
  addEventListener('resize', apply);
  // Предпросмотр: точка под (cx, cy) остаётся на месте.
  const preview = (v, cx, cy) => {
    v = clamp(v);
    if (!live) {
      if (cx == null) [cx, cy] = center();
      const r = zw.getBoundingClientRect();
      live = { cx, cy, fx: (cx - r.left) / r.width, fy: (cy - r.top) / r.height };
      zw.style.transformOrigin = `${live.fx * 100}% ${live.fy * 100}%`;
      zw.style.willChange = 'transform';
    }
    live.v = v;
    zw.style.transform = `scale(${v / z})`;
    show(v);
  };
  const commit = () => {
    if (!live) return;
    const { v, cx, cy, fx, fy } = live; live = null;
    zw.style.transform = zw.style.transformOrigin = zw.style.willChange = '';
    z = Math.round(v * 10) / 10;
    apply(); show(z); store.set('zoom', Math.round(z) === 100 ? null : String(z));
    const r = zw.getBoundingClientRect();
    board.scrollLeft += r.left + fx * r.width - cx;
    board.scrollTop += r.top + fy * r.height - cy; // прокручивается только сетка, страница стоит
  };
  const set = (v, cx, cy) => { preview(v, cx, cy); commit(); };
  apply(); show(z);
  R.addEventListener('input', () => preview(+R.value));
  R.addEventListener('change', commit);
  $('zOut').onclick = () => set(z - 10);
  $('zIn').onclick = () => set(z + 10);
  $('zFit').onclick = () => { set(Math.floor(board.clientWidth / base() * 100)); board.scrollLeft = board.scrollTop = 0; };
  let pinch = null;
  const mid = t => [(t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2];
  const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  board.addEventListener('touchstart', e => {
    if (e.touches.length !== 2) return;
    e.preventDefault();
    pinch = { d: dist(e.touches), z, at: mid(e.touches) };
  }, { passive: false });
  board.addEventListener('touchmove', e => {
    if (!pinch) return;
    e.preventDefault(); // пока идёт щипок, страница не прокручивается
    if (e.touches.length === 2) preview(pinch.z * dist(e.touches) / pinch.d, ...pinch.at);
  }, { passive: false });
  const end = e => { if (pinch && e.touches.length < 2) { pinch = null; commit(); } };
  board.addEventListener('touchend', end);
  board.addEventListener('touchcancel', end);
  // iOS Safari: не даём щипку внутри сетки масштабировать всю страницу.
  for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) board.addEventListener(ev, e => e.preventDefault());
  let wt = 0;
  board.addEventListener('wheel', e => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    preview((live ? live.v : z) * Math.exp(-e.deltaY / 200), e.clientX, e.clientY);
    clearTimeout(wt); wt = setTimeout(commit, 150);
  }, { passive: false });
}
// Новая версия сайта: раз в минуту сверяем номер ?v= в свежем index.html со своим и перезагружаемся.
// cache:'reload' заодно обновляет кэш браузера, поэтому перезагрузка берёт новую страницу.
const MY_V = new URL(import.meta.url).searchParams.get('v');
setInterval(async () => {
  if (!MY_V || document.querySelector('dialog[open]')) return;
  try {
    const t = await (await fetch('./', { cache: 'reload' })).text();
    const v = t.match(/app\.js\?v=(\d+)/)?.[1];
    if (v && v !== MY_V) location.reload();
  } catch {}
}, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) pull(); });
