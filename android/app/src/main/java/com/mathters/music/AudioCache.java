package com.mathters.music;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.PowerManager;
import android.util.Log;

import com.getcapacitor.JSObject;
import com.yausername.ffmpeg.FFmpeg;
import com.yausername.youtubedl_android.YoutubeDL;
import com.yausername.youtubedl_android.YoutubeDL.UpdateChannel;
import com.yausername.youtubedl_android.YoutubeDL.UpdateStatus;
import com.yausername.youtubedl_android.YoutubeDLRequest;
import com.yausername.youtubedl_android.YoutubeDLResponse;

import java.io.File;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Calendar;
import java.util.Set;
import java.util.TimeZone;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import kotlin.Unit;
import kotlin.jvm.functions.Function3;

/** Общий загрузчик и кэш аудио: используется и мостом Capacitor, и фоновым сервисом. */
public final class AudioCache {
    private static final String TAG = "AudioCache";
    private static final String PREFS = "mathters_ytdlp";
    private static final String KEY_LIMIT = "cacheLimitBytes";
    private static final String KEY_FRESH_CHECK_MS = "lastYtdlpFreshCheckMs";
    private static final String KEY_FRESH_VERSION = "lastYtdlpFreshVersion";
    private static final long DEFAULT_CACHE_LIMIT = 1024L * 1024L * 1024L;
    private static final long FRESH_MAX_AGE_MS = 60L * 24L * 60L * 60L * 1000L;
    private static final Set<String> ACTIVE_DOWNLOADS = ConcurrentHashMap.newKeySet();
    private static final CopyOnWriteArrayList<ProgressListener> LISTENERS = new CopyOnWriteArrayList<>();
    private static final CopyOnWriteArrayList<CacheStatsListener> STATS_LISTENERS = new CopyOnWriteArrayList<>();
    private static final Object DOWNLOAD_LOCK = new Object();

    private static final AtomicBoolean INITIALIZED = new AtomicBoolean(false);
    private static final AtomicBoolean INITIALIZING = new AtomicBoolean(false);
    private static volatile String INIT_ERROR = null;
    private static volatile Context APP_CONTEXT = null;

    private static final Object FRESH_LOCK = new Object();
    private static boolean FRESH_OK = false;
    private static volatile String FRESH_ERROR = null;

    private AudioCache() {}

    public interface ProgressListener {
        void onProgress(String videoId, float percent, long etaSeconds, String line);
    }

    public interface CacheStatsListener {
        void onCacheStats(JSObject stats);
    }

    public static void addProgressListener(ProgressListener listener) {
        if (listener != null) LISTENERS.addIfAbsent(listener);
    }

    public static void removeProgressListener(ProgressListener listener) {
        if (listener != null) LISTENERS.remove(listener);
    }

    public static void addCacheStatsListener(CacheStatsListener listener) {
        if (listener != null) STATS_LISTENERS.addIfAbsent(listener);
    }

    public static void removeCacheStatsListener(CacheStatsListener listener) {
        if (listener != null) STATS_LISTENERS.remove(listener);
    }

    public static synchronized void init(Context context) {
        if (context == null) return;
        APP_CONTEXT = context.getApplicationContext();
        initAsync();
        cleanupIncompleteDownloads();
        enforceCacheLimit();
    }

    private static Context context() {
        Context ctx = APP_CONTEXT;
        if (ctx == null) throw new IllegalStateException("AudioCache не инициализирован");
        return ctx;
    }

    private static void initAsync() {
        if (INITIALIZED.get() || INITIALIZING.getAndSet(true)) return;
        final Context ctx = context();
        new Thread(() -> {
            try {
                YoutubeDL.getInstance().init(ctx);
                FFmpeg.getInstance().init(ctx);
                INITIALIZED.set(true);
                INIT_ERROR = null;
                Log.i(TAG, "youtubedl-android initialized");
            } catch (Throwable e) {
                INIT_ERROR = safeMsg(e);
                Log.e(TAG, "youtubedl-android init failed", e);
            } finally {
                INITIALIZING.set(false);
            }
        }, "ytdlp-init").start();
    }

    public static void ensureInit() throws Exception {
        if (INITIALIZED.get()) return;
        initAsync();
        for (int i = 0; i < 120; i++) {
            if (INITIALIZED.get()) return;
            if (!INITIALIZING.get() && INIT_ERROR != null) break;
            Thread.sleep(500);
        }
        if (!INITIALIZED.get()) {
            throw new Exception(INIT_ERROR != null ? INIT_ERROR : "youtubedl-android не инициализирован");
        }
    }

