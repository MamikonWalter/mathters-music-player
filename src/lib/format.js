export function formatTime(total) {
  const sec = Math.max(0, Math.floor(Number(total) || 0))
  const hours = Math.floor(sec / 3600)
  const minutes = Math.floor((sec % 3600) / 60)
  const seconds = sec % 60
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

export function formatBytes(bytes) {
  const value = Number(bytes) || 0
  if (value <= 0) return '0 МБ'
  const mb = value / 1048576
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} ГБ`
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} МБ`
}

export function formatViews(views) {
  const value = Number(views) || 0
  if (value >= 1e9) return `${(value / 1e9).toFixed(1)} млрд просмотров`
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)} млн просмотров`
  if (value >= 1e3) return `${Math.round(value / 1e3)} тыс. просмотров`
  if (value > 0) return `${value} просмотров`
  return ''
}
