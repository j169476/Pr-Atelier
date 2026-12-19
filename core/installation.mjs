import path from 'node:path'
import { existsSync, readFileSync } from 'node:fs'

export const home = path.resolve(import.meta.dirname, '..')
export const workDir = path.join(home, 'runtime/work')
const localPath = path.join(home, 'runtime/pr-home.txt')
export const premiere = process.env.PR_HOME ||
  (existsSync(localPath) && readFileSync(localPath, 'utf8').trim()) ||
  path.join(process.env.ProgramFiles || 'C:/Program Files', 'Adobe', 'Adobe Premiere Pro 2024')
export const executable = path.join(premiere, 'Adobe Premiere Pro.exe')
export const preset = process.env.PR_H264_PRESET || path.join(premiere, 'MediaIO/systempresets/4E49434B_48323634/00 - Match Source - High bitrate.epr')
