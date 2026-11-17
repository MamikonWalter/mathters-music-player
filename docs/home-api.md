# Домашний API и туннель

PWA не может скачивать аудио напрямую из браузера, поэтому поиск, загрузка и стриминг идут через
небольшой HTTP-сервер на домашнем ПК. Статика остаётся на Cloudflare, избранное — в Firebase.

## Запуск

```bash
npm run api
```

При первом запуске сервер создаёт токен и печатает его в консоли:

```
Mathters home API
  URL:   http://127.0.0.1:8788
  TOKEN: xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
  DATA:  C:\Users\<you>\AppData\Roaming\Mathters
```

Токен сохраняется в `config.json` рядом с данными десктопа, поэтому кэш audio и `yt-dlp.exe`
используются общие — треки не скачиваются дважды.

Переменные окружения (в `.env`, файл не попадает в Git):

| Переменная | Назначение |
| --- | --- |
| `MATTERS_API_PORT` | Порт локального API, по умолчанию `8788` |
| `MATTERS_API_HOST` | Адрес прослушивания, по умолчанию `127.0.0.1` |
| `MATTERS_API_TOKEN` | Переопределяет сгенерированный токен |
| `MATTERS_DATA_DIR` | Папка данных, по умолчанию папка пользователя Electron |
| `MATTERS_CORS_ORIGINS` | Дополнительные разрешённые origins через запятую |
| `VITE_MATTERS_API_URL` | Публичный адрес API для PWA (без завершающего `/`) |
| `VITE_MATTERS_API_TOKEN` | Токен, встраиваемый в клиентский бандл |

После изменения `.env` нужно пересобрать и выложить сайт:

```bash
npm run deploy
```

## Автозапуск при входе в Windows

Один раз установите два задания Планировщика:

```powershell
powershell -ExecutionPolicy Bypass -File tools\install-autostart.ps1
```

Создаются задания `Mathters Home API` и `Mathters Cloudflare Tunnel` — оба запускаются скрыто при
входе в текущего пользователя и перезапускаются при сбое. Удаление:

```powershell
powershell -ExecutionPolicy Bypass -File tools\install-autostart.ps1 -Remove
```

Туннель пишет адрес в `tools\cloudflared.log` — строки с `trycloudflare.com`. Поскольку это быстрый
туннель, адрес меняется при каждом запуске Windows и его нужно заново вставлять в шестерёнке PWA.

## Быстрый туннель (для проверки)

```bash
.\tools\cloudflared.exe tunnel --no-autoupdate --url http://127.0.0.1:8788
```

cloudflared напечатает адрес вида `https://xxxx.trycloudflare.com`. Он **меняется при каждом
перезапуске**, но пересобирать PWA не нужно: откройте в приложении шестерёнку в правом верхнем углу,
вставьте новый адрес и токен из консоли `npm run api` и нажмите «Сохранить и проверить».
Настройки хранятся в localStorage конкретного браузера и перекрывают значения из `.env`.

Именованный туннель с постоянным адресом можно создать только при наличии домена, добавленного
в аккаунт Cloudflare (зоны). Worker на `workers.dev` для этого не подходит.

## Постоянный туннель (рекомендуется)

1. `cloudflared tunnel login` — откроется браузер, нужно выбрать домен Cloudflare.
2. `cloudflared tunnel create mathters` — создаст туннель и файл credentials.
3. `cloudflared tunnel route dns mathters api.example.com` — добавит DNS-запись.
4. Создать `config.yml`:

   ```yaml
   tunnel: <uuid из шага 2>
   credentials-file: C:\Users\<you>\.cloudflared\<uuid>.json
   ingress:
     - hostname: api.example.com
       service: http://127.0.0.1:8788
     - service: http_status:404
   ```

5. `cloudflared tunnel --config config.yml run mathters`
6. В `.env`: `VITE_MATTERS_API_URL=https://api.example.com`, затем `npm run deploy`.

## Endpoints

| Метод | Путь | Что делает |
| --- | --- | --- |
| `GET` | `/api/health` | Проверка доступности без токена |
| `GET` | `/api/search?q=` | Поиск через YouTube Data API, а при отсутствии ключа — через yt-dlp |
| `GET` | `/api/resolve/:id` | Гарантирует загрузку трека в кэш и возвращает URL потока |
| `GET` | `/api/stream/:id` | Отдаёт аудио с поддержкой `Range` (перемотка) |
| `POST` | `/api/ytdlp/update` | Обновляет yt-dlp |
| `POST` | `/api/import/spotify` | Запускает фоновый импорт, возвращает `jobId` |
| `GET` | `/api/import/spotify/status?jobId=` | Прогресс и найденные треки |
| `POST` | `/api/import/spotify/cancel` | Отменяет импорт |

Все запросы, кроме `/api/health`, требуют заголовок `x-mathters-token` или параметр `token`.
Параметр нужен только для `<audio src>`, который не умеет передавать заголовки.

## Безопасность

Токен встраивается в публичный JS-бандл PWA — это защита от случайного доступа, а не полноценная
авторизация. Для реальной защиты повесьте Cloudflare Access на домен API или вынесите авторизацию
на сервер. Кэш аудио хранится только на устройстве и в Firebase не синхронизируется.
