import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { unzipSync } from 'fflate'

if (process.platform !== 'win32') throw Error('This installer targets Windows CEP 11.')
const root = path.resolve(import.meta.dirname, '..')
const bin = path.join(root, 'runtime/tools/ZXPSignCmd.exe')
const source = 'https://raw.githubusercontent.com/Adobe-CEP/CEP-Resources/master/ZXPSignCMD/4.1.103/win64/ZXPSignCmd.exe'
const hash = 'dc2e711a46504830062ac1afede1f8ee08c1e21399b6c30d7d38cf907c35bcf5'
fs.mkdirSync(path.dirname(bin), { recursive: true })
if (!fs.existsSync(bin)) {
  execFileSync('curl.exe', ['-fsSL', '--max-time', '120', '--proto', '=https', '-o', bin, source])
}
if (createHash('sha256').update(fs.readFileSync(bin)).digest('hex') !== hash) {
  throw Error('ZXPSignCmd integrity check failed. Check runtime/tools.')
}
const work = fs.mkdtempSync(path.join(root, 'runtime/build-'))
const password = randomBytes(20).toString('hex')
function sign(...args) {
  execFileSync(bin, args, { cwd: work, stdio: 'inherit' })
}
fs.cpSync(path.join(root, 'apps/cep'), path.join(work, 'panel'), { recursive: true })
try {
  sign('-selfSignedCert', 'CN', 'Local', 'Pr Atelier', 'Pr Atelier Local', password, 'local.p12', '-validityDays', '1095')
  sign('-sign', 'panel', 'panel.zxp', 'local.p12', password)
} finally {
  fs.rmSync(path.join(work, 'local.p12'), { force: true })
}
sign('-verify', 'panel.zxp')
const extensions = path.join(process.env.APPDATA, 'Adobe/CEP/extensions')
const target = path.join(extensions, 'local.pratelier')
if (process.argv.includes('--package')) {
  console.log(path.join(work, 'panel.zxp'))
} else {
  fs.mkdirSync(extensions, { recursive: true })
  const staged = fs.mkdtempSync(path.join(extensions, '.pr-'))
  for (const [name, content] of Object.entries(unzipSync(fs.readFileSync(path.join(work, 'panel.zxp'))))) {
    const file = path.resolve(staged, name)
    if (!file.startsWith(staged + path.sep)) throw Error('Invalid archive member')
    if (name.endsWith('/')) continue
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content, { flag: 'wx' })
  }
  sign('-verify', staged)
  if (fs.existsSync(target)) {
    const old = path.join(process.env.APPDATA, 'PrAtelier', 'backup-' + Date.now())
    fs.mkdirSync(path.dirname(old), { recursive: true })
    fs.renameSync(target, old)
    console.log('Previous installation backed up at', old)
  }
  fs.renameSync(staged, target)
  console.log('Installed', target, '\nOpen Window > Extensions > Pr Atelier in Premiere Pro 2024.')
}