    /** Сбрасывает кэш проверки: ручное обновление из UI должно учитываться нативным плеером. */
    public static void resetFreshState() {
        synchronized (FRESH_LOCK) {
            FRESH_OK = false;
            FRESH_ERROR = null;
            try {
                prefs().edit().remove(KEY_FRESH_CHECK_MS).remove(KEY_FRESH_VERSION).apply();
            } catch (Throwable ignored) {}
        }
    }

    private static String ytdlpVersion(Context ctx) {
        try {
            String version = YoutubeDL.getInstance().version(ctx);
            return version == null ? "" : version.trim();
        } catch (Throwable e) {
            return "";
        }
    }

    private static boolean isOldYtdlpVersion(String version) {
        Matcher m = Pattern.compile("^(\\d{4})\\.(\\d{2})\\.(\\d{2})").matcher(version == null ? "" : version);
        if (!m.find()) return true;
        try {
            Calendar calendar = Calendar.getInstance(TimeZone.getTimeZone("UTC"));
            calendar.clear();
            calendar.set(Integer.parseInt(m.group(1)), Integer.parseInt(m.group(2)) - 1, Integer.parseInt(m.group(3)));
            long timestamp = calendar.getTimeInMillis();
            return timestamp <= 0 || System.currentTimeMillis() - timestamp > FRESH_MAX_AGE_MS;
        } catch (Throwable e) {
            return true;
        }
    }

    private static UpdateChannel updateChannel(String name) {
        if ("NIGHTLY".equals(name)) {
            return new UpdateChannel("https://api.github.com/repos/yt-dlp/yt-dlp-nightly-builds/releases/latest");
        }
        return new UpdateChannel("https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest");
    }

    private static void markFresh(String version) {
        FRESH_OK = true;
        FRESH_ERROR = null;
        try {
            prefs().edit()
                    .putLong(KEY_FRESH_CHECK_MS, System.currentTimeMillis())
                    .putString(KEY_FRESH_VERSION, version == null ? "" : version)
                    .apply();
        } catch (Throwable ignored) {}
    }

    /**
     * Проверяет и при необходимости обновляет yt-dlp перед любой загрузкой из YouTube.
     * Вызывается только с фонового потока: обновление может занять до нескольких минут.
     */
    public static void ensureYtdlpFresh() throws Exception {
        if (FRESH_OK) return;
        synchronized (FRESH_LOCK) {
            if (FRESH_OK) return;
            Context ctx = context();
            String before = ytdlpVersion(ctx);
            if (!isOldYtdlpVersion(before)) {
                markFresh(before);
                return;
            }
            Log.i(TAG, "yt-dlp version is old (" + (before.isEmpty() ? "unknown" : before) + "), updating from native layer");
            Throwable lastFailure = null;
            String[] channels = {"STABLE", "NIGHTLY"};
            for (String channel : channels) {
                try {
                    UpdateStatus status = YoutubeDL.getInstance().updateYoutubeDL(ctx, updateChannel(channel));
                    String after = ytdlpVersion(ctx);
                    Log.i(TAG, "yt-dlp update via " + channel + ": " + before + " -> "
                            + (after.isEmpty() ? "?" : after) + " (" + status + ")");
                    if (!isOldYtdlpVersion(after)) {
                        markFresh(after);
                        return;
                    }
                    lastFailure = new Exception("после обновления (" + channel + ") версия всё ещё устарела: "
                            + (after.isEmpty() ? "неизвестна" : after));
                } catch (Throwable e) {
                    lastFailure = e;
                    Log.w(TAG, "yt-dlp update via " + channel + " failed", e);
                }
            }
            FRESH_ERROR = safeMsg(lastFailure);
            throw new Exception("yt-dlp устарел (" + (before.isEmpty() ? "версия неизвестна" : before)
                    + ") и не обновился: " + FRESH_ERROR);
        }
    }

    public static String safeMsg(Throwable e) {
        String msg = e == null ? "Неизвестная ошибка" : String.valueOf(e.getMessage());
        if (msg == null || msg.trim().isEmpty()) msg = String.valueOf(e);
        msg = msg.replaceAll("[\\r\\n\\t]+", " ").replaceAll("\\s{2,}", " ").trim();
        if (msg.length() > 500) msg = msg.substring(0, 500) + "…";
        return msg;
    }

