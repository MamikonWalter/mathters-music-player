const ACTIONS = ['play', 'pause', 'previoustrack', 'nexttrack', 'seekto']

export function syncMediaSession({ track, playing, onPlay, onPause, onNext, onPrev, onSeek }) {
  const session = typeof navigator !== 'undefined' ? navigator.mediaSession : null
  if (!session) return () => {}

  try {
    session.metadata = track
      ? new MediaMetadata({
          title: String(track.title || ''),
          artist: String(track.channel || 'Mathters'),
          album: 'Mathters',
          artwork: track.thumbnail
            ? [{ src: String(track.thumbnail), sizes: '512x512', type: 'image/jpeg' }]
            : [],
        })
      : null
  } catch {
    // Some browsers expose the API but not the MediaMetadata constructor.
  }

  try {
    session.playbackState = playing ? 'playing' : 'paused'
  } catch {
    // Ignore unsupported playback states.
  }

  const handlers = {
    play: onPlay,
    pause: onPause,
    previoustrack: onPrev,
    nexttrack: onNext,
    seekto: (details) => onSeek(Number(details?.seekTime) || 0),
  }

  ACTIONS.forEach((action) => {
    try {
      session.setActionHandler(action, handlers[action] || null)
    } catch {
      // Not every browser supports every action.
    }
  })

  return () => {
    ACTIONS.forEach((action) => {
      try {
        session.setActionHandler(action, null)
      } catch {
        // Ignore cleanup errors.
      }
    })
  }
}

export function setMediaPosition(position, duration) {
  const session = typeof navigator !== 'undefined' ? navigator.mediaSession : null
  if (!session || !Number.isFinite(position) || !Number.isFinite(duration) || duration <= 0) return
  try {
    session.setPositionState({
      position: Math.max(0, Math.min(position, duration)),
      duration,
      playbackRate: 1,
    })
  } catch {
    // Position reporting is optional.
  }
}
