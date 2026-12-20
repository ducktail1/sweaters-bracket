# Турнирная сетка · The Sweaters

Онлайн-сетка плей-офф на 32 команды для Moscow Beer Pong Club: 1/16, 1/8, четвертьфиналы, полуфиналы, финал и матч за 3-е место.

- `index.html`, `app.js`, `bracket.js` — страница (GitHub Pages).
- `bracket.json` — состояние турнира: команды и счёт. Каждое сохранение организатора — коммит сюда.
- `.github/workflows/notify.yml` + `scripts/notify.mjs` — после каждого изменения `bracket.json` бот шлёт новости в Telegram.

## Организатор
Кнопка «Организатор» → вставить GitHub-токен (fine-grained, доступ только к этому репозиторию, Contents: Read and write). Токен хранится только в браузере.

## Бот
Секреты репозитория: `TELEGRAM_TOKEN` (от @BotFather) и `TELEGRAM_CHAT_ID` (чат или канал, куда бот добавлен).
Проверка без отправки: `node scripts/notify.mjs old.json bracket.json`.
