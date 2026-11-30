# Mathters — музыкальный плеер для Windows и Android

Десктопное приложение (Electron + React), которое ищет музыку через официальный **YouTube Data API v3**, играет только звук и хранит избранное локально. На Android используется нативный плеер Media3/ExoPlayer с фоновой очередью и уведомлением, а WebView служит только интерфейсом.

![stack](https://img.shields.io/badge/Electron-45-2b2e3a) ![stack](https://img.shields.io/badge/React-19-2b2e3a) ![stack](https://img.shields.io/badge/Vite-8-2b2e3a)

![Интерфейс Mathters](docs/screenshot.png)

Слева — меню и подборки, в центре — главная, поиск и избранное, внизу — панель плеера с управлением, избранным, перемоткой и громкостью.

## Что умеет

- 🔍 поиск песен по названию, исполнителю или запросу — через YouTube Data API v3;
- ▶️ воспроизведение только звука (без видео), с прогресс-баром, перемоткой, громкостью и автопереходом к следующему треку; кнопки **случайного порядка** (перемешивает текущий список) и **повтора** (зацикливает текущий трек) — в панели плеера;
- ➕ очередь воспроизведения: кнопка со значком списка рядом с сердечком ставит трек следующим. Очередь важнее случайного порядка: добавленные треки играют по порядку, а после них снова работает обычный выбор (random при shuffle или следующий по списку);
- ♥ избранное с поиском по сохранённым трекам, хранится в `favorites.json`;
- 💾 кэш скачанных аудиодорожек — повторный запуск трека мгновенный, работает без повторной загрузки; лимит кэша — **300 МБ**, при переполнении удаляются самые старые дорожки;
- 🎧 импорт Liked Songs из Spotify одним CSV/JSON-файлом: Mathters сам находит треки на YouTube и добавляет их в избранное;
- 🖼️ фотоподборки для быстрого старта и фирменный знак Mathters;
- 🌙 светлый интерфейс в две колонки: меню и контент, снизу — панель плеера; горячая клавиша `Space` — плей/пауза.

## Требования

### Windows

- Windows 10/11
- Node.js 20.19+ (у вас уже стоит Node 24)
- Интернет и ключ YouTube Data API v3

### Android

- Android 7.0+ (API 24)
- Node.js 20.19+, Android SDK (platform 36, build-tools), JDK 21
- `ANDROID_HOME` (например, `C:\Users\<вас>\AppData\Local\Android\Sdk`)
- Для установки по USB — включённая отладка по USB и разрешение «Установка через USB» (MIUI)
- Ключ YouTube Data API v3 нужен только для поиска; избранное синхронизируется через GitHub

## Быстрый старт (Windows)

```powershell
npm.cmd install
npm.cmd run dev
```

> В PowerShell команда `npm` может блокироваться политикой выполнения скриптов — используйте `npm.cmd` (или `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`).

При первом запуске приложение попросит ключ YouTube API. Вставьте его прямо в окне — ключ сохранится в `config.json` в папке данных приложения.

Альтернатива: впишите ключ в файл `.env`:

```
YOUTUBE_API_KEY=AIzaSy...
```

и перезапустите приложение.

### Где взять ключ YouTube Data API v3

1. Откройте [Google Cloud Console](https://console.cloud.google.com/) и создайте проект.
2. **APIs & Services → Library** → найдите **YouTube Data API v3** → **Enable**.
3. **APIs & Services → Credentials → Create credentials → API key** → скопируйте ключ.
4. Вставьте ключ в Mathters.

Квота бесплатного тарифа — 10 000 единиц в день. Один поиск стоит ~101 единицу (поиск + длительности), то есть примерно **100 поисков в день**. Кэш и избранное квоту не тратят.

## Сборка и установка

### Windows (ПК)

```powershell
npm.cmd install
npm.cmd run dist            # NSIS-установщик и portable в папке release/
npm.cmd run dist:portable   # только portable .exe
```

Готовые файлы появятся в `release/`. Установщик `Mathters Setup 1.0.0.exe` создаёт ярлыки на рабочем столе и в меню «Пуск». Иконку можно заменить, положив `build/icon.ico` (256×256).

### Android (debug)

```powershell
npm.cmd run build
npx.cmd cap sync android
$env:ANDROID_HOME = 'C:\Users\<вас>\AppData\Local\Android\Sdk'
.\gradlew.bat :app:assembleDebug
```

APK: `android\app\build\outputs\apk\debug\app-debug.apk`.

```powershell
adb install -r android\app\build\outputs\apk\debug\app-debug.apk
```

Флаг `-r` сохраняет данные приложения; debug-сборку можно так обновлять поверх debug-сборки.

### Android (release)

Ключ подписи и пароли хранятся **вне репозитория**. Создайте там `signing.properties`:

```properties
storeFile=C:/path/outside/repo/mathters-release.p12
storePassword=<пароль хранилища>
keyAlias=mathters
keyPassword=<тот же пароль, что storePassword для PKCS12>
```

Затем соберите release, передав путь к этому файлу (сам файл в Git не попадает):

```powershell
$env:MATHTERS_SIGNING_PROPERTIES = 'C:\path\outside\repo\signing.properties'
.\gradlew.bat :app:assembleRelease
```

APK: `android\app\build\outputs\apk\release\app-release.apk`.

- Minification (R8) в release отключена: Capacitor-плагины, Media3 и yt-dlp используют reflection/JNI, и обфускация легко ломает мост.
- Отладка WebView в release выключена: `debuggable=false`, и Capacitor не включает `webContentsDebuggingEnabled`. Сборка не открывает отладочный сокет.
- Обновлять release поверх release можно так же через `adb install -r` — данные останутся. `versionCode` перед каждым новым выпуском нужно увеличивать.

Release подписан другим ключом, поэтому **не устанавливается поверх debug-версии** — `adb install -r` вернёт `INSTALL_FAILED_UPDATE_INCOMPATIBLE`. Ничего удалять автоматически не нужно: сначала убедитесь, что избранное синхронизировано с GitHub, затем вручную удалите приложение с телефона и установите `app-release.apk`. Локальный кэш и настройки при этом исчезнут, избранное восстановится из синхронизации.

## Обновление

- **Windows:** запустите свежий установщик из `release/` поверх прежней версии — `config.json`, `favorites.json`, `spotify-import.json`, кэш и `yt-dlp.exe` в `%APPDATA%\Mathters\` сохраняются. Portable-версию достаточно заменить новым `.exe`.
- **Android debug:** `adb install -r android\app\build\outputs\apk\debug\app-debug.apk`.
- **Android release:** `adb install -r android\app\build\outputs\apk\release\app-release.apk` — только поверх release, подписанного тем же ключом, и с большим `versionCode`. Переход с debug на release описан выше.

## Как работает воспроизведение

YouTube не отдаёт прямой аудиопоток через API, поэтому звук достаётся локально программой [yt-dlp](https://github.com/yt-dlp/yt-dlp):

1. при первом запуске Mathters скачивает `yt-dlp.exe` в папку данных приложения;
2. при клике на трек yt-dlp сохраняет лучший аудиопоток в кэш (`audio-cache`);
3. файл отдаётся в `<audio>` через внутренний протокол `media://` с поддержкой перемотки (HTTP Range);
4. повторное включение трека играет уже из кэша.

На Android проверка и обновление yt-dlp выполняются нативным слоем перед загрузкой любого незакешированного трека — одинаково для интерфейса, фонового плеера и предзагрузки. Кэшированные треки играют сразу, без сети и без ожидания предзагрузки другого трека; размер кэша обновляется в интерфейсе автоматически после загрузки и очистки. Если обновление или загрузка не удались, ошибка показывается в приложении и в уведомлении; после трёх неудач подряд очередь останавливается.

Если YouTube что-то сломал (обычно раз в несколько недель), нажмите **«Обновить yt-dlp»** в левом нижнем углу — этого почти всегда достаточно.

> ⚠️ Скачивание потоков с YouTube может нарушать условия использования сервиса. Используйте приложение для личного прослушивания.

## Импорт Liked Songs из Spotify

На странице **«Избранное»** нажмите **«Импорт из Spotify»**. Приложение принимает:

- **CSV из [Exportify](https://exportify.net/)** — самый быстрый вариант: войдите через Spotify и нажмите Export для Liked Songs;
- **`YourLibrary.json`** из официального архива Spotify (Аккаунт → Конфиденциальность → «Скачать ваши данные»).

Mathters ищет каждый трек через `yt-dlp` и добавляет в избранное. **Квота YouTube Data API при этом не расходуется.** Импорт 798 песен занимает примерно 20–40 минут, показывает прогресс, не удаляет уже добавленные треки и может быть прерван. При повторном запуске уже обработанные треки пропускаются.

## Лимит кэша

Кэш `audio-cache` ограничен **300 МБ**. После каждой загрузки и при запуске приложение проверяет размер: если он больше лимита, удаляются самые старые файлы по времени попадания в кэш. Это не дневной лимит, а общий размер папки. Незавершённые загрузки (`.part`, `.ytdl`, `.download`) не удаляются. Текущий размер виден в левом нижнем углу: `Кэш X / 300 МБ`.

## Где хранятся данные

`%APPDATA%\Mathters\`

- `config.json` — ключ API;
- `favorites.json` — избранное;
- `spotify-import.json` — карта импортированных Spotify-треков (для безопасного продолжения импорта);
- `audio-cache\` — скачанные дорожки (максимум 300 МБ);
- `bin\yt-dlp.exe` — бинарник yt-dlp.

### Android

Данные приложения живут в `/data/data/com.mathters.music/`:

- `files/audio\` — кэш аудио (по умолчанию до **1 ГБ**, лимит меняется в панели «Кэш»);
- `shared_prefs/mathters_ytdlp.xml` — настройки кэша;
- `shared_prefs/mathters_secure_store.xml` и ключ `mathters_sync_keys` в Android Keystore — токен GitHub для синхронизации.

При первом запуске Mathters автоматически переносит ключ, избранное, кэш и yt-dlp из старой папки `%APPDATA%\Wave\`.

Удаление этих файлов сбрасывает настройки/кэш.

## Структура проекта

```
electron/
  main.js          главный процесс: окно, IPC, протокол media://, кэш
  preload.js       безопасный мост window.api для рендерера
  lib/youtube.js   YouTube Data API v3: поиск, длительности, ошибки квоты
  lib/ytdlp.js     скачивание yt-dlp, кэш с лимитом 300 МБ, поиск треков
  lib/spotify.js   разбор CSV Exportify и YourLibrary.json
  lib/store.js     JSON-хранилище с атомарной записью
src/
  App.jsx          состояние приложения, поиск, избранное, очередь
  assets/moods/    фотографии подборок для главного экрана
  components/      Sidebar, HomeView, PlayerBar, TrackList, ApiKeyGate, SpotifyImport, иконки
  lib/format.js    форматирование времени/размеров/просмотров
  lib/moods.js     подборки-настроения для главного экрана
  styles.css       светлая тема и раскладка с нижней панелью плеера
public/favicon.svg иконка приложения
build/icon.png     иконка для Windows
docs/IMAGE_CREDITS.md источники фотографий
index.html         точка входа Vite + CSP
```

## Лицензии

- `youtubedl-android` (`io.github.junkfood02.youtubedl-android:library` и `:ffmpeg`) — библиотека, которая тянет yt-dlp, QuickJS и FFmpeg в Android-приложении. Она распространяется по лицензии **GPL-3.0**: <https://github.com/yausername/youtubedl-android/blob/master/LICENSE>. При распространении APK нужно соблюдать условия GPL-3.0, в том числе предоставить соответствующий исходный код под той же лицензией.
- Сборки FFmpeg и yt-dlp могут иметь дополнительные лицензионные требования; проверяйте их состав перед публичным распространением.

## Возможные проблемы

| Симптом | Решение |
| --- | --- |
| «Ключ API не задан» | Вставьте ключ в окне приветствия или в `.env` |
| «Дневная квота исчерпана» | Подождите до следующего дня или создайте новый ключ в другом проекте Google Cloud |
| «YouTube просит подтвердить, что вы не робот» | Подождите 10–20 минут, обновите yt-dlp, попробуйте другой трек |
| Ошибка 403 / трек не играет | «Обновить yt-dlp» в боковой панели, затем очистите кэш |
| `npm` не запускается в PowerShell | Используйте `npm.cmd` |
| Нужно поменять ключ | Нажмите на статус «YouTube API подключён» внизу слева |
