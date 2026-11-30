package com.mathters.music;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.ForwardingPlayer;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.session.DefaultMediaNotificationProvider;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;
import androidx.media3.session.SessionCommand;
import androidx.media3.session.SessionCommands;
import androidx.media3.session.SessionResult;

import androidx.core.app.NotificationCompat;

import com.google.common.util.concurrent.Futures;
import com.google.common.util.concurrent.ListenableFuture;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Фоновый плеер: очередь, shuffle/repeat и скачивание живут здесь, а не в WebView. */
public class MusicService extends MediaSessionService {
    private static final String TAG = "MusicService";
    private static final String ERROR_CHANNEL_ID = "mathters_errors";
    private static final int ERROR_NOTIFICATION_ID = 1002;
    private static final int MAX_CONSECUTIVE_FAILURES = 3;

    public static final String ACTION_PLAY_QUEUE = "com.mathters.music.PLAY_QUEUE";
    public static final String ACTION_PAUSE = "com.mathters.music.PAUSE";
    public static final String ACTION_RESUME = "com.mathters.music.RESUME";
    public static final String ACTION_NEXT = "com.mathters.music.NEXT";
    public static final String ACTION_PREVIOUS = "com.mathters.music.PREVIOUS";
    public static final String ACTION_SEEK = "com.mathters.music.SEEK";
    public static final String ACTION_SET_SHUFFLE = "com.mathters.music.SET_SHUFFLE";
    public static final String ACTION_SET_REPEAT = "com.mathters.music.SET_REPEAT";

    private static final SessionCommand CMD_PLAY_QUEUE = new SessionCommand(ACTION_PLAY_QUEUE, Bundle.EMPTY);
    private static final SessionCommand CMD_PAUSE = new SessionCommand(ACTION_PAUSE, Bundle.EMPTY);
    private static final SessionCommand CMD_RESUME = new SessionCommand(ACTION_RESUME, Bundle.EMPTY);
    private static final SessionCommand CMD_NEXT = new SessionCommand(ACTION_NEXT, Bundle.EMPTY);
    private static final SessionCommand CMD_PREVIOUS = new SessionCommand(ACTION_PREVIOUS, Bundle.EMPTY);
    private static final SessionCommand CMD_SEEK = new SessionCommand(ACTION_SEEK, Bundle.EMPTY);
    private static final SessionCommand CMD_SET_SHUFFLE = new SessionCommand(ACTION_SET_SHUFFLE, Bundle.EMPTY);
    private static final SessionCommand CMD_SET_REPEAT = new SessionCommand(ACTION_SET_REPEAT, Bundle.EMPTY);

    static volatile MusicService instance = null;
    private static volatile String status = "";
    private static volatile String lastError = "";
    private static volatile Track currentTrack = null;

    private final ExecutorService io = Executors.newSingleThreadExecutor(r -> new Thread(r, "mathters-load"));
    private final ExecutorService prefetchIo = Executors.newSingleThreadExecutor(r -> new Thread(r, "mathters-prefetch"));
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Set<String> failedIds = new HashSet<>();

    private ExoPlayer player;
    private Player queuePlayer;
    private MediaSession session;
    private PendingIntent openIntent;
    private NotificationManager notificationManager;
    private int consecutiveFailures = 0;
    private List<Track> queue = new ArrayList<>();
    private List<Integer> order = new ArrayList<>();
    private int position = 0;
    private long generation = 0;
    private boolean shuffle = false;
    private int repeatMode = Player.REPEAT_MODE_OFF;

    public static String getStatus() { return status; }
    public static String getLastError() { return lastError; }
    public static Track getCurrentTrack() { return currentTrack; }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        AudioCache.init(getApplicationContext());
        status = "";
        lastError = "";
        consecutiveFailures = 0;
        notificationManager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        createErrorChannel();
        setMediaNotificationProvider(new ErrorAwareNotificationProvider(this));

