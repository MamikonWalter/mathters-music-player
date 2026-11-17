const fs = require('node:fs')
const path = require('node:path')

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

/** Простое JSON-хранилище с атомарной записью (пишем во временный файл, потом переименовываем). */
class JsonStore {
  constructor(file, fallback) {
    this.file = file
    this.fallback = fallback
    this.data = this.#read()
  }

  #read() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      return parsed ?? clone(this.fallback)
    } catch {
      return clone(this.fallback)
    }
  }

  get() {
    return this.data
  }

  set(next) {
    this.data = next
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8')
    fs.renameSync(tmp, this.file)
    return this.data
  }
}

module.exports = { JsonStore }
