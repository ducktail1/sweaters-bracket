// Логика Telegram-бота турнира. Без состояния в памяти: всё читается из репозитория на каждый запрос,
// поэтому работает в Cloudflare Workers (вебхук + cron раз в минуту) и в Node 22 для тестов.
//
// Файлы в репозитории (ветка BRANCH):
//   bracket.json     сетка, столы, открыта ли регистрация (его же правит сайт)
//   players.enc      капитаны { telegramId: { team, user } }, зашифровано ключом из токена бота
//   bot-state.json   состояние сетки, о котором бот уже разослал новости (чтобы не слать дважды)
import { blank, clean, compute, serialize, rounds, roundName, finalId, semiIds, order, addTeam, MAX_TEAMS, assign, queue, tableOf, draw, applyOp, opMessage, teamOf } from '../bracket.js';
import { news } from '../news.js';

const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const B = s => '<b>' + esc(s) + '</b>';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const clone = x => JSON.parse(JSON.stringify(x));
const enc8 = new TextEncoder(), dec8 = new TextDecoder();
const toB64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
const fromB64 = s => Uint8Array.from(atob(s.replace(/\s/g, '')), c => c.charCodeAt(0));
const sha256 = async s => new Uint8Array(await crypto.subtle.digest('SHA-256', enc8.encode(s)));
const hex = u8 => [...u8].map(b => b.toString(16).padStart(2, '0')).join('');

// Подсказки в ответах «force reply»: по ним бот понимает, на какой вопрос ему ответили.
const ASK_REG = 'Как называется ваша команда?';
const ASK_RENAME = 'Новое название команды?';
const ASK_ADD = 'Добавить команду.';

export async function webhookSecret(token) { return hex(await sha256('hook:' + token)).slice(0, 48); }

// Статистика бота копится в памяти и раз в ~30 секунд дописывается в stats.enc (ветка stats, чтобы не пересобирать сайт).
const PENDING = { n: 0, kinds: {}, users: {}, errors: [], last: 0 };
const ST_BRANCH = 'stats';

// file_id снимков, уже загруженных в Telegram (живёт, пока жив экземпляр воркера).
const SNAP_IDS = new Map();

