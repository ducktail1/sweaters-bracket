# Турнирная сетка · The Sweaters

Сетка плей-офф на 32, 64 или 128 команд (по числу зарегистрированных) для Moscow Beer Pong Club (первый круг → финал + матч за 3-е место) и Telegram-бот турнира.

| Файл | Что это |
|---|---|
| `index.html`, `app.js`, `bracket.js`, `logo.png` | Сайт (GitHub Pages) |
| `bracket.json` | Состояние турнира: команды, столы, победители. Каждое изменение — коммит |
| `players.enc` | Капитаны команд из бота (зашифровано ключом из токена бота) |
| `bot-state.json` | О каком состоянии бот уже разослал новости |
| `bot/core.js`, `bot/worker.js`, `news.js`, `wrangler.toml` | Бот на Cloudflare Workers |
| `.github/workflows/deploy-bot.yml` | Автодеплой бота при пуше |

## Бот
Команды: 📝 Регистрация (одна команда на аккаунт), 🏆 Сетка (кнопка на сайт), ⏳ Очередь (столы и кто следующий), 👥 Моя команда.
Админы: ✏️ Результат (победитель), 📋 Таблица, ⚙️ Управление (регистрация, жеребьёвка с выбором числа столов, столы ±, удалить команду).
Капитаны получают личные сообщения: «ваш матч, стол N», итог матча, следующий соперник. Общие новости — в `CHAT_ID`, если задан.
Раз в минуту бот сверяется с `bracket.json`, так что результаты, внесённые на сайте, тоже рассаживают столы и рассылаются.

## Настройка (один раз)
Подробная пошаговая инструкция: [ZAPUSK.md](ZAPUSK.md).

1. GitHub Pages: Settings → Pages → Deploy from a branch → `main`, `/ (root)`. Репозиторий должен быть публичным.
2. Cloudflare: зарегистрироваться, в Workers & Pages выбрать поддомен `*.workers.dev`. My Profile → API Tokens → Create Token → шаблон «Edit Cloudflare Workers». Account ID — на главной странице Workers.
3. GitHub → Settings → Secrets and variables → Actions:
   - Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `TELEGRAM_TOKEN` (от @BotFather), `BOT_GITHUB_TOKEN` (fine-grained токен только на этот репозиторий, Contents: Read and write), `ADMIN_PASSWORD` (пароль организатора для сайта).
   - Variables: `ADMINS` — ники админов через запятую без @; `CHAT_ID` — чат/канал для общих новостей (необязательно).
4. Actions → «Бот → Cloudflare Workers» → Run workflow. Шаг деплоя сам подключит вебхук (или откройте `https://sweaters-bracket-bot.<поддомен>.workers.dev/setup`).

Сменили админов — поменяйте `ADMINS` и снова Run workflow.

## Организатор на сайте
Кнопка «Организатор» → пароль `ADMIN_PASSWORD`. Сайт отправляет изменения в воркер (`/api`), а тот коммитит их своим токеном, так что GitHub-токен в браузер не попадает. Адрес воркера деплой сам записывает в `config.json`.
