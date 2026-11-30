package com.mathters.music;

import android.content.ComponentName;
import android.content.Context;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;

import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.Player;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionCommand;
import androidx.media3.session.SessionResult;
import androidx.media3.session.SessionToken;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.common.util.concurrent.Futures;
import com.google.common.util.concurrent.FutureCallback;
import com.google.common.util.concurrent.ListenableFuture;

import org.json.JSONObject;

/** Мост между WebView и нативным MediaSessionService. */
@CapacitorPlugin(name = "NativePlayer")
public class NativePlayerPlugin extends Plugin {
    private static final String TAG = "NativePlayer";

    private final Handler main = new Handler(Looper.getMainLooper());
    private MediaController controller;
    private Runnable ticker;
    private String lastState = "";
    private String lastProgress = "";

    @Override
    public void load() {
        Context app = getContext().getApplicationContext();
        SessionToken token = new SessionToken(app, new ComponentName(app, MusicService.class));
        ListenableFuture<MediaController> future = new MediaController.Builder(app, token)
                .setApplicationLooper(Looper.getMainLooper())
                .buildAsync();
        Futures.addCallback(future, new FutureCallback<MediaController>() {
            @Override
            public void onSuccess(MediaController result) {
                main.post(() -> {
                    controller = result;
                    startTicker();
                    emitState(true);
                });
            }

            @Override
            public void onFailure(Throwable t) {
                android.util.Log.w(TAG, "MediaController connect failed: " + AudioCache.safeMsg(t));
            }
        }, command -> main.post(command));
    }

    @Override
    public void handleOnDestroy() {
        stopTicker();
        MediaController c = controller;
        controller = null;
        if (c != null) c.release();
    }

    private void startTicker() {
        if (ticker != null) return;
        ticker = new Runnable() {
            @Override
            public void run() {
                emitState(false);
                emitProgress();
                main.postDelayed(this, 400L);
            }
        };
        main.postDelayed(ticker, 400L);
    }

    private void stopTicker() {
        if (ticker != null) main.removeCallbacks(ticker);
        ticker = null;
    }

    @PluginMethod
    public void play(PluginCall call) {
        Bundle args = new Bundle();
        args.putString("tracks", String.valueOf(call.getString("tracks", "[]")));
        args.putBoolean("shuffle", call.getBoolean("shuffle", false));
        args.putString("repeat", String.valueOf(call.getString("repeat", "off")));
        send(new SessionCommand(MusicService.ACTION_PLAY_QUEUE, Bundle.EMPTY), args, call);
    }

    @PluginMethod
    public void pause(PluginCall call) {
        send(new SessionCommand(MusicService.ACTION_PAUSE, Bundle.EMPTY), Bundle.EMPTY, call);
    }

    @PluginMethod
    public void resume(PluginCall call) {
        send(new SessionCommand(MusicService.ACTION_RESUME, Bundle.EMPTY), Bundle.EMPTY, call);
    }

    @PluginMethod
    public void next(PluginCall call) {
        send(new SessionCommand(MusicService.ACTION_NEXT, Bundle.EMPTY), Bundle.EMPTY, call);
    }

    @PluginMethod
    public void previous(PluginCall call) {
        send(new SessionCommand(MusicService.ACTION_PREVIOUS, Bundle.EMPTY), Bundle.EMPTY, call);
    }

    @PluginMethod
    public void seek(PluginCall call) {
        Bundle args = new Bundle();
        args.putLong("positionMs", Math.max(0L, Math.round(call.getDouble("positionMs", 0.0))));
        send(new SessionCommand(MusicService.ACTION_SEEK, Bundle.EMPTY), args, call);
    }

    @PluginMethod
    public void setShuffle(PluginCall call) {
        Bundle args = new Bundle();
        args.putBoolean("value", call.getBoolean("value", false));
        send(new SessionCommand(MusicService.ACTION_SET_SHUFFLE, Bundle.EMPTY), args, call);
    }

    @PluginMethod
    public void setRepeat(PluginCall call) {
        Bundle args = new Bundle();
        args.putString("value", String.valueOf(call.getString("value", "off")));
        send(new SessionCommand(MusicService.ACTION_SET_REPEAT, Bundle.EMPTY), args, call);
    }

    @PluginMethod
    public void getState(PluginCall call) {
        main.post(() -> resolve(call, stateObject()));
    }