export function createBot(env) {
  const TOKEN = env.TELEGRAM_TOKEN, GH = env.GH_TOKEN, REPO = env.REPO || 'ducktail1/sweaters-bracket';
  const BRANCH = env.BRANCH || 'main';
  const ADMINS = new Set(String(env.ADMINS || '').split(/[\s,]+/).map(s => s.replace(/^@/, '').toLowerCase()).filter(Boolean));
  // Владелец — первый ник в ADMINS: только ему доступна полная очистка турнира.
  const OWNER_NICK = [...ADMINS][0] || '';
  const CHAT_ID = env.CHAT_ID && env.CHAT_ID !== '-' ? env.CHAT_ID : '';
  const [OWNER, NAME] = REPO.split('/');
  const PAGE_URL = env.PAGE_URL || `https://${OWNER.toLowerCase()}.github.io/${NAME}/`;
  // Ссылка на сетку: для капитана с ?team=, чтобы сайт сразу подсветил его команду.
  const pageFor = team => (team ? PAGE_URL + '?team=' + encodeURIComponent(team) : PAGE_URL);
  const log = (...a) => console.log(...a);

  // ---------- Telegram ----------
  async function tg(method, body) {
    for (let n = 0; n < 3; n++) {
      try {
        const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        const j = await r.json();
        if (j.ok) return j.result;
        if (j.parameters?.retry_after && j.parameters.retry_after < 10) { await sleep(j.parameters.retry_after * 1000); continue; }
        log('Telegram', method, j.description);
        if (!/blocked by the user|chat not found|message is not modified|query is too old/.test(j.description || '')) trackError('Telegram ' + method, j.description);
        return null;
      } catch (e) { log('Telegram сеть', method, e.message); await sleep(1000); }
    }
    return null;
  }
  // Telegram не принимает больше 4096 знаков: длинные списки (64–128 команд) режем по строкам, кнопки — под последней частью.
  // Команды с сайта лежат в списке капитанов под ключом site:<название>: чата у них нет, писать туда некуда.
  async function send(chat, text, extra = {}) {
    if (String(chat).startsWith('site:')) return null;
    const parts = [''];
    for (const line of String(text).split('\n')) {
      const last = parts.length - 1;
      if (parts[last] && parts[last].length + line.length + 1 > 4000) parts.push(line);
      else parts[last] += (parts[last] ? '\n' : '') + line;
    }
    let res = null;
    for (let i = 0; i < parts.length; i++) res = await tg('sendMessage', { chat_id: chat, text: parts[i], parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...(i === parts.length - 1 ? extra : {}) });
    return res;
  }
  const inline = rows => ({ reply_markup: { inline_keyboard: rows } });
  const ask = (chat, text, placeholder) => send(chat, text, { reply_markup: { force_reply: true, input_field_placeholder: placeholder } });

  // ---------- GitHub ----------
  const API = `https://api.github.com/repos/${REPO}/contents/`;
  const gh = (path, opt = {}) => fetch(API + path, { ...opt, headers: { Authorization: 'Bearer ' + GH, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'sweaters-bracket-bot' } });
  async function readFile(path) {
    const r = await gh(`${path}?ref=${BRANCH}&t=${Date.now()}`);
    if (r.status === 404) return { sha: null, text: null };
    if (!r.ok) throw new Error(`GitHub ${r.status} при чтении ${path}`);
    const j = await r.json();
    return { sha: j.sha, text: dec8.decode(fromB64(j.content)) };
  }
  async function writeFile(path, text, sha, message) {
    const body = { message, content: toB64(enc8.encode(text)), branch: BRANCH };
    if (sha) body.sha = sha;
    const r = await gh(path, { method: 'PUT', body: JSON.stringify(body) });
    if (r.ok) return (await r.json()).content.sha;
    if (r.status === 409 || r.status === 422) return null;
    throw new Error(`GitHub ${r.status} при записи ${path}: ${(await r.text()).slice(0, 200)}`);
  }

  // ---------- статистика ----------
  const STATS_KINDS = { '📝 Регистрация': 'Регистрация', '/register': 'Регистрация', '🏆 Сетка': 'Сетка', '/bracket': 'Сетка', '⏳ Очередь': 'Очередь', '/queue': 'Очередь',
    '👥 Моя команда': 'Моя команда', '/team': 'Моя команда', '🆘 Поддержка': 'Поддержка', '/support': 'Поддержка', '/start': 'Старт', '/menu': 'Старт', '✏️ Результат': 'Админ: результат', '📋 Таблица': 'Админ: таблица', '⚙️ Управление': 'Админ: управление' };
  function kindOf(up) {
    const t = (up.message?.text || '').trim();
    if (up.message?.contact) return 'Телефон';
    if (t.startsWith('/start j')) return 'Вход по приглашению';
    if (STATS_KINDS[t]) return STATS_KINDS[t];
    if (up.callback_query) { const d = up.callback_query.data || ''; return d === 'invite' ? 'Пригласить напарника' : /^(w:|m:|res|fix)/.test(d) ? 'Админ: результат' : /^(stats|teams|reg|draw|tb:|wipe|rm)/.test(d) ? 'Админ: управление' : 'Кнопка'; }
    return up.message?.reply_to_message ? 'Ответ боту' : 'Другое';
  }
  async function track(up) {
    const from = up.message?.from || up.callback_query?.from; if (!from) return;
    const h = hex(await sha256('u:' + TOKEN + ':' + from.id)).slice(0, 12); // в файле не id, а хэш
    PENDING.n++; const k = kindOf(up); PENDING.kinds[k] = (PENDING.kinds[k] || 0) + 1; PENDING.users[h] = (PENDING.users[h] || 0) + 1;
  }
  function trackError(where, e) {
    const msg = String(e?.message || e).slice(0, 200);
    PENDING.errors.push({ t: Date.now(), where, msg }); if (PENDING.errors.length > 30) PENDING.errors.shift();
  }
  async function readStats() {
    const r = await gh(`stats.enc?ref=${ST_BRANCH}&t=${Date.now()}`);
    if (r.status === 404) return { sha: null, St: null };
    if (!r.ok) throw new Error(`GitHub ${r.status} при чтении stats.enc`);
    const j = await r.json();
    let St = null; try { St = await decP(dec8.decode(fromB64(j.content))); } catch {}
    return { sha: j.sha, St };
  }
  const blankStats = () => ({ since: Date.now(), n: 0, kinds: {}, users: {}, errors: [], nErr: 0 });
  async function ensureStatsBranch() {
    const h = { headers: { Authorization: 'Bearer ' + GH, Accept: 'application/vnd.github+json', 'User-Agent': 'sweaters-bracket-bot' } };
    const r = await fetch(`https://api.github.com/repos/${REPO}/git/ref/heads/${ST_BRANCH}`, h);
    if (r.ok) return;
    const main = await (await fetch(`https://api.github.com/repos/${REPO}/git/ref/heads/${BRANCH}`, h)).json();
    await fetch(`https://api.github.com/repos/${REPO}/git/refs`, { method: 'POST', headers: { ...h.headers, 'content-type': 'application/json' }, body: JSON.stringify({ ref: 'refs/heads/' + ST_BRANCH, sha: main.object.sha }) });
  }
  async function writeStats(St, sha) {
    const body = { message: 'Статистика бота', content: toB64(enc8.encode(await encP(St))), branch: ST_BRANCH };
    if (sha) body.sha = sha;
    const r = await gh('stats.enc', { method: 'PUT', body: JSON.stringify(body) });
    if (r.status === 404) { await ensureStatsBranch(); return writeStats(St, sha); }
    return r.ok;
  }
  // Дописать накопленное в stats.enc (не чаще раза в 30 с, если не force).
  async function flushStats(force = false) {
    if (!PENDING.n && !PENDING.errors.length) return;
    if (!force && Date.now() - PENDING.last < 30000) return;
    PENDING.last = Date.now();
    const take = { n: PENDING.n, kinds: { ...PENDING.kinds }, users: { ...PENDING.users }, errors: PENDING.errors.splice(0) };
    PENDING.n = 0; PENDING.kinds = {}; PENDING.users = {};
    try {
      for (let i = 0; i < 4; i++) {
        const { St: cur, sha } = await readStats();
        const St = cur || blankStats();
        St.n += take.n; St.nErr = (St.nErr || 0) + take.errors.length;
        for (const [k, v] of Object.entries(take.kinds)) St.kinds[k] = (St.kinds[k] || 0) + v;
        for (const [k, v] of Object.entries(take.users)) St.users[k] = (St.users[k] || 0) + v;
        St.errors = [...St.errors, ...take.errors].slice(-30);
        if (await writeStats(St, sha)) return;
        await sleep(300 + Math.random() * 500);
      }
    } catch (e) { log('статистика', e.message); }
  }
  async function statsText() {
    await flushStats(true);
    const { St } = await readStats(); const S0 = St || blankStats();
    const d = t => new Date(t).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const kinds = Object.entries(S0.kinds).sort((a, b) => b[1] - a[1]).map(([k, v]) => `• ${esc(k)}: ${v}`).join('\n') || '—';
    const errs = S0.errors.slice(-5).reverse().map(e => `• ${d(e.t)} ${esc(e.where)}: ${esc(e.msg)}`).join('\n');
    return `${B('📊 Статистика')} с ${d(S0.since)}\n\n${B('Бот')}\nЗапросов: ${S0.n}\nУникальных пользователей: ${Object.keys(S0.users).length}\n\n${B('По действиям')}\n${kinds}\n\n` +
      `${B('Ошибки')}: ${S0.nErr || 0}` + (errs ? `\nПоследние:\n${errs}` : '') +
      `\n\n${B('Сайт')}\n` + (env.METRIKA_ID && env.METRIKA_ID !== '-' ? `<a href="https://metrika.yandex.ru/dashboard?id=${esc(env.METRIKA_ID)}">Яндекс Метрика</a>: посетители и просмотры` : 'Счётчик посещений не подключён.');
  }

  // ---------- капитаны (зашифрованы) ----------
  let keyP = null;
  const key = async () => keyP ||= crypto.subtle.importKey('raw', await sha256('players:' + TOKEN), 'AES-GCM', false, ['encrypt', 'decrypt']);
  async function encP(o) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const c = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(), enc8.encode(JSON.stringify(o))));
    const out = new Uint8Array(12 + c.length); out.set(iv); out.set(c, 12);
    return toB64(out) + '\n';
  }
  async function decP(t) {
    const b = fromB64(t.trim());
    return JSON.parse(dec8.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12) }, await key(), b.subarray(12))));
  }
  async function loadPlayers() {
    const f = await readFile('players.enc');
    let P = {};
    if (f.text) try { P = await decP(f.text); } catch { log('players.enc не расшифровался (сменили токен бота?)'); }
    return { P, sha: f.sha };
  }
  // Чаты админов (чтобы присылать им уведомления об играх с контактами). Тоже зашифрованы: admins.enc { uid: ник }.
  async function loadAdmins() {
    const f = await readFile('admins.enc');
    let A = {};
    if (f.text) try { A = await decP(f.text); } catch {}
    return { A, sha: f.sha };
  }
  async function rememberAdmin(u) {
    const uid = String(u.id), nickname = (u.username || '').toLowerCase();
    for (let n = 0; n < 3; n++) {
      const { A, sha } = await loadAdmins();
      if (A[uid] === nickname) return;
      A[uid] = nickname;
      if (await writeFile('admins.enc', await encP(A), sha, 'Бот: чат админа')) return;
    }
  }
  // Капитаны записаны под именем при регистрации; после переименования или удаления на сайте берём нынешнее имя.
  const withTeams = (S, P) => Object.fromEntries(Object.entries(P).map(([k, v]) => [k, { ...v, team: teamOf(S, v.team) }]));
  // change(P) меняет список капитанов; при гонке читаем заново и повторяем.
  async function changePlayers(change, message) {
    for (let n = 0; n < 4; n++) {
      const { P, sha } = await loadPlayers();
      change(P);
      if (await writeFile('players.enc', await encP(P), sha, message)) return P;
      await sleep(200 + Math.random() * 500);
    }
    throw new Error('Не получилось сохранить список капитанов');
  }

  // ---------- снимок сетки ----------
  // Картинки делает GitHub Actions только при изменении сетки (ветка snapshot: bracket.jpg, teams/*.jpg, snapshot.json).
  // Бот её не создаёт, а только пересылает; Telegram запоминает файл, и тот же снимок второй раз не загружается.
  // Возвращает { ok: true } или { why: 'причина' } — причину бот показывает админам, чтобы было видно, что сломалось.
  async function sendSnapshot(chat, cur, bracketSha, kb, team) {
    let why = '';
    try {
      const r = await gh('snapshot.json?ref=snapshot&t=' + Date.now());
      if (!r.ok) return { why: `snapshot.json: GitHub ${r.status}` };
      const meta = JSON.parse(dec8.decode(fromB64((await r.json()).content)));
      const stale = bracketSha && meta.bracket !== bracketSha;
      // Снимок с подсвеченной командой капитана, если он есть; иначе общий.
      const path = (team && meta.teams?.[team]) || 'bracket.jpg', key = meta.bracket + ':' + path;
      const at = meta.at ? new Date(meta.at).toLocaleTimeString('ru-RU', { timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit' }) : '';
      const caption = cur + (path !== 'bracket.jpg' ? `Ваша команда ${B(team)} отмечена зелёным.\n` : '') +
        (stale ? 'Снимок обновляется, свежий будет секунд через 20.' : at ? `Снимок на ${at}.` : '') + ' Онлайн-сетка по кнопке:';
      const extra = { chat_id: chat, caption, parse_mode: 'HTML', ...kb };
      const tgRaw = async (method, body, json = true) => {
        const res = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, json ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : { method: 'POST', body });
        const j = await res.json().catch(() => ({ ok: false, description: 'HTTP ' + res.status }));
        if (!j.ok) why += ` · ${method}: ${j.description}`;
        return j.ok ? j.result : null;
      };
      const done = m => { const id = m?.photo?.at(-1)?.file_id; if (id) SNAP_IDS.set(key, id); return { ok: true }; };
      // 1) Уже загруженный в Telegram файл.
      const known = SNAP_IDS.get(key);
      if (known && (await tgRaw('sendPhoto', { ...extra, photo: known }))) return { ok: true };
      // 2) Ссылка на картинку: Telegram скачает её сам (репозиторий публичный, ссылка на конкретный коммит).
      const ref = await fetch(`https://api.github.com/repos/${REPO}/git/ref/heads/snapshot`, { headers: { Authorization: 'Bearer ' + GH, Accept: 'application/vnd.github+json', 'User-Agent': 'sweaters-bracket-bot' } });
      if (ref.ok) {
        const sha = (await ref.json()).object?.sha;
        const m = sha && (await tgRaw('sendPhoto', { ...extra, photo: `https://raw.githubusercontent.com/${REPO}/${sha}/${path}` }));
        if (m) return done(m);
      } else why += ` · ref: GitHub ${ref.status}`;
      // 3) Загрузить файл самим.
      const img = await fetch(API + path + '?ref=snapshot', { headers: { Authorization: 'Bearer ' + GH, Accept: 'application/vnd.github.raw', 'User-Agent': 'sweaters-bracket-bot' } });
      if (!img.ok) return { why: why + ` · ${path}: GitHub ${img.status}` };
      const fd = new FormData();
      for (const [k, v] of Object.entries(extra)) fd.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
      fd.append('photo', new Blob([await img.arrayBuffer()], { type: 'image/jpeg' }), 'bracket.jpg');
      const m = await tgRaw('sendPhoto', fd, false);
      if (m) return done(m);
    } catch (e) { why += ' · ' + e.message; }
    log('снимок', why); trackError('снимок', why);
    return { why: why.replace(/^ · /, '') };
  }

  // ---------- резервный список команд ----------
  // Открытая таблица с контактами пишется ТОЛЬКО в приватный репозиторий: если он не приватный, ничего не выгружаем.
  const BACKUP_REPO = env.BACKUP_REPO || `${OWNER}/sweaters-private`;
  async function backupTeams() {
    const url = `https://api.github.com/repos/${BACKUP_REPO}`;
    const headers = { Authorization: 'Bearer ' + GH, Accept: 'application/vnd.github+json', 'User-Agent': 'sweaters-bracket-bot' };
    const repo = await fetch(url, { headers });
    if (!repo.ok) throw new Error(`GitHub ${repo.status}: нет доступа к ${BACKUP_REPO}`);
    if ((await repo.json()).private !== true) throw new Error(`${BACKUP_REPO} не приватный, список не выгружен`);

    const { csv, n } = await buildCsv();
    return saveCsv(url, headers, csv, n);
  }
  async function buildCsv() {
    const { S } = await loadBracket();
    const f = await readFile('players.enc');
    const P = withTeams(S, f.text ? await decP(f.text) : {}); // не расшифровалось — ошибка, старую копию не затираем
    // Excel считает формулой всё, что начинается с = + - @, поэтому такое экранируем.
    const cell = v => { let t = String(v ?? ''); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return '"' + t.replace(/"/g, '""') + '"'; };
    const phone = p => String(p?.phone || '').replace(/^\+/, '').replace(/^7(\d{3})(\d{3})(\d{2})(\d{2})$/, '7 $1 $2-$3-$4');
    const rows = [['№', 'Команда', 'Имя капитана', 'Ник капитана', 'Телефон капитана', 'Ник напарника']];
    S.teams.filter(Boolean).forEach((team, i) => {
      const ids = Object.keys(P).filter(k => P[k].team === team);
      const cap = P[ids.find(k => P[k].role !== 'm')], mate = P[ids.find(k => P[k].role === 'm')];
      rows.push([i + 1, team, cap?.name, cap?.user, phone(cap), mate?.user]);
    });
    const csv = '\uFEFF' + rows.map(r => r.map(cell).join(';')).join('\r\n') + '\r\n';

    return { csv, n: rows.length - 1 };
  }
  async function saveCsv(url, headers, csv, n) {
    const old = await fetch(url + '/contents/komandy.csv?t=' + Date.now(), { headers });
    if (!old.ok && old.status !== 404) throw new Error(`GitHub ${old.status} при чтении komandy.csv`);
    const j = old.ok ? await old.json() : null;
    const content = toB64(enc8.encode(csv));
    const done = { url, headers, content, n };
    if (j && j.content.replace(/\s/g, '') === content) return done;
    const w = await fetch(url + '/contents/komandy.csv', { method: 'PUT', headers, body: JSON.stringify({ message: 'Резервный список команд', content, sha: j?.sha }) });
    if (!w.ok) throw new Error(`GitHub ${w.status} при записи komandy.csv`);
    return done;
  }
  // Перед полной очисткой: свежий список откладывается в архив отдельным файлом, komandy.csv начнётся заново.
  async function archiveTeams() {
    const { url, headers, content, n } = await backupTeams();
    if (!n) return null;
    const stamp = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Moscow' }).replace(' ', '_').replace(/:/g, '-');
    const path = `arhiv/komandy-${stamp}.csv`;
    const w = await fetch(`${url}/contents/${path}`, { method: 'PUT', headers, body: JSON.stringify({ message: 'Архив списка команд перед очисткой', content }) });
    if (!w.ok) throw new Error(`GitHub ${w.status} при записи ${path}`);
    return path;
  }

  // ---------- сетка ----------
  async function loadBracket() { const f = await readFile('bracket.json'); return { S: clean(f.text ? JSON.parse(f.text) : null), sha: f.sha }; }

  // Изменить сетку: свежая версия → change → рассадка по столам → коммит → рассылка. Возвращает текст ошибки или null.
  async function commit(ctx, change, message) {
    for (let n = 0; n < 5; n++) {
      const { S: st, sha } = await loadBracket();
      const err = change(st);
      if (err) return err;
      assign(st);
      if (await writeFile('bracket.json', serialize(st), sha, typeof message === 'function' ? message(st) : message)) { ctx.S = st; await announce(st, ctx.P); return null; }
      await sleep(300 + Math.random() * 700);
    }
    return 'Не получилось сохранить, попробуйте ещё раз.';
  }

  // Разослать новости о разнице между тем, что уже объявляли (bot-state.json), и next.
  // Первым рассылает тот, кто успел записать bot-state.json, так что дублей нет.
  async function announce(next, P) {
    const f = await readFile('bot-state.json');
    const txt = serialize(next);
    if (f.text === txt) return;
    if (!(await writeFile('bot-state.json', txt, f.sha, 'Бот: разослал новости'))) return;
    const prev = f.text ? clean(JSON.parse(f.text)) : blank();
    P = withTeams(next, P || (await loadPlayers()).P);
    const membersOf = name => Object.keys(P).filter(k => P[k].team === name); // капитан и игроки
    if (CHAT_ID) for (const m of news(f.text ? prev : null, next)) await send(CHAT_ID, m + `\n\n<a href="${esc(PAGE_URL)}">Сетка онлайн</a>`);
    const Mp = compute(prev), Mn = compute(next);
    const { A: admins } = await loadAdmins();
    for (const [t, id] of Object.entries(next.tables.on)) {
      if (prev.tables.on[t] === id) continue;
      const m = Mn[id], round = roundName(next, id);
      // Админам: кто садится за стол, с никами и телефонами, чтобы позвать команды.
      for (const a of Object.keys(admins)) if (ADMINS.has(admins[a])) await send(a, `🍺 ${B('Стол ' + t)} · ${round}\n${withContacts(P, m.A)}\nпротив ${withContacts(P, m.B)}`);
      for (const [me, opp] of [[m.A, m.B], [m.B, m.A]]) for (const c of membersOf(me)) await send(c, `🍺 Ваш матч! ${B('Стол ' + t)}\n${round}: ${B(me)} против ${B(opp)}`, inline([[{ text: 'Открыть сетку', url: pageFor(me) }]]));
    }
    for (const id of order(next)) {
      const a = Mp[id] || {}, b = Mn[id];
      if (!b.ready || b.wi == null || (a.wi === b.wi && a.A === b.A && a.B === b.B)) continue;
      for (const me of [b.A, b.B]) {
        for (const c of membersOf(me)) await send(c, (me === b.win ? '✅ Победа! ' : 'Поражение. ') + where(me, next));
      }
    }
  }

  // ---------- игроки команды ----------
  // В players.enc у капитана роли нет, у игрока role: 'm'. Игрок получает те же оповещения и свой снимок сетки.
  // Приглашение — ссылка t.me/<бот>?start=j<код>; код считается из токена бота и названия, поэтому нигде не хранится.
  const MAX_PLAYERS = 2; // капитан + 1 игрок
  const isCap = (P, uid) => !!P[uid] && P[uid].role !== 'm';
  const inviteCode = async team => hex(await sha256('join:' + TOKEN + ':' + team)).slice(0, 16);
  let botName = env.BOT_USERNAME || '';
  async function inviteLink(team) {
    if (!botName) botName = (await tg('getMe', {}))?.username || '';
    return `https://t.me/${botName}?start=j${await inviteCode(team)}`;
  }
  const nick = p => (p.user ? '@' + p.user : p.name || 'без ника');
  function rosterText(P, team) {
    const ids = Object.keys(P).filter(k => P[k].team === team);
    const cap = ids.find(k => P[k].role !== 'm'), pl = ids.filter(k => k !== cap);
    return `Состав: ${cap ? esc(nick(P[cap])) + ' (капитан)' : 'капитан не в боте'}` + (pl.length ? ', ' + pl.map(k => esc(nick(P[k]))).join(', ') : '');
  }
  // Для админов: «Команда (@капитан +7…, @напарник)».
  function withContacts(P, team) {
    if (!team) return '';
    const ids = Object.keys(P).filter(k => P[k].team === team);
    const cap = ids.find(k => P[k].role !== 'm'), order = cap ? [cap, ...ids.filter(k => k !== cap)] : ids;
    const parts = order.map(k => [P[k].user ? '@' + P[k].user : P[k].name || '', P[k].phone || ''].filter(Boolean).join(' ')).filter(Boolean);
    return esc(team) + (parts.length ? ` (${esc(parts.join(', '))})` : '');
  }
  async function joinTeam(u, chat, code, ctx) {
    const uid = String(u.id), { S } = ctx;
    if (ctx.P[uid]?.team) return send(chat, `Вы уже в команде ${B(ctx.P[uid].team)}. С одного аккаунта можно только одну.`, keyboard(u));
    let team = null;
    for (const t of S.teams) if (t && (await inviteCode(t)) === code) { team = t; break; }
    if (!team) return send(chat, 'Приглашение устарело: команды с таким названием больше нет. Попросите капитана прислать новую ссылку.', keyboard(u));
    if (Object.values(ctx.P).filter(p => p.team === team).length >= MAX_PLAYERS) return send(chat, `В команде ${B(team)} уже ${MAX_PLAYERS} человека, мест нет.`, keyboard(u));
    ctx.P = await changePlayers(P => { P[uid] = { team, user: u.username || '', role: 'm' }; }, 'Игрок: вступил в команду');
    for (const k of Object.keys(ctx.P)) if (k !== uid && ctx.P[k].team === team) await send(k, `👋 ${esc(nick(ctx.P[uid]))} присоединился к команде ${B(team)}.`);
    log('игрок', team);
    return send(chat, `✅ Вы в команде ${B(team)}! Я буду присылать оповещения о ваших матчах.\n${rosterText(ctx.P, team)}`, keyboard(u));
  }
  async function myTeam(chat, uid, ctx) {
    const { S, P } = ctx, team = P[uid]?.team;
    if (!team) return send(chat, S.regOpen ? 'Вы ещё не в команде. Нажмите 📝 Регистрация или попросите капитана прислать приглашение.' : 'У вас нет команды в этом турнире.');
    const rows = [];
    if (isCap(P, uid)) {
      rows.push([{ text: P[uid].phone ? '📱 Изменить телефон' : '📱 Указать телефон', callback_data: 'phone' }]);
      if (Object.values(P).filter(p => p.team === team).length < MAX_PLAYERS) rows.push([{ text: '➕ Добавить напарника', callback_data: 'invite' }]);
      for (const k of Object.keys(P)) if (P[k].team === team && P[k].role === 'm') rows.push([{ text: '❌ Убрать ' + nick(P[k]), callback_data: 'kick?' + k }]);
    } else rows.push([{ text: '🚪 Выйти из команды', callback_data: 'leave?' }]);
    const ph = isCap(P, uid) ? `\nТелефон для связи: ${P[uid].phone ? esc(P[uid].phone) : 'не указан'}` : '';
    return send(chat, `${B(team)}\n${where(team, S)}\n\n${rosterText(P, team)}${ph}`, inline(rows));
  }

  // ---------- телефон капитана ----------
  // Номер для связи с командой хранится только в players.enc (зашифрован), его видят админы в «👥 Команды».
  const normPhone = t => {
    const d = String(t || '').replace(/\D/g, '');
    if (d.length === 11 && d[0] === '8') return '+7' + d.slice(1);
    if (d.length === 10) return '+7' + d;
    return d.length >= 10 && d.length <= 15 ? '+' + d : null;
  };
  const askPhone = chat => send(chat, '📱 Оставьте номер телефона для связи с командой: нажмите кнопку ниже или напишите номер сообщением. Его увидят только организаторы.',
    { reply_markup: { keyboard: [[{ text: '📱 Отправить мой номер', request_contact: true }]], resize_keyboard: true, one_time_keyboard: true, input_field_placeholder: '+7 999 123-45-67' } });
  async function savePhone(u, chat, raw, ctx) {
    const uid = String(u.id), phone = normPhone(raw);
    if (!phone) return send(chat, 'Не похоже на номер телефона. Напишите, например, +7 999 123-45-67.');
    ctx.P = await changePlayers(P => { if (P[uid]) P[uid].phone = phone; }, 'Капитан: телефон');
    return send(chat, `Записал номер ${esc(phone)}. Спасибо!`, keyboard(u));
  }

  // ---------- тексты ----------
  function where(name, st) {
    const M = compute(st);
    if (!st.teams.includes(name)) return 'Команды нет в сетке.';
    if (!st.drawn) return 'Ждём окончания регистрации и жеребьёвки.';
    if (M[finalId(st)].win === name) return '🏆 Победитель турнира!';
    for (const id of order(st)) {
      const m = M[id];
      if ((m.A === name || m.B === name) && m.ready && m.wi == null) {
        const opp = m.A === name ? m.B : m.A, t = tableOf(st, id);
        if (t) return `Играете сейчас: ${B('стол ' + t)}, ${roundName(st, id)}, против ${B(opp)}.`;
        return `${roundName(st, id)} против ${B(opp)}. В очереди: ${queue(st, M).indexOf(id) + 1}-е место.`;
      }
    }
    if (M['3rd'].win === name) return '🥉 Третье место!';
    const lost = order(st).find(id => M[id].lose === name && !semiIds(st).includes(id));
    if (lost) return `Выбыли: ${roundName(st, lost)}, победила команда ${B(M[lost].win)}.`;
    return 'Ждёте соперника из предыдущего матча.';
  }
  function queueText(S, team, P) {
    const nm = t => (P ? withContacts(P, t) : esc(t)); // админам — с никами и телефонами
    if (!S.drawn) return 'Очередь появится после жеребьёвки.' + (team ? `\n\nВаша команда: ${B(team)}` : '');
    const M = compute(S), nx = queue(S, M);
    let t = `${B('Столы')}\n`;
    for (let i = 1; i <= S.tables.n; i++) { const id = S.tables.on[i]; t += `${i}. ` + (id ? `${nm(M[id].A)} — ${nm(M[id].B)}` : 'свободен') + '\n'; }
    t += `\n${B('Следующие')}\n` + (nx.length ? nx.slice(0, S.tables.n).map((id, i) => `⏳ ${i + 1}. ${nm(M[id].A)} — ${nm(M[id].B)}`).join('\n') : 'пусто');
    if (team) t += `\n\n${B(team)}: ${where(team, S)}`;
    return t;
  }
  function tableText(S) {
    const M = compute(S);
    const line = m => {
      if (m.bye) return `${esc(m.A || m.B)} · свободный проход`;
      if (!m.A && !m.B) return '—';
      if (m.wi != null) return `${m.wi === 0 ? B(m.A) : esc(m.A)} — ${m.wi === 1 ? B(m.B) : esc(m.B)} ✅`;
      const tb = tableOf(S, m.id);
      return `${esc(m.A || '…')} — ${esc(m.B || '…')}` + (tb ? ` · стол ${tb}` : '');
    };
    let t = `${B(S.title)}\n`;
    const names = rounds(S);
    for (let r = 0; r < names.length; r++) {
      const ls = []; for (let i = 0; i < S.teams.length >> (r + 1); i++) { const m = M[r + '-' + i]; if (!m.bye && (m.A || m.B)) ls.push(line(m)); }
      if (ls.length) t += `\n${B(names[r])}\n${ls.join('\n')}\n`;
      if (r === names.length - 2 && (M['3rd'].A || M['3rd'].B)) t += `\n${B('За 3-е место')}\n${line(M['3rd'])}\n`;
    }
    return t;
  }

  // ---------- поддержка ----------
  // Ник поддержки: переменная SUPPORT_NICK, а если её нет — владелец (первый в ADMINS).
  const SUPPORT = String(env.SUPPORT_NICK || OWNER_NICK).replace(/^@/, '');
  const supportMessage = chat => send(chat, `Если возникли проблемы, обратитесь в поддержку: @${esc(SUPPORT)}`, inline([[{ text: '✉️ Написать в поддержку', url: `https://t.me/${SUPPORT}` }]]));

  // ---------- клавиатуры ----------
  const isAdmin = u => !!u?.username && ADMINS.has(u.username.toLowerCase());
  const isOwner = u => !!OWNER_NICK && u?.username?.toLowerCase() === OWNER_NICK;
  function keyboard(u) {
    const rows = [[{ text: '📝 Регистрация' }, { text: '🏆 Сетка' }], [{ text: '⏳ Очередь' }, { text: '👥 Моя команда' }]];
    if (SUPPORT) rows.push([{ text: '🆘 Поддержка' }]);
    if (isAdmin(u)) rows.push([{ text: '✏️ Результат' }, { text: '📋 Таблица' }, { text: '⚙️ Управление' }]);
    return { reply_markup: { keyboard: rows, resize_keyboard: true, is_persistent: true } };
  }
  function manageMenu(S, owner = false) {
    const n = S.teams.filter(Boolean).length, started = Object.keys(S.res).length > 0;
    return inline([
      [{ text: S.regOpen ? '🔒 Закрыть регистрацию' : '🔓 Открыть регистрацию', callback_data: 'reg' }],
      [{ text: `🎲 Жеребьёвка (${n} команд)`, callback_data: 'draw?' }],
      [{ text: '➖', callback_data: 'tb:-' }, { text: `Столов: ${S.tables.n}`, callback_data: 'noop' }, { text: '➕', callback_data: 'tb:+' }],
      [{ text: started ? '👥 Команды' : '👥 Команды (удалить)', callback_data: 'teams' }, { text: '📊 Статистика', callback_data: 'stats' }],
      [{ text: '➕ Добавить команду', callback_data: 'add' }, { text: '📄 Список команд (файл)', callback_data: 'csv' }],
      ...(owner ? [[{ text: '🧹 Очистить всё', callback_data: 'wipe?' }]] : [])
    ]);
  }
  function resultMenu(chat, S) {
    const M = compute(S);
    const live = Object.entries(S.tables.on).sort((a, b) => a[0] - b[0]).map(([t, id]) => [{ text: `Стол ${t}: ${M[id].A} — ${M[id].B}`.slice(0, 60), callback_data: 'm:' + id }]);
    const rest = queue(S, M).slice(0, 8).map(id => [{ text: `${M[id].A} — ${M[id].B}`.slice(0, 60), callback_data: 'm:' + id }]);
    const fix = [[{ text: 'Исправить сыгранный матч', callback_data: 'fix' }]];
    if (!live.length && !rest.length) return send(chat, 'Сейчас нет матчей, где можно вписать результат.', inline(fix));
    return send(chat, 'Какой матч закончился?', inline([...live, ...rest, ...fix]));
  }

  // ---------- сообщения ----------
  async function onMessage(msg, ctx) {
    const u = msg.from, uid = String(u.id), chat = msg.chat.id, text = (msg.text || '').trim();
    if (msg.chat.type !== 'private') return;
    const { S, P } = ctx, admin = isAdmin(u), team = P[uid]?.team || null;
    const asked = msg.reply_to_message?.from?.is_bot ? msg.reply_to_message.text || '' : '';

    if (asked.startsWith(ASK_RENAME)) return send(chat, 'Переименовать команду можно через организаторов.');
    if (admin && asked.startsWith(ASK_ADD)) return adminAdd(u, chat, text, ctx);
    if (asked.startsWith(ASK_REG)) return onTeamName(u, chat, text, false, ctx);
    // Телефон: кнопка «Отправить мой номер» или номер текстом — только от капитана.
    if (msg.contact && isCap(P, uid)) return savePhone(u, chat, msg.contact.phone_number, ctx);
    if (isCap(P, uid) && /^\+?[\d\s()\-]{10,20}$/.test(text)) return savePhone(u, chat, text, ctx);

    const join = text.match(/^\/start j([0-9a-f]{16})$/);
    if (join) return joinTeam(u, chat, join[1], ctx);
    if (text === '/start' || text === '/menu' || text.startsWith('/start ')) {
      return send(chat, `Привет! Это бот турнира ${B(S.title)} · The Sweaters.\n\n` +
        `📝 Регистрация: одна команда на один аккаунт.\n🏆 Сетка: открыть сайт с турнирной сеткой.\n⏳ Очередь: кто сейчас на столах и кто следующий.\n👥 Моя команда: где ваша команда сейчас, состав, приглашение игроков.` +
        (admin ? `\n\nВы админ: ✏️ Результат, 📋 Таблица, ⚙️ Управление.` : ''), keyboard(u));
    }
    if (text === '🏆 Сетка' || text === '/bracket') {
      const M = compute(S); let cur = '';
      for (const id of order(S)) if (M[id].ready && M[id].wi == null) { cur = `Сейчас идёт: ${B(roundName(S, id))}\n`; break; }
      const champ = M[finalId(S)].win;
      if (champ) cur = `🏆 Победитель: ${B(champ)}\n`;
      const kb = inline([[{ text: 'Открыть сетку', url: pageFor(team) }]]);
      const txt = cur + 'Сетка обновляется онлайн' + (team ? `, ваша команда ${B(team)} будет подсвечена:` : ':');
      if (!S.drawn) return send(chat, 'Пары появятся после жеребьёвки.', kb);
      const r = await sendSnapshot(chat, cur, ctx.sha, kb, team);
      return r.ok ? null : send(chat, txt + (admin ? `\n\n<i>Снимок не отправлен: ${esc(r.why)}</i>` : ''), kb);
    }
    if (text === '⏳ Очередь' || text === '/queue') return send(chat, queueText(S, team, admin ? P : null));
    if (text === '👥 Моя команда' || text === '/team') {
      return myTeam(chat, uid, ctx);
    }
    if (text === '📝 Регистрация' || text === '/register') {
      if (team && !isCap(P, uid)) return send(chat, `Вы игрок команды ${B(team)}. С одного аккаунта можно только одну команду.`);
      if (team) return send(chat, `Вы уже зарегистрировали команду ${B(team)}. С одного аккаунта можно только одну. Переименовать или отменить регистрацию можно через организаторов.`);
      if (!S.regOpen) return send(chat, 'Регистрация закрыта.');
      if (S.teams.filter(Boolean).length >= MAX_TEAMS) return send(chat, 'Свободных мест нет 😔');
      return ask(chat, `${ASK_REG} Напишите название в ответ на это сообщение.`, 'Название команды');
    }
    if (admin && (text === '✏️ Результат' || text === '/result')) return resultMenu(chat, S);
    if (admin && (text === '📋 Таблица' || text === '/table')) return send(chat, tableText(S), inline([[{ text: 'Открыть сетку', url: PAGE_URL }]]));
    if (admin && (text === '⚙️ Управление' || text === '/admin')) return send(chat, `Регистрация ${S.regOpen ? 'открыта' : 'закрыта'}. Команд: ${S.teams.filter(Boolean).length}.`, manageMenu(S, isOwner(u)));
    return send(chat, 'Выберите действие на клавиатуре внизу.', keyboard(u));
  }

  // Админ заводит команду за капитана: «название, @ник или имя, телефон». Чата с капитаном нет, поэтому ключ site:<название>.
  async function adminAdd(u, chat, text, ctx) {
    const [first = '', ...rest] = text.split(/[,;\n]/).map(x => x.trim());
    const name = first.replace(/\s+/g, ' ');
    const again = why => ask(chat, `${ASK_ADD} ${why} Ответьте на это сообщение: название, @ник или имя, телефон.`, 'Название, @ник или имя, телефон');
    if (name.startsWith('/')) return again('Название не может начинаться с /.');
    let nickname = '', phone = '', person = '';
    for (const part of rest.filter(Boolean)) {
      if (/^@[A-Za-z0-9_]{4,32}$/.test(part)) nickname = part.slice(1);
      else if (/^\+?[\d\s()\-]+$/.test(part) && normPhone(part)) phone = normPhone(part);
      else if (!person && !part.startsWith('@') && /\p{L}/u.test(part)) person = part.slice(0, 40);
      else return again(`Не понял «${esc(part)}»: ник пишется с @, имя без него, телефон цифрами.`);
    }
    const op = { type: 'add', name };
    const err = await commit(ctx, st => applyOp(st, op), st => `Регистрация: ${name} (бот, админ)`);
    if (err) return send(chat, err, keyboard(u));
    ctx.P = await changePlayers(P => { delete P['site:' + name]; if (nickname || phone || person) P['site:' + name] = { team: name, user: nickname, ...(person && { name: person }), ...(phone && { phone }) }; }, 'Админ: добавил команду');
    return send(chat, `✅ Команда ${B(name)} добавлена.` + (person ? `\nИмя: ${esc(person)}` : '') + (nickname ? `\nНик: @${esc(nickname)}` : '') + (phone ? `\nТелефон: ${esc(phone)}` : '') + '\nОповещения капитану бот присылать не будет.',
      inline([[{ text: '➕ Добавить ещё', callback_data: 'add' }]]));
  }

  async function onTeamName(u, chat, name, rename, ctx) {
    const uid = String(u.id);
    name = name.replace(/\s+/g, ' ').trim();
    if (!name || name.startsWith('/') || name.length < 2 || name.length > 40) return ask(chat, `${rename ? ASK_RENAME : ASK_REG} От 2 до 40 символов, попробуйте ещё раз.`, 'Название команды');
    const old = ctx.P[uid]?.team || null;
    if (!rename && old) return send(chat, `Вы уже зарегистрировали команду ${B(old)}.`);
    if (rename && !old) return send(chat, 'Сначала зарегистрируйте команду.');
    if (old && !isCap(ctx.P, uid)) return send(chat, 'Переименовать команду может только капитан.');
    const err = await commit(ctx, st => {
      if (!st.regOpen || Object.keys(st.res).length) return 'Регистрация уже закрыта.';
      if (st.teams.some(t => t && t.toLowerCase() === name.toLowerCase() && t !== old)) return 'Такое название уже занято. Придумайте другое.';
      if (old) { const i = st.teams.indexOf(old); if (i >= 0) { st.teams[i] = name; return; } }
      if (!addTeam(st, name)) return 'Свободных мест нет 😔';
    }, old ? `Переименование: ${old} → ${name}` : `Регистрация: ${name}`);
    if (err) return send(chat, err);
    ctx.P = await changePlayers(P => { delete P['site:' + name]; for (const k of Object.keys(P)) if (old && P[k].team === old) P[k].team = name; P[uid] = { ...(P[uid] || {}), team: name, user: u.username || '' }; }, old ? 'Капитан: переименование' : 'Капитан: регистрация');
    log(old ? 'переименование' : 'регистрация', name);
    if (old) return send(chat, `Готово, теперь вы ${B(name)}.`, keyboard(u));
    await send(chat, `✅ Команда ${B(name)} зарегистрирована!\nКогда будет жеребьёвка и ваш матч, я напишу.\n\nВ команде два человека: пригласите напарника, он тоже будет получать оповещения.`, inline([[{ text: '➕ Добавить напарника', callback_data: 'invite' }]]));
    await send(chat, '💰 Участие: <b>2500 ₽</b> с команды.\nПереведите по номеру <code>89998440608</code>\nСбер, Т-Банк или Озон Банк.\nОбязательно укажите название команды при переводе.');
    return askPhone(chat);
  }

  async function saveResult(u, chat, id, wi, m0, ctx) {
    if (!m0?.ready) return send(chat, 'Этот матч сейчас нельзя отметить.');
    const err = await commit(ctx, st => {
      const m = compute(st)[id];
      if (m.A !== m0.A || m.B !== m0.B) return 'Пара в этом матче изменилась, откройте ✏️ Результат заново.';
      st.res[id] = { a: null, b: null, w: wi };
    }, `${roundName(ctx.S, id)}: победа ${wi ? m0.B : m0.A} (${m0.A} — ${m0.B}, бот, @${u.username || u.id})`);
    if (err) return send(chat, err);
    const m = compute(ctx.S)[id];
    log('результат', id, m.A, m.B, m.wi);
    return send(chat, `Записал: победа ${B(m.win)}, против ${esc(m.wi ? m.A : m.B)}.`, inline([[{ text: '✏️ Следующий результат', callback_data: 'res' }]]));
  }

  // ---------- кнопки ----------
  async function onCallback(q, ctx) {
    const u = q.from, uid = String(u.id), chat = q.message?.chat.id, d = q.data || '', admin = isAdmin(u);
    await tg('answerCallbackQuery', { callback_query_id: q.id });
    if (!chat || d === 'noop') return;
    const { S } = ctx, team = ctx.P[uid]?.team;
    // Переименование и отмена регистрации — только через организаторов (решение Алексея).
    if (d === 'rename' || d.startsWith('unreg')) return send(chat, 'Переименовать команду или отменить регистрацию можно через организаторов.');
    if (d === 'rename') return S.regOpen ? ask(chat, `${ASK_RENAME} Напишите в ответ на это сообщение.`, 'Название команды') : send(chat, 'Регистрация закрыта.');
    if (d === 'phone' && team && isCap(ctx.P, uid)) return askPhone(chat);
    if (d === 'invite' && team && isCap(ctx.P, uid)) return send(chat, `Перешлите эту ссылку напарнику. Открыв её, он попадёт в ${B(team)} и будет получать те же оповещения:\n${await inviteLink(team)}`, { link_preview_options: { is_disabled: true } });
    if (d === 'leave?' && team && !isCap(ctx.P, uid)) return send(chat, `Выйти из команды ${B(team)}?`, inline([[{ text: 'Да, выйти', callback_data: 'leave!' }, { text: 'Нет', callback_data: 'noop' }]]));
    if (d === 'leave!' && team && !isCap(ctx.P, uid)) {
      const me = nick(ctx.P[uid]);
      ctx.P = await changePlayers(P => { delete P[uid]; }, 'Игрок: вышел из команды');
      for (const k of Object.keys(ctx.P)) if (ctx.P[k].team === team) await send(k, `${esc(me)} вышел из команды ${B(team)}.`);
      return send(chat, `Вы вышли из команды ${B(team)}.`);
    }
    if (d.startsWith('kick?') && team && isCap(ctx.P, uid)) {
      const k = d.slice(5), p = ctx.P[k];
      if (!p || p.team !== team || p.role !== 'm') return send(chat, 'Этого игрока уже нет в команде.');
      ctx.P = await changePlayers(P => { if (P[k]?.team === team && P[k].role === 'm') delete P[k]; }, 'Игрок: убран капитаном');
      await send(k, `Капитан убрал вас из команды ${B(team)}.`);
      return send(chat, `${esc(nick(p))} больше не в команде.`);
    }
    if (d === 'unreg?') return team && send(chat, `Точно отменить регистрацию ${B(team)}?`, inline([[{ text: 'Да, отменить', callback_data: 'unreg!' }, { text: 'Нет', callback_data: 'noop' }]]));
    if (d === 'unreg!') {
      if (!team) return;
      const err = await commit(ctx, st => { if (Object.keys(st.res).length) return 'Турнир уже начался.'; const i = st.teams.indexOf(team); if (i >= 0) st.teams[i] = ''; }, `Отмена регистрации: ${team}`);
      if (err) return send(chat, err);
      const others = Object.keys(ctx.P).filter(k => k !== uid && ctx.P[k].team === team);
      ctx.P = await changePlayers(P => { for (const k of Object.keys(P)) if (P[k].team === team) delete P[k]; }, 'Капитан: отмена');
      for (const k of others) await send(k, `Капитан отменил регистрацию команды ${B(team)}.`);
      return send(chat, `Регистрация ${B(team)} отменена.`);
    }
    if (!admin) return;

    if (d === 'res') return resultMenu(chat, S);
    if (d === 'fix') {
      const M = compute(S);
      const done = order(S).filter(id => M[id].ready && M[id].wi != null).slice(-10).reverse();
      if (!done.length) return send(chat, 'Сыгранных матчей пока нет.');
      return send(chat, 'Какой матч исправить? (последние 10)', inline(done.map(id => [{ text: `${M[id].wi ? '' : '🏆 '}${M[id].A} — ${M[id].wi ? '🏆 ' : ''}${M[id].B}`.slice(0, 60), callback_data: 'm:' + id }])));
    }
    if (d.startsWith('m:')) {
      const id = d.slice(2), m = compute(S)[id];
      if (!m?.ready) return send(chat, 'Этот матч сейчас нельзя отметить.');
      return send(chat, `${roundName(S, id)}: ${B(m.A)} — ${B(m.B)}\nКто победил?`, inline([[{ text: '🏆 ' + m.A, callback_data: `w:${id}:0` }], [{ text: '🏆 ' + m.B, callback_data: `w:${id}:1` }], ...(m.wi != null ? [[{ text: '↩️ Стереть результат', callback_data: `clr:${id}` }]] : [])]));
    }
    if (d.startsWith('w:')) {
      const [, id, w] = d.split(':'), m = compute(S)[id], wi = +w;
      if (!m?.ready) return send(chat, 'Этот матч сейчас нельзя отметить.');
      return saveResult(u, chat, id, wi, m, ctx);
    }
    if (d.startsWith('clr:')) {
      const id = d.slice(4), m = compute(S)[id];
      const err = await commit(ctx, st => { delete st.res[id]; }, `${roundName(S, id)}: стёрт результат ${m.A} — ${m.B} (бот)`);
      return send(chat, err || 'Результат стёрт, матч снова в очереди.');
    }
    if (d === 'reg') { const err = await commit(ctx, st => { st.regOpen = !st.regOpen; if (st.regOpen) st.drawn = false; }, 'Регистрация: переключение'); return send(chat, err || `Регистрация ${ctx.S.regOpen ? 'открыта' : 'закрыта'}.`, manageMenu(ctx.S, isOwner(u))); }
    if (d.startsWith('tb:')) { const err = await commit(ctx, st => { st.tables.n = Math.min(16, Math.max(1, st.tables.n + (d === 'tb:+' ? 1 : -1))); }, 'Количество столов'); return send(chat, err || `Столов: ${ctx.S.tables.n}.`, manageMenu(ctx.S, isOwner(u))); }
    if (d === 'stats') return send(chat, await statsText());
    if (d === 'add') return ask(chat, `${ASK_ADD} Ответьте на это сообщение: название, @ник или имя, телефон. Через запятую, всё, кроме названия, можно пропустить.\nНапример: Пивные короли, @ivan_petrov, +7 999 123-45-67`, 'Название, @ник или имя, телефон');
    if (d === 'csv') {
      const { csv, n } = await buildCsv();
      const fd = new FormData();
      fd.append('chat_id', String(chat));
      fd.append('caption', `Команд: ${n}`);
      fd.append('document', new Blob([csv], { type: 'text/csv' }), 'komandy.csv');
      const j = await (await fetch(`https://api.telegram.org/bot${TOKEN}/sendDocument`, { method: 'POST', body: fd })).json();
      return j.ok ? null : send(chat, 'Не получилось отправить файл, попробуйте ещё раз.');
    }
    if (d === 'wipe?' && isOwner(u)) return send(chat, '🧹 Очистить турнир полностью?\nУдалятся все команды, результаты, столы, капитаны и статистика бота. Регистрация откроется заново. Название и число столов останутся.', inline([[{ text: '🧹 Да, очистить всё', callback_data: 'wipe!' }, { text: 'Нет', callback_data: 'noop' }]]));
    if (d === 'wipe!' && isOwner(u)) {
      let saved;
      try { saved = await archiveTeams(); }
      catch (e) { trackError('архив', e); return send(chat, `Не стал очищать: не получилось сохранить список команд (${esc(e.message)}).`); }
      const err = await commit(ctx, st => { const b = blank(); st.teams = b.teams; st.res = {}; st.renamed = {}; st.tables.on = {}; st.regOpen = true; st.drawn = false; }, 'Полная очистка турнира (бот)');
      if (err) return send(chat, err);
      ctx.P = await changePlayers(P => { for (const k of Object.keys(P)) delete P[k]; }, 'Капитаны: полная очистка');
      log('очистка', u.username);
      PENDING.n = 0; PENDING.kinds = {}; PENDING.users = {}; PENDING.errors = [];
      try { const { sha } = await readStats(); await writeStats(blankStats(), sha); } catch (e) { log('статистика', e.message); }
      return send(chat, '🧹 Готово: сетка пустая, регистрация открыта.' + (saved ? `\nПрежний список сохранён: ${esc(saved)}` : ''), manageMenu(ctx.S, true));
    }
    if (d === 'draw?') {
      const n = S.teams.filter(Boolean).length;
      if (n < 2) return send(chat, 'Для жеребьёвки нужно хотя бы 2 команды.');
      return send(chat, `Провести жеребьёвку для ${n} команд, столов: ${S.tables.n}? Регистрация закроется${Object.keys(S.res).length ? ', а ВСЕ результаты сотрутся' : ''}.\nЧисло столов меняется кнопками ➖➕ в ⚙️ Управление.`, inline([[{ text: '🎲 Да, жеребьёвка', callback_data: 'draw!' }, { text: 'Нет', callback_data: 'noop' }]]));
    }
    if (d.startsWith('draw!')) {
      const k = S.tables.n;
      const err = await commit(ctx, st => { st.teams = draw(st.teams); st.res = {}; st.tables.on = {}; st.tables.n = k; st.regOpen = false; st.drawn = true; }, `Жеребьёвка (бот), столов: ${k}`);
      if (err) return send(chat, err);
      log('жеребьёвка');
      return send(chat, `🎲 Готово! Столов: ${k}. Первые матчи уже рассажены, капитаны получили сообщения.`, inline([[{ text: 'Открыть сетку', url: PAGE_URL }]]));
    }
    if (d === 'teams') {
      const started = Object.keys(S.res).length > 0;
      const list = S.teams.map((t, i) => [t, i]).filter(([t]) => t);
      const capOf = t => { const ms = Object.keys(ctx.P).filter(k => ctx.P[k].team === t), c = ms.find(k => ctx.P[k].role !== 'm'); return (c && ctx.P[c].name ? ' · ' + ctx.P[c].name : '') + (c && ctx.P[c].user ? ' · @' + ctx.P[c].user : '') + (c && ctx.P[c].phone ? ' · ' + ctx.P[c].phone : '') + (ms.length > 1 ? ` +${ms.length - (c ? 1 : 0)}` : ''); };
      const txt = `${B('Команды')} (${list.length})\n` + (list.map(([t], k) => `${k + 1}. ${esc(t)}${esc(capOf(t))}`).join('\n') || 'пока никого');
      if (started || !list.length) return send(chat, txt);
      const btns = list.map(([t, i]) => [{ text: '❌ ' + t, callback_data: 'rm?' + i }]);
      await send(chat, txt, inline(btns.slice(0, 80)));
      for (let i = 80; i < btns.length; i += 80) await send(chat, 'Удалить команду (продолжение):', inline(btns.slice(i, i + 80)));
      return;
    }
    if (d.startsWith('rm?')) {
      const i = +d.slice(3), t = S.teams[i]; if (!t) return;
      return send(chat, `Удалить команду ${B(t)}?`, inline([[{ text: 'Да, удалить', callback_data: `rm!${i}:${hex(await sha256(t)).slice(0, 12)}` }, { text: 'Нет', callback_data: 'noop' }]]));
    }
    if (d.startsWith('rm!')) {
      const [i, h] = d.slice(3).split(':'), full = S.teams[+i];
      if (!full || hex(await sha256(full)).slice(0, 12) !== h) return send(chat, 'Список изменился, откройте его заново.');
      const e2 = await commit(ctx, st => { if (st.teams[+i] !== full) return 'Список изменился, откройте его заново.'; st.teams[+i] = ''; }, `Админ удалил команду ${full}`);
      if (e2) return send(chat, e2);
      const ms = Object.keys(ctx.P).filter(k => ctx.P[k].team === full);
      if (ms.length) { ctx.P = await changePlayers(P => { for (const k of ms) delete P[k]; }, 'Команда удалена админом'); for (const k of ms) await send(k, `Ваша команда ${B(full)} удалена из турнира организатором.`); }
      return send(chat, `Команда ${B(full)} удалена.`);
    }
  }

  // ---------- API для сайта (вход организатора по паролю) ----------
  const PASSWORD = env.ADMIN_PASSWORD && env.ADMIN_PASSWORD !== '-' ? String(env.ADMIN_PASSWORD) : '';
  async function passOk(p) {
    if (!PASSWORD || typeof p !== 'string') return false;
    const [a, b] = [await sha256('pw:' + p), await sha256('pw:' + PASSWORD)];
    let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
    return d === 0;
  }
  async function api(body) {
    if (!PASSWORD) return { status: 503, error: 'Пароль организатора не задан (секрет ADMIN_PASSWORD).' };
    if (!(await passOk(body?.password))) { await sleep(1000); return { status: 401, error: 'Неверный пароль' }; }
    const op = body.op || {};
    if (op.type === 'login') return { status: 200, ok: true };
    const ctx = {};
    if (!['result', 'teams', 'add', 'tables', 'restore', 'rename', 'remove'].includes(op.type)) return { status: 400, error: 'Неизвестное действие' };
    // Телефон из формы сайта: только в зашифрованный список капитанов, в публичный bracket.json он не попадает.
    const phone = op.type === 'add' && op.phone ? normPhone(op.phone) : null;
    if (op.type === 'add' && op.phone && !phone) return { status: 400, error: 'Не похоже на номер телефона' };
    const change = st => applyOp(st, op), message = st => opMessage(op, st);
    const err = await commit(ctx, change, message);
    if (err) return { status: 409, error: err };
    let warn;
    if (op.type === 'add') {
      const team = String(op.name).replace(/\s+/g, ' ').trim();
      try {
        await changePlayers(P => { delete P['site:' + team]; if (phone) P['site:' + team] = { team, user: '', phone }; }, 'Сайт: телефон команды');
      } catch (e) { trackError('телефон с сайта', e); if (phone) warn = 'Команда добавлена, но телефон не сохранился.'; }
    }
    return { status: 200, ok: true, state: ctx.S, warn };
  }

  return {
    api,
    // Одно обновление от Telegram (вебхук).
    async handleUpdate(up) {
      await track(up).catch(() => {});
      const t = (up.message?.text || '').trim();
      if (SUPPORT && up.message?.chat.type === 'private' && (t === '🆘 Поддержка' || t === '/support')) { await supportMessage(up.message.chat.id); return flushStats(); }
      try {
        const { S, sha } = await loadBracket(), ctx = { S, sha, P: withTeams(S, (await loadPlayers()).P) };
        const from = up.message?.from || up.callback_query?.from;
        if (from && isAdmin(from) && (up.message?.chat.type || 'private') === 'private') await rememberAdmin(from);
        if (up.message) await onMessage(up.message, ctx);
        else if (up.callback_query) await onCallback(up.callback_query, ctx);
      } catch (e) {
        log('ошибка', e.stack || e.message);
        trackError('бот', e);
        const c = up.message?.chat.id || up.callback_query?.message?.chat.id;
        if (c) await send(c, 'Что-то пошло не так, попробуйте ещё раз.' + (SUPPORT ? ` Если не помогает, напишите в поддержку: @${esc(SUPPORT)}` : ''));
      }
      await flushStats();
    },
    // Раз в минуту: подхватить изменения с сайта, рассадить по столам, разослать новости.
    async sync() {
      try {
        const { S } = await loadBracket();
        const probe = clone(S); assign(probe);
        if (serialize(probe) !== serialize(S)) await commit({}, () => {}, 'Очередь: рассадка по столам');
        else await announce(S);
      } catch (e) { log('sync', e.message); trackError('рассылка', e); }
      try { await backupTeams(); } catch (e) { log('резервный список', e.message); }
      await flushStats();
    },
    // Подключить вебхук к адресу воркера.
    async setup(url) {
      const hook = await tg('setWebhook', { url, secret_token: await webhookSecret(TOKEN), allowed_updates: ['message', 'callback_query'], drop_pending_updates: false });
      await tg('setMyCommands', { commands: [
        { command: 'start', description: 'Меню' }, { command: 'register', description: 'Зарегистрировать команду' },
        { command: 'bracket', description: 'Турнирная сетка' }, { command: 'queue', description: 'Очередь и столы' }, { command: 'team', description: 'Моя команда' }, { command: 'support', description: 'Поддержка' }] });
      const me = await tg('getMe', {});
      return { ok: !!hook, bot: me?.username, webhook: url, repo: `${REPO}@${BRANCH}`, admins: [...ADMINS] };
    }
  };
}
