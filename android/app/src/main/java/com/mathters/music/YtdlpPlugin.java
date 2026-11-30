package com.mathters.music;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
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
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

import kotlin.Unit;
import kotlin.jvm.functions.Function3;

@CapacitorPlugin(name = "Ytdlp")
public class YtdlpPlugin extends Plugin {
    private static final String TAG = "YtdlpPlugin";
    private static final String PREFS = "mathters_ytdlp";
    private static final String KEY_LIMIT = "cacheLimitBytes";
    private static final long DEFAULT_CACHE_LIMIT = 1024L * 1024L * 1024L;
    private static final Set<String> ACTIVE_DOWNLOADS = ConcurrentHashMap.newKeySet();

    private final AtomicBoolean initialized = new AtomicBoolean(false);
    private final AtomicBoolean initializing = new AtomicBoolean(false);
    private volatile String initError = null;

    @Override
    public void load() {
        initAsync();
        cleanupIncompleteDownloads();
        enforceCacheLimit();
    }

    private void initAsync() {
        if (initialized.get() || initializing.getAndSet(true)) return;
        new Thread(() -> {
            try {
                YoutubeDL.getInstance().init(getContext().getApplicationContext());
                FFmpeg.getInstance().init(getContext().getApplicationContext());
                initialized.set(true);
                initError = null;
                Log.i(TAG, "youtubedl-android initialized");
            } catch (Throwable e) {
                initError = safeMsg(e);
                Log.e(TAG, "youtubedl-android init failed", e);
            } finally {
                initializing.set(false);
            }
        }, "ytdlp-init").start();
    }

    private void ensureInit() throws Exception {
        if (initialized.get()) return;
        initAsync();
        for (int i = 0; i < 120; i++) {
            if (initialized.get()) return;
            if (!initializing.get() && initError != null) break;
            Thread.sleep(500);
        }
        if (!initialized.get()) {
            throw new Exception(initError != null ? initError : "youtubedl-android не инициализирован");
        }
    }

    private static String safeMsg(Throwable e) {
        String msg = e == null ? "Неизвестная ошибка" : String.valueOf(e.getMessage());
        if (msg == null || msg.trim().isEmpty()) msg = String.valueOf(e);
        msg = msg.replaceAll("[\\r\\n\\t]+", " ").replaceAll("\\s{2,}", " ").trim();
        if (msg.length() > 500) msg = msg.substring(0, 500) + "…";
        return msg;
    }