    private static SharedPreferences prefs() {
        return context().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static long getLimitBytes() {
        long limit = prefs().getLong(KEY_LIMIT, DEFAULT_CACHE_LIMIT);
        return limit > 0 ? limit : DEFAULT_CACHE_LIMIT;
    }

    private static File audioDir() {
        File dir = new File(context().getFilesDir(), "audio");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private static boolean isIncomplete(File file) {
        if (!file.isFile()) return false;
        String name = file.getName();
        return name.endsWith(".part") || name.endsWith(".ytdl") || name.endsWith(".download") || name.endsWith(".tmp");
    }

    private static boolean isAudio(File file) {
        return file.isFile() && !isIncomplete(file) && file.length() > 0;
    }

    private static boolean isActiveDownload(File file) {
        for (String id : ACTIVE_DOWNLOADS) {
            if (file.getName().startsWith(id + ".")) return true;
        }
        return false;
    }

    private static File[] cachedFiles(String videoId) {
        return audioDir().listFiles((d, name) ->
                name.startsWith(videoId + ".") && !isIncomplete(new File(d, name)));
    }

    /** Возвращает путь к уже закешированному файлу без сети и без ожидания загрузки. */
    public static String cachedPath(String videoId) {
        // Файл активной загрузки может уже существовать с финальным расширением:
        // его нельзя выдавать как готовый кэш.
        if (!isValidId(videoId) || ACTIVE_DOWNLOADS.contains(videoId)) return null;
        try {
            File[] files = cachedFiles(videoId);
            return files != null && files.length > 0 ? files[0].getAbsolutePath() : null;
        } catch (Throwable e) {
            return null;
        }
    }

    public static boolean isCached(String videoId) {
        return cachedPath(videoId) != null;
    }

    public static boolean isValidId(String videoId) {
        return videoId != null && videoId.matches("[\\w-]{11}");
    }

    private static void cleanupIncompleteDownloads() {
        File[] files = audioDir().listFiles();
        if (files == null) return;
        for (File file : files) {
            if (isIncomplete(file) && !isActiveDownload(file)) {
                try { file.delete(); } catch (Throwable ignored) {}
            }
        }
    }

    /** Удаляет старые файлы, пока размер кэша не уложится в лимит. Активные загрузки не трогаем. */
    private static void enforceCacheLimit() {
        long limit = getLimitBytes();
        File[] files = audioDir().listFiles();
        if (files == null) return;
        List<File> candidates = new ArrayList<>();
        long total = 0;
        for (File file : files) {
            if (!isAudio(file)) continue;
            if (isActiveDownload(file)) continue;
            candidates.add(file);
            total += file.length();
        }
        if (total <= limit) return;
        Collections.sort(candidates, Comparator.comparingLong(File::lastModified));
        for (File file : candidates) {
            if (total <= limit) break;
            try {
                long size = file.length();
                if (file.delete()) total -= size;
            } catch (Throwable ignored) {}
        }
    }

    public static JSObject cacheStatsObject() {
        long limit = getLimitBytes();
        long bytes = 0;
        int count = 0;
        File[] files = audioDir().listFiles();
        if (files != null) {
            for (File file : files) {
                if (isAudio(file)) { bytes += file.length(); count += 1; }
            }
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        ret.put("files", count);
        ret.put("bytes", bytes);
        ret.put("limitBytes", limit);
        return ret;
    }

    private static void notifyCacheStats() {
        if (STATS_LISTENERS.isEmpty()) return;
        JSObject stats;
        try { stats = cacheStatsObject(); } catch (Throwable e) { return; }
        for (CacheStatsListener listener : STATS_LISTENERS) {
            try { listener.onCacheStats(stats); } catch (Throwable ignored) {}
        }
    }

    public static JSObject clearCache() {
        File[] files = audioDir().listFiles();
        if (files != null) {
            for (File file : files) {
                // Не трогаем файлы, которые сейчас скачиваются другим потоком.
                if (isActiveDownload(file)) continue;
                try { file.delete(); } catch (Throwable ignored) {}
            }
        }
        JSObject stats = cacheStatsObject();
        notifyCacheStats();
        return stats;
    }

    public static JSObject setCacheLimit(long requested) {
        long limit = requested > 0 ? requested : DEFAULT_CACHE_LIMIT;
        prefs().edit().putLong(KEY_LIMIT, limit).apply();
        enforceCacheLimit();
        JSObject stats = cacheStatsObject();
        notifyCacheStats();
        return stats;
    }

    private static void notifyProgress(String videoId, float progress, long etaSeconds, String line) {
        String safeLine = null;
        if (line != null) {
            String s = line.replaceAll("[\\r\\n\\t]+", " ").trim();
            if (s.length() > 200) s = s.substring(0, 200);
            safeLine = s;
        }
        final String finalLine = safeLine;
        for (ProgressListener listener : LISTENERS) {
            try { listener.onProgress(videoId, Math.max(0f, Math.min(100f, progress)), etaSeconds, finalLine); }
            catch (Throwable ignored) {}
        }
    }

    /** Возвращает путь к аудиофайлу. Вызывается с фонового потока. */
    public static String resolve(String videoId) throws Exception {
        if (!isValidId(videoId)) throw new Exception("Некорректный videoId");
        String cached = cachedPath(videoId);
        if (cached != null) {
            Log.i(TAG, "resolve from cache: " + videoId);
            return cached;
        }

        boolean owner = false;
        PowerManager.WakeLock wakeLock = null;
        try {
            // Только один поток может скачивать конкретный videoId; остальные ждут его результат.
            synchronized (DOWNLOAD_LOCK) {
                while (true) {
                    cached = cachedPath(videoId);
                    if (cached != null) {
                        Log.i(TAG, "resolve from cache: " + videoId);
                        return cached;
                    }
                    if (!ACTIVE_DOWNLOADS.contains(videoId)) {
                        ACTIVE_DOWNLOADS.add(videoId);
                        owner = true;
                        break;
                    }
                    DOWNLOAD_LOCK.wait(500);
                }
            }

            PowerManager pm = (PowerManager) context().getSystemService(Context.POWER_SERVICE);
            wakeLock = pm != null
                    ? pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "mathters:audio-cache")
                    : null;
            if (wakeLock != null) wakeLock.acquire(10 * 60 * 1000L);
            ensureInit();
            // Только для незакешированных треков: кэш играет без сети и без проверки версии.
            ensureYtdlpFresh();
            // Незавершённые файлы активной загрузки удалять нельзя.
            cleanupIncompleteDownloads();
            File dir = audioDir();
            String outTpl = new File(dir, videoId + ".%(ext)s").getAbsolutePath();
            YoutubeDLRequest request = new YoutubeDLRequest("https://www.youtube.com/watch?v=" + videoId);
            request.addOption("-f", "bestaudio[ext=m4a]/bestaudio/best");
            request.addOption("-o", outTpl);
            request.addOption("--no-playlist");
            request.addOption("--no-mtime");
            request.addOption("--no-part");
            request.addOption("--no-warnings");
            request.addOption("--print", "after_move:filepath");

            Function3<Float, Long, String, Unit> cb = (progress, eta, line) -> {
                notifyProgress(videoId, progress != null ? progress : 0f, eta != null ? eta : -1L, line);
                return Unit.INSTANCE;
            };

            Log.i(TAG, "yt-dlp download start: " + videoId);
            String processId = "track-" + videoId + "-" + System.currentTimeMillis();
            YoutubeDLResponse response = YoutubeDL.getInstance().execute(request, processId, cb);

            String out = response.getOut();
            String filePath = null;
            if (out != null) {
                String[] lines = out.trim().split("\\r?\\n");
                for (int i = lines.length - 1; i >= 0; i--) {
                    String line = lines[i].trim();
                    if (line.isEmpty()) continue;
                    File f = new File(line);
                    if (f.exists() && f.isFile()) { filePath = f.getAbsolutePath(); break; }
                }
            }
            if (filePath == null) {
                File[] created = cachedFiles(videoId);
                if (created != null && created.length > 0) filePath = created[0].getAbsolutePath();
            }
            if (filePath == null) throw new Exception("yt-dlp не вернул аудиофайл");

            enforceCacheLimit();
            Log.i(TAG, "yt-dlp download done: " + videoId + " -> " + filePath);
            return filePath;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new Exception("Загрузка прервана");
        } catch (YoutubeDL.CanceledException e) {
            throw new Exception("Загрузка отменена");
        } finally {
            if (owner) {
                synchronized (DOWNLOAD_LOCK) {
                    ACTIVE_DOWNLOADS.remove(videoId);
                    DOWNLOAD_LOCK.notifyAll();
                }
            }
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
            cleanupIncompleteDownloads();
            notifyCacheStats();
        }
    }
}
