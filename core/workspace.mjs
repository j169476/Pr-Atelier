import path from 'node:path'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { ensure, fault } from './errors.mjs'

const media = /\.(mp4|m4v|mov|avi|mxf|webm|mpg|mts|m2ts|wav|aif|aiff|mp3|m4a|aac|flac|png|jpg|jpeg|tif|tiff|bmp|gif|srt)$/i
const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i

export function workspace(location) {
  const root = fs.realpathSync(location)
  ensure(fs.statSync(root).isDirectory(), 'INVALID_ROOT', 'Expected an existing workspace directory.')
  function inside(file) {
    const rel = path.relative(root, file)
    return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)
  }
  function resolve(file, create = false) {
    const parts = file.split(/[\\/]/)
    let current = root
    for (const [i, part] of parts.entries()) {
      ensure(part && !/[. ]$|[<>:"|?*\x00-\x1f]/.test(part) && !reserved.test(part),
        'PATH', 'Use a workspace-relative path such as edits/shot.mov. Omit drive, leading slash and parent segments.')
      current = path.join(current, part)
      const stat = fs.lstatSync(current, { throwIfNoEntry: false })
      const segment = parts.slice(0, i + 1).join('/')
      if (create) {
        const detail = { segment, index:i, part }
        ensure(!stat?.isSymbolicLink() && !(stat?.isFile() && stat.nlink > 1),
          'LINK', 'Linked workspace path: ' + segment + '. Use a direct path.', detail)
        if (i === parts.length - 1) {
          ensure(!stat, 'EXISTS', 'Output already exists: ' + segment + '. Choose a new filename.', detail)
          continue
        }
        ensure(stat, 'PARENT_MISSING', 'Create the missing parent directory first: ' + segment, detail)
        ensure(stat.isDirectory(), 'PARENT_NOT_DIRECTORY', 'Expected a directory: ' + segment, detail)
        ensure(inside(fs.realpathSync(current)), 'LINK', 'Path resolves outside the workspace: ' + segment, detail)
        continue
      }
      ensure(stat && !stat.isSymbolicLink() && inside(fs.realpathSync(current)), 'PATH', 'Missing or linked workspace path.')
      if (i < parts.length - 1) ensure(stat.isDirectory(), 'PATH', 'Parent must be a directory.')
    }
    return current
  }
  return {
    root,
    project(file) {
      ensure(path.extname(file).toLowerCase() === '.prproj', 'EXTENSION', 'Expected an existing .prproj file.')
      const target = resolve(file)
      const stat = fs.statSync(target)
      ensure(stat.isFile() && stat.nlink === 1 && stat.size > 0, 'PATH', 'Expected a nonempty unlinked project file.')
      return target
    },
    relative(file) {
      if (this.contains(file)) return path.relative(root, fs.realpathSync(file)).split(path.sep).join('/')
    },
    contains(file) {
      try {
        return path.isAbsolute(file) && inside(file) && inside(fs.realpathSync(file)) &&
          resolve(path.relative(root, file)) === path.normalize(file) && fs.statSync(file).isFile()
      } catch { return false }
    },
    input(file) {
      ensure(media.test(file), 'MEDIA', 'Unsupported media extension.')
      const target = resolve(file)
      ensure(fs.statSync(target).isFile(), 'MEDIA', 'Expected a file.')
      return target
    },
    exportStamp(file) {
      ensure(typeof file==='string' && /\.(mp4|xml)$/i.test(file),'EXTENSION','Expected an exported MP4 or XML file.')
      const target=resolve(file)
      ensure(fs.statSync(target).isFile(),'OUTPUT','Expected a file.')
      return createHash('sha256').update(fingerprint(target)).digest('hex')
    },
    output(file, ext) {
      ensure(path.extname(file).toLowerCase() === '.' + ext, 'EXTENSION', 'Expected .' + ext)
      return resolve(file, true)
    },
    list(dir) {
      const files = fs.readdirSync(dir ? resolve(dir) : root, { withFileTypes: true })
        .filter(e => e.isDirectory() || (e.isFile() && media.test(e.name)))
        .map(e => ({ name: e.name, kind: e.isDirectory() ? 'directory' : 'media' }))
      return { files: files.slice(0, 500), total: files.length }
    }
  }
}

export function fingerprint(file) {
  const s = fs.statSync(file, { bigint: true })
  return [s.dev, s.ino, s.size, s.mtimeNs].join(':')
}

export function validateOutput(file) {
  const s = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!s?.isFile() || !s.size) throw fault('OUTPUT', 'Premiere did not produce a nonempty output file.')
  return { file: path.basename(file), bytes: s.size }
}