    private SharedPreferences prefs() {
        return getContext().getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private long getLimitBytes() {
        long limit = prefs().getLong(KEY_LIMIT, DEFAULT_CACHE_LIMIT);
        return limit > 0 ? limit : DEFAULT_CACHE_LIMIT;
    }

    private File audioDir() {
        File dir = new File(getContext().getApplicationContext().getFilesDir(), "audio");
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

    private void cleanupIncompleteDownloads() {
        File dir = audioDir();
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File file : files) {
            if (isIncomplete(file)) {
                try { file.delete(); } catch (Throwable ignored) {}
            }
        }
    }

    /** Удаляет старые файлы, пока размер кэша не уложится в лимит. Текущий трек не трогаем. */
    private void enforceCacheLimit() {
        long limit = getLimitBytes();
        File dir = audioDir();
        File[] files = dir.listFiles();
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

    private JSObject cacheStatsObject() {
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

    private void emitProgress(String videoId, float progress, long etaSeconds, String line) {
        try {
            JSObject data = new JSObject();
            data.put("videoId", videoId);
            data.put("progress", Math.max(0f, Math.min(100f, progress)));
            data.put("etaSeconds", etaSeconds);
            if (line != null) {
                String s = line.replaceAll("[\\r\\n\\t]+", " ").trim();
                if (s.length() > 200) s = s.substring(0, 200);
                data.put("line", s);
            }
            notifyListeners("progress", data);
        } catch (Throwable ignored) {}
    }

    @PluginMethod
    public void getVersion(PluginCall call) {
        getBridge().execute(() -> {
            try {
                ensureInit();
                String version = YoutubeDL.getInstance().version(getContext().getApplicationContext());
                String versionName = YoutubeDL.getInstance().versionName(getContext().getApplicationContext());
                File qjs = new File(getContext().getApplicationInfo().nativeLibraryDir, "libqjs.so");
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("version", version != null ? version : "");
                ret.put("versionName", versionName != null ? versionName : "");
                ret.put("quickJsPath", qjs.getAbsolutePath());
                ret.put("quickJsExists", qjs.exists());
                ret.put("nativeLibDir", getContext().getApplicationInfo().nativeLibraryDir);
                call.resolve(ret);
            } catch (Throwable e) {
                call.reject(safeMsg(e));
            }
        });
    }

    @PluginMethod
    public void updateYtDlp(PluginCall call) {
        final String requestedChannel = String.valueOf(call.getString("channel", "STABLE")).toUpperCase();
        getBridge().execute(() -> {
            try {
                ensureInit();
                String before = YoutubeDL.getInstance().version(getContext().getApplicationContext());
                YoutubeDL.UpdateChannel channel;
                String resolvedChannel;
                if ("NIGHTLY".equals(requestedChannel)) {
                    channel = new YoutubeDL.UpdateChannel("https://api.github.com/repos/yt-dlp/yt-dlp-nightly-builds/releases/latest");
                    resolvedChannel = "NIGHTLY";
                } else if ("MASTER".equals(requestedChannel)) {
                    channel = new YoutubeDL.UpdateChannel("https://api.github.com/repos/yt-dlp/yt-dlp-master-builds/releases/latest");
                    resolvedChannel = "MASTER";
                } else {
                    channel = new YoutubeDL.UpdateChannel("https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest");
                    resolvedChannel = "STABLE";
                }
                YoutubeDL.UpdateStatus status = YoutubeDL.getInstance().updateYoutubeDL(getContext().getApplicationContext(), channel);
                String after = YoutubeDL.getInstance().version(getContext().getApplicationContext());
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("channel", resolvedChannel);
                ret.put("status", status != null ? status.name() : "UNKNOWN");
                ret.put("before", before != null ? before : "");
                ret.put("after", after != null ? after : "");
                call.resolve(ret);
            } catch (Throwable e) {
                Log.e(TAG, "updateYtDlp failed", e);
                call.reject(safeMsg(e));
            }
        });
    }

    @PluginMethod
    public void cacheStats(PluginCall call) {
        getBridge().execute(() -> call.resolve(cacheStatsObject()));
    }

    @PluginMethod
    public void clearCache(PluginCall call) {
        getBridge().execute(() -> {
            try {
                File[] files = audioDir().listFiles();
                if (files != null) {
                    for (File file : files) {
                        if (isActiveDownload(file)) continue;
                        try { file.delete(); } catch (Throwable ignored) {}
                    }
                }
                call.resolve(cacheStatsObject());
            } catch (Throwable e) {
                call.reject(safeMsg(e));
            }
        });
    }

    @PluginMethod
    public void setCacheLimit(PluginCall call) {
        final long requested = Math.round(call.getDouble("limitBytes", (double) DEFAULT_CACHE_LIMIT));
        getBridge().execute(() -> {
            try {
                long limit = requested > 0 ? requested : DEFAULT_CACHE_LIMIT;
                prefs().edit().putLong(KEY_LIMIT, limit).apply();
                enforceCacheLimit();
                call.resolve(cacheStatsObject());
            } catch (Throwable e) {
                call.reject(safeMsg(e));
            }
        });
    }

    @PluginMethod
    public void isCached(PluginCall call) {
        final String videoId = String.valueOf(call.getString("videoId", ""));
        getBridge().execute(() -> {
            File[] files = audioDir().listFiles((d, name) ->
                name.startsWith(videoId + ".") && !isIncomplete(new File(d, name)));
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("cached", files != null && files.length > 0);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void resolveTrack(PluginCall call) {
        final String videoId = String.valueOf(call.getString("videoId", ""));
        if (!videoId.matches("[\\w-]{11}")) {
            call.reject("Некорректный videoId");
            return;
        }
        getBridge().execute(() -> {
            try {
                // Сначала ищем уже скачанный файл: офлайн и без обновления yt-dlp.
                File dir = audioDir();
                File[] existing = dir.listFiles((d, name) -> name.startsWith(videoId + ".") && !isIncomplete(new File(d, name)));
                if (existing != null && existing.length > 0) {
                    JSObject ret = new JSObject();
                    ret.put("ok", true);
                    ret.put("path", existing[0].getAbsolutePath());
                    ret.put("videoId", videoId);
                    ret.put("cached", true);
                    call.resolve(ret);
                    return;
                }

                cleanupIncompleteDownloads();
                ACTIVE_DOWNLOADS.add(videoId);
                try {
                    ensureInit();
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
                        emitProgress(videoId, progress != null ? progress : 0f, eta != null ? eta : -1L, line);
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
                        File[] created = dir.listFiles((d, name) -> name.startsWith(videoId + ".") && !isIncomplete(new File(d, name)));
                        if (created != null && created.length > 0) filePath = created[0].getAbsolutePath();
                    }
                    if (filePath == null) {
                        call.reject("yt-dlp не вернул аудиофайл");
                        return;
                    }

                    enforceCacheLimit();
                    JSObject ret = new JSObject();
                    ret.put("ok", true);
                    ret.put("path", filePath);
                    ret.put("videoId", videoId);
                    ret.put("cached", false);
                    call.resolve(ret);
                } catch (YoutubeDL.CanceledException e) {
                    call.reject("Загрузка отменена");
                } catch (Throwable e) {
                    String msg = safeMsg(e);
                    Log.e(TAG, "resolveTrack failed for " + videoId + ": " + msg);
                    call.reject(msg);
                } finally {
                    ACTIVE_DOWNLOADS.remove(videoId);
                    cleanupIncompleteDownloads();
                }
            } catch (Throwable e) {
                call.reject(safeMsg(e));
            }
        });
    }
}
