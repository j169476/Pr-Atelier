import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { home } from '../core/installation.mjs'

const model = path.join(home, 'runtime/models/faster-whisper-small')
const venv = path.join(home, 'runtime/asr-env')
const python = path.join(venv, 'Scripts/python.exe')
const run = (cmd, args) => execFileSync(cmd, args, { windowsHide: true, stdio: 'inherit' })
if (!fs.existsSync(python)) run('python', ['-m','venv',venv])
run(python, ['-m','pip','install','--only-binary=:all:','faster-whisper==1.2.1','opencc-python-reimplemented==0.1.7'])
fs.mkdirSync(model, { recursive: true })
const hashes = {
  'config.json':'b55496ac7940a7ae47d2c01eab40edfd8701feec1229d9cce3b40014383fb828',
  'tokenizer.json':'fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab',
  'vocabulary.txt':'34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913',
  'model.bin':'3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671'
}
for (const [name, hash] of Object.entries(hashes)) {
  const dest = path.join(model, name)
  const verified = file => fs.existsSync(file) && createHash('sha256').update(fs.readFileSync(file)).digest('hex') === hash
  if (!verified(dest)) {
    const tmp = dest + '.partial'
    run('curl.exe', ['-fSL','--retry','2','--proto','=https','--max-time','1200','-o',tmp,
      'https://modelscope.cn/models/pengzhendong/faster-whisper-small/resolve/master/' + name])
    if (!verified(tmp)) throw Error('Unexpected model data: ' + name)
    fs.renameSync(tmp, dest)
  }
  console.log('SHA-256 OK', name)
}
run(python, ['-I','-c','import faster_whisper, opencc'])
