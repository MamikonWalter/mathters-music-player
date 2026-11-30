package com.mathters.music;

import android.util.Log;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.yausername.youtubedl_android.YoutubeDL;

import java.io.File;

@CapacitorPlugin(name = "Ytdlp")
public class YtdlpPlugin extends Plugin {
    private static final String TAG = "YtdlpPlugin";

    private final AudioCache.ProgressListener progressListener = (videoId, progress, etaSeconds, line) -> {
        try {
            JSObject data = new JSObject();
            data.put("videoId", videoId);
            data.put("progress", progress);
            data.put("etaSeconds", etaSeconds);
            if (line != null) data.put("line", line);
            notifyListeners("progress", data);
        } catch (Throwable ignored) {}
    };

    private final AudioCache.CacheStatsListener cacheStatsListener = stats -> {
        try { notifyListeners("cacheStats", stats); } catch (Throwable ignored) {}
    };

    @Override
    public void load() {
        AudioCache.init(getContext().getApplicationContext());
        AudioCache.addProgressListener(progressListener);
        AudioCache.addCacheStatsListener(cacheStatsListener);
    }

    @Override
    public void handleOnDestroy() {
        AudioCache.removeProgressListener(progressListener);
        AudioCache.removeCacheStatsListener(cacheStatsListener);
    }

    @PluginMethod
    public void getVersion(PluginCall call) {
        getBridge().execute(() -> {
            try {
                AudioCache.ensureInit();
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
                call.reject(AudioCache.safeMsg(e));
            }
        });
    }

    @PluginMethod
    public void updateYtDlp(PluginCall call) {
        final String requestedChannel = String.valueOf(call.getString("channel", "STABLE")).toUpperCase();
        getBridge().execute(() -> {
            try {
                AudioCache.ensureInit();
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
                // Нативный плеер должен заново проверить версию после ручного обновления из UI.
                AudioCache.resetFreshState();
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("channel", resolvedChannel);
                ret.put("status", status != null ? status.name() : "UNKNOWN");
                ret.put("before", before != null ? before : "");
                ret.put("after", after != null ? after : "");
                call.resolve(ret);
            } catch (Throwable e) {
                Log.e(TAG, "updateYtDlp failed", e);
                call.reject(AudioCache.safeMsg(e));
            }
        });
    }

    @PluginMethod
    public void cacheStats(PluginCall call) {
        getBridge().execute(() -> call.resolve(AudioCache.cacheStatsObject()));
    }

    @PluginMethod
    public void clearCache(PluginCall call) {
        getBridge().execute(() -> call.resolve(AudioCache.clearCache()));
    }

    @PluginMethod
    public void setCacheLimit(PluginCall call) {
        final long requested = Math.round(call.getDouble("limitBytes", 1024.0 * 1024.0 * 1024.0));
        getBridge().execute(() -> call.resolve(AudioCache.setCacheLimit(requested)));
    }

    @PluginMethod
    public void isCached(PluginCall call) {
        final String videoId = String.valueOf(call.getString("videoId", ""));
        getBridge().execute(() -> {
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("cached", AudioCache.isCached(videoId));
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void resolveTrack(PluginCall call) {
        final String videoId = String.valueOf(call.getString("videoId", ""));
        getBridge().execute(() -> {
            try {
                boolean cached = AudioCache.isCached(videoId);
                String path = AudioCache.resolve(videoId);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("path", path);
                ret.put("videoId", videoId);
                ret.put("cached", cached);
                call.resolve(ret);
            } catch (Throwable e) {
                String msg = AudioCache.safeMsg(e);
                Log.e(TAG, "resolveTrack failed for " + videoId + ": " + msg);
                call.reject(msg);
            }
        });
    }
}