        AudioAttributes audioAttributes = new AudioAttributes.Builder()
                .setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                .build();
        player = new ExoPlayer.Builder(this)
                .setAudioAttributes(audioAttributes, true)
                .setWakeMode(C.WAKE_MODE_NETWORK)
                .setHandleAudioBecomingNoisy(true)
                .build();
        player.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int playbackState) {
                if (playbackState == Player.STATE_ENDED) handleEnded();
                if (playbackState == Player.STATE_READY && !"error".equals(status)) {
                    status = "";
                    lastError = "";
                }
            }

            @Override
            public void onPlayerError(PlaybackException error) {
                String msg = error == null ? "Ошибка воспроизведения" : String.valueOf(error.getMessage());
                Log.e(TAG, "playback error: " + msg);
                onTrackFailed(AudioCache.safeMsg(error));
            }
        });

        Intent open = new Intent(this, MainActivity.class)
                .setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        openIntent = PendingIntent.getActivity(
                this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        queuePlayer = new QueuePlayer(player);
        session = new MediaSession.Builder(this, queuePlayer)
                .setSessionActivity(openIntent)
                .setCallback(new SessionCallback())
                .build();
    }

    @Override
    public MediaSession onGetSession(MediaSession.ControllerInfo controllerInfo) {
        return session;
    }

    @Override
    public void onDestroy() {
        instance = null;
        status = "";
        lastError = "";
        currentTrack = null;
        if (session != null) session.release();
        if (player != null) player.release();
        io.shutdownNow();
        prefetchIo.shutdownNow();
        clearErrorNotification();
        super.onDestroy();
    }

    private void createErrorChannel() {
        if (notificationManager == null || android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.O) return;
        NotificationChannel channel = new NotificationChannel(
                ERROR_CHANNEL_ID,
                "Ошибки Mathters",
                NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("Сообщения об ошибках загрузки и воспроизведения");
        notificationManager.createNotificationChannel(channel);
    }

    private void showErrorNotification(String message) {
        if (notificationManager == null || message == null || message.isEmpty()) return;
        try {
            NotificationCompat.Builder builder = new NotificationCompat.Builder(this, ERROR_CHANNEL_ID)
                    .setSmallIcon(android.R.drawable.stat_notify_error)
                    .setContentTitle("Mathters — ошибка воспроизведения")
                    .setContentText(message)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(message))
                    .setContentIntent(openIntent)
                    .setAutoCancel(true)
                    .setOngoing(false)
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setCategory(NotificationCompat.CATEGORY_ERROR);
            notificationManager.notify(ERROR_NOTIFICATION_ID, builder.build());
        } catch (Throwable e) {
            Log.w(TAG, "failed to show error notification: " + AudioCache.safeMsg(e));
        }
    }

    private void clearErrorNotification() {
        if (notificationManager == null) return;
        try { notificationManager.cancel(ERROR_NOTIFICATION_ID); } catch (Throwable ignored) {}
    }

    /** Показывает текст ошибки прямо в медиа-уведомлении Media3. */
    private static final class ErrorAwareNotificationProvider extends DefaultMediaNotificationProvider {
        ErrorAwareNotificationProvider(Context context) {
            super(context);
        }

        @Override
        protected CharSequence getNotificationContentText(MediaMetadata metadata) {
            String error = MusicService.getLastError();
            if ("error".equals(MusicService.getStatus()) && error != null && !error.isEmpty()) return error;
            return super.getNotificationContentText(metadata);
        }
    }

    /**
     * Команды next/previous от системных медиакнопок и уведомления приходят в Player, а очередь
     * живёт в сервисе. Перехватываем их здесь, чтобы управление работало и с гарнитуры.
     */
    private final class QueuePlayer extends ForwardingPlayer {
        QueuePlayer(Player player) {
            super(player);
        }

        @Override
        public Player.Commands getAvailableCommands() {
            return new Player.Commands.Builder()
                    .addAll(super.getAvailableCommands())
                    .add(Player.COMMAND_SEEK_TO_NEXT)
                    .add(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
                    .add(Player.COMMAND_SEEK_TO_PREVIOUS)
                    .add(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
                    .build();
        }

        @Override
        public boolean isCommandAvailable(int command) {
            return command == Player.COMMAND_SEEK_TO_NEXT
                    || command == Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM
                    || command == Player.COMMAND_SEEK_TO_PREVIOUS
                    || command == Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM
                    || super.isCommandAvailable(command);
        }

        @Override
        public void seekToNext() { go(1, true); }

        @Override
        public void seekToNextMediaItem() { go(1, true); }

        @Override
        public void seekToPrevious() { go(-1, true); }

        @Override
        public void seekToPreviousMediaItem() { go(-1, true); }

        @Override
        public boolean hasNextMediaItem() {
            return !order.isEmpty() && (position + 1 < order.size() || repeatMode != Player.REPEAT_MODE_OFF);
        }

        @Override
        public boolean hasPreviousMediaItem() {
            return position > 0 || repeatMode != Player.REPEAT_MODE_OFF;
        }

        @Override
        public int getRepeatMode() { return repeatMode; }

        @Override
        public void setRepeatMode(int mode) { repeatMode = mode; }

        @Override
        public boolean getShuffleModeEnabled() { return shuffle; }

        @Override
        public void setShuffleModeEnabled(boolean enabled) {
            shuffle = enabled;
            rebuildOrder(true);
        }
    }

    private final class SessionCallback implements MediaSession.Callback {
        @Override
        public ListenableFuture<MediaSession.ConnectionResult> onConnectAsync(
                MediaSession session, MediaSession.ControllerInfo controller) {
            SessionCommands commands = MediaSession.ConnectionResult.DEFAULT_SESSION_COMMANDS
                    .buildUpon()
                    .add(CMD_PLAY_QUEUE)
                    .add(CMD_PAUSE)
                    .add(CMD_RESUME)
                    .add(CMD_NEXT)
                    .add(CMD_PREVIOUS)
                    .add(CMD_SEEK)
                    .add(CMD_SET_SHUFFLE)
                    .add(CMD_SET_REPEAT)
                    .build();
            return Futures.immediateFuture(
                    new MediaSession.ConnectionResult.AcceptedResultBuilder(session, controller)
                            .setAvailableSessionCommands(commands)
                            .build());
        }

        @Override
        public ListenableFuture<SessionResult> onCustomCommand(
                MediaSession session,
                MediaSession.ControllerInfo controller,
                SessionCommand command,
                Bundle args) {
            handleCommand(command.customAction, args == null ? Bundle.EMPTY : args);
            return Futures.immediateFuture(new SessionResult(SessionResult.RESULT_SUCCESS));
        }
    }

    private void handleCommand(String action, Bundle args) {
        if (action == null) return;
        if (ACTION_PLAY_QUEUE.equals(action)) {
            playQueue(args);
        } else if (ACTION_PAUSE.equals(action)) {
            status = "";
            player.pause();
        } else if (ACTION_RESUME.equals(action)) {
            if (queue.isEmpty()) return;
            consecutiveFailures = 0;
            clearErrorNotification();
            if (player.getCurrentMediaItem() == null && currentTrack != null) {
                loadCurrent(++generation);
            } else {
                status = "";
                lastError = "";
                player.play();
            }
        } else if (ACTION_NEXT.equals(action)) {
            consecutiveFailures = 0;
            clearErrorNotification();
            go(1, true);
        } else if (ACTION_PREVIOUS.equals(action)) {
            consecutiveFailures = 0;
            clearErrorNotification();
            go(-1, true);
        } else if (ACTION_SEEK.equals(action)) {
            long ms = args.getLong("positionMs", 0L);
            if (ms >= 0 && player.getCurrentMediaItem() != null) player.seekTo(ms);
        } else if (ACTION_SET_SHUFFLE.equals(action)) {
            queuePlayer.setShuffleModeEnabled(args.getBoolean("value", false));
        } else if (ACTION_SET_REPEAT.equals(action)) {
            queuePlayer.setRepeatMode(parseRepeat(args.getString("value", "off")));
        }
    }

    private static int parseRepeat(String value) {
        if ("one".equals(value)) return Player.REPEAT_MODE_ONE;
        if ("all".equals(value)) return Player.REPEAT_MODE_ALL;
        return Player.REPEAT_MODE_OFF;
    }

    private void playQueue(Bundle args) {
        List<Track> tracks = new ArrayList<>();
        try {
            JSONArray arr = new JSONArray(args.getString("tracks", "[]"));
            for (int i = 0; i < arr.length(); i++) tracks.add(Track.fromJson(arr.getJSONObject(i)));
        } catch (Throwable e) {
            Log.e(TAG, "bad queue payload", e);
            return;
        }
        if (tracks.isEmpty()) return;
        queue = tracks;
        failedIds.clear();
        consecutiveFailures = 0;
        clearErrorNotification();
        shuffle = args.getBoolean("shuffle", false);
        repeatMode = parseRepeat(args.getString("repeat", "off"));
        position = 0;
        currentTrack = queue.get(0);
        rebuildOrder(false);
        loadCurrent(++generation);
    }

    private void rebuildOrder(boolean keepCurrent) {
        int n = queue.size();
        List<Integer> fresh = new ArrayList<>();
        for (int i = 0; i < n; i++) fresh.add(i);
        Track cur = currentTrack;
        if (shuffle && n > 1) {
            Collections.shuffle(fresh);
            int idx = cur == null ? -1 : indexOf(cur.id);
            if (idx >= 0) {
                fresh.remove(Integer.valueOf(idx));
                fresh.add(0, idx);
            }
        }
        order = fresh;
        if (order.isEmpty()) {
            position = 0;
            return;
        }
        if (keepCurrent && cur != null) {
            int idx = indexOf(cur.id);
            int p = order.indexOf(idx);
            position = p >= 0 ? p : 0;
        } else {
            position = 0;
            currentTrack = queue.get(order.get(0));
        }
    }

    private int indexOf(String videoId) {
        for (int i = 0; i < queue.size(); i++) {
            if (queue.get(i).id.equals(videoId)) return i;
        }
        return -1;
    }

    private Track trackAtPosition(int p) {
        if (order.isEmpty()) return null;
        return queue.get(order.get(p));
    }

    private void go(int direction, boolean manual) {
        if (order.isEmpty()) return;
        if (manual) {
            consecutiveFailures = 0;
            clearErrorNotification();
        }
        int next = position + direction;
        if (next >= order.size()) {
            if (repeatMode == Player.REPEAT_MODE_OFF) {
                player.stop();
                status = "ended";
                return;
            }
            next = 0;
        }
        if (next < 0) next = order.size() - 1;
        position = next;
        currentTrack = trackAtPosition(next);
        loadCurrent(++generation);
    }

    private void handleEnded() {
        if (repeatMode == Player.REPEAT_MODE_ONE) {
            player.seekTo(0);
            player.play();
            return;
        }
        go(1, true);
    }

    private void loadCurrent(final long myGeneration) {
        final Track track = currentTrack;
        if (track == null) return;

        // Кэш не ждёт предзагрузку: файл уже есть, плеер запускается сразу.
        final String cached = AudioCache.cachedPath(track.id);
        if (cached != null) {
            main.post(() -> {
                if (myGeneration != generation) return;
                applyTrack(track, cached);
                prefetchNext();
            });
            return;
        }

        main.post(() -> {
            if (myGeneration != generation) return;
            // status="loading" выставляем только когда реально пойдём в YouTube.
            status = "loading";
            lastError = "";
            clearErrorNotification();
            player.stop();
        });
        io.execute(() -> {
            String path;
            try {
                path = AudioCache.resolve(track.id);
            } catch (Throwable e) {
                final String msg = AudioCache.safeMsg(e);
                main.post(() -> { if (myGeneration == generation) onTrackFailed(msg); });
                return;
            }
            main.post(() -> {
                if (myGeneration != generation) return;
                applyTrack(track, path);
                prefetchNext();
            });
        });
    }

    private void applyTrack(Track track, String path) {
        failedIds.remove(track.id);
        consecutiveFailures = 0;
        player.setMediaItem(buildMediaItem(track, path));
        status = "preparing";
        lastError = "";
        clearErrorNotification();
        player.prepare();
        player.play();
    }

    private void onTrackFailed(String message) {
        Track failed = currentTrack;
        if (failed != null) failedIds.add(failed.id);
        consecutiveFailures += 1;
        String detail = (failed == null ? "" : failed.title + ": ") + message;
        boolean stopped = consecutiveFailures >= MAX_CONSECUTIVE_FAILURES;
        lastError = stopped
                ? "Очередь остановлена после " + MAX_CONSECUTIVE_FAILURES + " неудач подряд. " + detail
                : detail;
        status = "error";
        Log.e(TAG, lastError);
        showErrorNotification(lastError);
        if (!stopped && queue.size() > failedIds.size()) {
            main.post(() -> go(1, false));
        } else {
            player.stop();
        }
    }

    /** Скачивает следующий трек заранее — работает и при выключенном экране. */
    private void prefetchNext() {
        if (order.isEmpty()) return;
        int next = position + 1;
        if (next >= order.size()) {
            if (repeatMode == Player.REPEAT_MODE_OFF) return;
            next = 0;
        }
        final Track track = trackAtPosition(next);
        if (track == null || AudioCache.isCached(track.id)) return;
        // Отдельный executor: предзагрузка не блокирует запуск других треков.
        prefetchIo.execute(() -> {
            try {
                String path = AudioCache.resolve(track.id);
                Log.i(TAG, "prefetched " + track.id + ": " + path);
            } catch (Throwable e) {
                Log.w(TAG, "prefetch failed for " + track.id + ": " + AudioCache.safeMsg(e));
            }
        });
    }

    private MediaItem buildMediaItem(Track track, String path) {
        Bundle extras = new Bundle();
        extras.putString("track", track.toJson());
        MediaMetadata metadata = new MediaMetadata.Builder()
                .setTitle(track.title)
                .setArtist(track.channel)
                .setArtworkUri(Uri.parse(track.thumbnail))
                .setExtras(extras)
                .build();
        return new MediaItem.Builder()
                .setMediaId(track.id)
                .setUri(Uri.fromFile(new File(path)))
                .setMediaMetadata(metadata)
                .build();
    }

    static final class Track {
        final String id;
        final String title;
        final String channel;
        final String thumbnail;
        final long durationMs;

        Track(String id, String title, String channel, String thumbnail, long durationMs) {
            this.id = id;
            this.title = title;
            this.channel = channel;
            this.thumbnail = thumbnail;
            this.durationMs = durationMs;
        }

        static Track fromJson(JSONObject json) {
            return new Track(
                    json.optString("id", ""),
                    json.optString("title", "Без названия"),
                    json.optString("channel", ""),
                    json.optString("thumbnail", ""),
                    json.optLong("duration", 0) * 1000L);
        }

        String toJson() {
            JSONObject json = new JSONObject();
            try {
                json.put("id", id);
                json.put("title", title);
                json.put("channel", channel);
                json.put("thumbnail", thumbnail);
                json.put("duration", durationMs / 1000L);
            } catch (Throwable ignored) {}
            return json.toString();
        }
    }
}
