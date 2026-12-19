import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { workDir, premiere, executable } from '../core/installation.mjs'

const project = path.join(workDir, 'Pr-Atelier-Test.prproj')
const source = path.join(workDir, 'testsrc.mp4')
fs.mkdirSync(workDir, { recursive: true })
if (!fs.existsSync(source)) {
  execFileSync('ffmpeg', ['-v', 'error', '-n', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25',
    '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000', '-t', '4', '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', source])
}
if (!fs.existsSync(project)) {
  const file = ['zh_CN','en_US'].map(loc => path.join(premiere, 'TemplateProjects', loc, 'Standard Template Project.prproj')).find(f => fs.existsSync(f))
  if (!file) throw Error('No template available. Create ' + project + ' in Premiere.')
  fs.copyFileSync(file, project, fs.constants.COPYFILE_EXCL)
}
console.log(project)
if (process.argv.includes('--open')) {
  spawn(executable, [project], { detached: true, stdio: 'ignore', cwd: premiere }).unref()
}