    private void send(SessionCommand command, Bundle args, PluginCall call) {
        main.post(() -> {
            MediaController c = controller;
            if (c == null) {
                reject(call, "Нативный плеер ещё не готов");
                return;
            }
            ListenableFuture<SessionResult> future;
            try {
                future = c.sendCustomCommand(command, args);
            } catch (Throwable e) {
                reject(call, AudioCache.safeMsg(e));
                return;
            }
            Futures.addCallback(future, new FutureCallback<SessionResult>() {
                @Override
                public void onSuccess(SessionResult result) {
                    main.post(() -> {
                        emitState(true);
                        if (result != null && result.resultCode == SessionResult.RESULT_SUCCESS) {
                            JSObject ok = new JSObject();
                            ok.put("ok", true);
                            resolve(call, ok);
                        } else {
                            String err = MusicService.getLastError();
                            reject(call, err != null && !err.isEmpty() ? err : "Команда плеера не выполнена");
                        }
                    });
                }

                @Override
                public void onFailure(Throwable t) {
                    reject(call, AudioCache.safeMsg(t));
                }
            }, task -> main.post(task));
        });
    }

    private void resolve(PluginCall call, JSObject value) {
        try {
            if (getBridge() != null) getBridge().execute(() -> call.resolve(value));
            else call.resolve(value);
        } catch (Throwable ignored) {}
    }

    private void reject(PluginCall call, String message) {
        try {
            if (getBridge() != null) getBridge().execute(() -> call.reject(message));
            else call.reject(message);
        } catch (Throwable ignored) {}
    }

    private String status() {
        String svc = MusicService.getStatus();
        if (svc != null && !svc.isEmpty()) return svc;
        MediaController c = controller;
        if (c == null) return "idle";
        int state = c.getPlaybackState();
        // Буферизация локального файла — не загрузка из YouTube.
        if (state == Player.STATE_BUFFERING) return "preparing";
        if (c.isPlaying()) return "playing";
        if (state == Player.STATE_READY) return "paused";
        if (state == Player.STATE_IDLE) return "idle";
        return "paused";
    }

    private long positionMs() {
        MediaController c = controller;
        return c == null ? 0L : Math.max(0L, c.getCurrentPosition());
    }

    private long durationMs() {
        MediaController c = controller;
        if (c == null) return 0L;
        long d = c.getDuration();
        return d == C.TIME_UNSET ? 0L : Math.max(0L, d);
    }

    private String repeatValue() {
        MediaController c = controller;
        if (c == null) return "off";
        int mode = c.getRepeatMode();
        if (mode == Player.REPEAT_MODE_ONE) return "one";
        if (mode == Player.REPEAT_MODE_ALL) return "all";
        return "off";
    }

    private JSObject stateObject() {
        JSObject out = new JSObject();
        out.put("status", status());
        out.put("error", MusicService.getLastError() == null ? "" : MusicService.getLastError());
        out.put("currentTime", positionMs());
        out.put("duration", durationMs());
        out.put("shuffle", controller != null && controller.getShuffleModeEnabled());
        out.put("repeat", repeatValue());

        MediaController c = controller;
        MediaItem item = c == null ? null : c.getCurrentMediaItem();
        out.put("videoId", item == null ? "" : item.mediaId);
        if (item != null && item.mediaMetadata.extras != null) {
            String trackJson = item.mediaMetadata.extras.getString("track", "");
            if (trackJson != null && !trackJson.isEmpty()) {
                try { out.put("track", new JSONObject(trackJson)); } catch (Throwable ignored) {}
            }
        }
        MusicService.Track track = MusicService.getCurrentTrack();
        if (!out.has("track") && track != null) {
            try { out.put("track", new JSONObject(track.toJson())); } catch (Throwable ignored) {}
        }
        return out;
    }

    private void emitState(boolean force) {
        JSObject state = stateObject();
        String json = state.toString();
        if (!force && json.equals(lastState)) return;
        lastState = json;
        try { notifyListeners("state", state); } catch (Throwable ignored) {}
    }

    private void emitProgress() {
        JSObject progress = new JSObject();
        progress.put("currentTime", positionMs());
        progress.put("duration", durationMs());
        progress.put("status", status());
        String json = progress.toString();
        if (json.equals(lastProgress)) return;
        lastProgress = json;
        try { notifyListeners("progress", progress); } catch (Throwable ignored) {}
    }
}
