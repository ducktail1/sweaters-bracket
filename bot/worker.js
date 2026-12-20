// Cloudflare Worker: принимает вебхук Telegram и раз в минуту сверяется с сайтом.
import { createBot, webhookSecret } from './core.js';

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const bot = createBot(env);
    if (url.pathname === '/tg' && req.method === 'POST') {
      if (req.headers.get('X-Telegram-Bot-Api-Secret-Token') !== (await webhookSecret(env.TELEGRAM_TOKEN))) return new Response('forbidden', { status: 403 });
      const up = await req.json();
      // Отвечаем Telegram сразу, а работу доделываем в фоне, чтобы он не слал обновление повторно.
      ctx.waitUntil(bot.handleUpdate(up));
      return new Response('ok');
    }
    if (url.pathname === '/api') {
      // Сайт на github.io обращается сюда с паролем организатора; токен GitHub живёт только в воркере.
      const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type' };
      if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
      if (req.method !== 'POST') return new Response('POST only', { status: 405, headers: cors });
      let body = null; try { body = await req.json(); } catch {}
      const r = await bot.api(body);
      return Response.json(r, { status: r.status, headers: cors });
    }
    if (url.pathname === '/setup') {
      const r = await bot.setup(url.origin + '/tg');
      return Response.json(r, { status: r.ok ? 200 : 500 });
    }
    return new Response('Sweaters bracket bot работает. Откройте /setup, чтобы подключить вебхук.');
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(createBot(env).sync().catch(e => console.log('sync', e.message)));
  }
};
