package com.mathters.music;

import android.util.Log;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.yausername.ffmpeg.FFmpeg;
import com.yausername.youtubedl_android.YoutubeDL;
import com.yausername.youtubedl_android.YoutubeDLException;
import com.yausername.youtubedl_android.YoutubeDLRequest;
import com.yausername.youtubedl_android.YoutubeDLResponse;

import java.io.File;
import java.util.concurrent.atomic.AtomicBoolean;

import kotlin.Unit;
import kotlin.jvm.functions.Function3;

@CapacitorPlugin(name = "Ytdlp")
public class YtdlpPlugin extends Plugin {
    private static final String TAG = "YtdlpPlugin";
    private final AtomicBoolean initialized = new AtomicBoolean(false);
    private final AtomicBoolean initializing = new AtomicBoolean(false);
    private volatile String initError = null;

    @Override
    public void load() {
        initAsync();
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
    public void resolveTrack(PluginCall call) {
        String videoId = String.valueOf(call.getString("videoId", ""));
        if (!videoId.matches("[\\w-]{11}")) {
            call.reject("Некорректный videoId");
            return;
        }
        String processId = "track-" + videoId + "-" + System.currentTimeMillis();
        getBridge().execute(() -> {
            try {
                ensureInit();
                File dir = new File(getContext().getCacheDir(), "audio");
                if (!dir.exists()) dir.mkdirs();
                File[] old = dir.listFiles((d, name) -> name.startsWith(videoId + "."));
                if (old != null) for (File f : old) { try { f.delete(); } catch (Throwable ignored) {} }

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
                    File[] created = dir.listFiles((d, name) -> name.startsWith(videoId + "."));
                    if (created != null && created.length > 0) filePath = created[0].getAbsolutePath();
                }
                if (filePath == null) {
                    call.reject("yt-dlp не вернул файл аудио");
                    return;
                }

                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("path", filePath);
                ret.put("videoId", videoId);
                call.resolve(ret);
            } catch (YoutubeDL.CanceledException e) {
                call.reject("Загрузка отменена");
            } catch (Throwable e) {
                String msg = safeMsg(e);
                Log.e(TAG, "resolveTrack failed for " + videoId + ": " + msg);
                call.reject(msg);
            }
        });
    }
}
