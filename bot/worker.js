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
