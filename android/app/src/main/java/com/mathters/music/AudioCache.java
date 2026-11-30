package com.mathters.music;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.PowerManager;
import android.util.Log;

import com.getcapacitor.JSObject;
import com.yausername.ffmpeg.FFmpeg;
import com.yausername.youtubedl_android.YoutubeDL;
import com.yausername.youtubedl_android.YoutubeDLRequest;
import com.yausername.youtubedl_android.YoutubeDLResponse;

import java.io.File;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

import kotlin.Unit;
import kotlin.jvm.functions.Function3;

/** Общий загрузчик и кэш аудио: используется и мостом Capacitor, и фоновым сервисом. */
public final class AudioCache {
    private static final String TAG = "AudioCache";
    private static final String PREFS = "mathters_ytdlp";
    private static final String KEY_LIMIT = "cacheLimitBytes";
    private static final long DEFAULT_CACHE_LIMIT = 1024L * 1024L * 1024L;
    private static final Set<String> ACTIVE_DOWNLOADS = ConcurrentHashMap.newKeySet();
    private static final CopyOnWriteArrayList<ProgressListener> LISTENERS = new CopyOnWriteArrayList<>();

    private static final AtomicBoolean INITIALIZED = new AtomicBoolean(false);
    private static final AtomicBoolean INITIALIZING = new AtomicBoolean(false);
    private static volatile String INIT_ERROR = null;
    private static volatile Context APP_CONTEXT = null;

    private AudioCache() {}

    public interface ProgressListener {
        void onProgress(String videoId, float percent, long etaSeconds, String line);
    }

    public static void addProgressListener(ProgressListener listener) {
        if (listener != null) LISTENERS.addIfAbsent(listener);
    }

    public static void removeProgressListener(ProgressListener listener) {
        if (listener != null) LISTENERS.remove(listener);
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

    public static boolean isCached(String videoId) {
        if (!isValidId(videoId)) return false;
        try {
            File[] files = cachedFiles(videoId);
            return files != null && files.length > 0;
        } catch (Throwable e) {
            return false;
        }
    }

    public static boolean isValidId(String videoId) {
        return videoId != null && videoId.matches("[\\w-]{11}");
    }

    private static void cleanupIncompleteDownloads() {
        File[] files = audioDir().listFiles();
        if (files == null) return;
        for (File file : files) {
            if (isIncomplete(file)) {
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

    public static JSObject clearCache() {
        File[] files = audioDir().listFiles();
        if (files != null) {
            for (File file : files) {
                if (isActiveDownload(file)) continue;
                try { file.delete(); } catch (Throwable ignored) {}
            }
        }
        return cacheStatsObject();
    }

    public static JSObject setCacheLimit(long requested) {
        long limit = requested > 0 ? requested : DEFAULT_CACHE_LIMIT;
        prefs().edit().putLong(KEY_LIMIT, limit).apply();
        enforceCacheLimit();
        return cacheStatsObject();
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
        File[] existing = cachedFiles(videoId);
        if (existing != null && existing.length > 0) return existing[0].getAbsolutePath();

        cleanOrWait(videoId);
        existing = cachedFiles(videoId);
        if (existing != null && existing.length > 0) return existing[0].getAbsolutePath();

        cleanupIncompleteDownloads();
        ACTIVE_DOWNLOADS.add(videoId);
        PowerManager pm = (PowerManager) context().getSystemService(Context.POWER_SERVICE);
        PowerManager.WakeLock wakeLock = pm != null
                ? pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "mathters:audio-cache")
                : null;
        try {
            if (wakeLock != null) wakeLock.acquire(10 * 60 * 1000L);
            ensureInit();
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
            return filePath;
        } catch (YoutubeDL.CanceledException e) {
            throw new Exception("Загрузка отменена");
        } finally {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
            ACTIVE_DOWNLOADS.remove(videoId);
            cleanupIncompleteDownloads();
        }
    }

    /** Если этот же трек уже скачивается другим вызовом, ждём его вместо второй загрузки. */
    private static void cleanOrWait(String videoId) throws Exception {
        for (int i = 0; i < 720 && ACTIVE_DOWNLOADS.contains(videoId); i++) {
            Thread.sleep(500);
        }
    }
}
