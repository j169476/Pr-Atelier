import { execFileSync } from 'node:child_process'
import path from 'node:path'

// Fine contours and a high-contrast title make blur, scale and dissolves easy to judge.
export function testPlate(file, warm, speech = false) {
  const width = 1280, height = 720
  const rgb = Buffer.alloc(width * height * 3)
  const dark = warm ? [42, 15, 29] : [6, 15, 33]
  const light = warm ? [255, 159, 91] : [101, 246, 222]
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = x - 935, v = y - 337
      const theta = Math.atan2(v, u)
      const r = Math.hypot(u, v) / (1 + 0.09 * Math.cos(3 * theta) + 0.06 * Math.sin(6 * theta))
      const phase = (warm ? -1 : 1) * r * 0.42 + 5 * theta + 4 * Math.sin(theta * 3 + r / 60)
      const edge = Math.exp(-(((r - 210) / 123) ** 2))
      const weight = edge * (0.08 + 0.9 * Math.pow(0.5 + 0.5 * Math.cos(phase), 5))
      for (let c = 0; c < 3; c++) rgb[i++] = dark[c] + (light[c] - dark[c]) * weight
    }
  }
  const fonts = (process.env.WINDIR || 'C:/Windows').replace(/\\/g, '/').replace(':', '\\:') + '/Fonts/'
  const accent = warm ? '0xffaa78' : '0x7decd9'
  const text = (str, size, x, y, color, face = 'segoeui') =>
    "drawtext=fontfile='" + fonts + face + ".ttf':text='" + str + "':fontsize=" + size + ':x=' + x + ':y=' + y + ':fontcolor=' + color
  const vf = [
    'loop=loop=99:size=1:start=0',
    text(speech ? 'PR  /  ATELIER      +      0.3' : 'PR  /  ATELIER      +      0.2', 20, 130, 126, accent, 'seguisb'),
    'drawbox=x=132:y=243:w=61:h=4:color=' + accent + ':t=fill',
    text(speech ? 'Voice' : warm ? 'Dissolve' : 'Focus', 112, 123, 282, '0xfffaf0', 'seguisb'),
    text(speech ? 'ZH     /     NATIVE CAPTIONS' : warm ? '02     /     CROSS DISSOLVE' : '01     /     GAUSSIAN BLUR', 24, 131, 433, accent, 'seguisb'),
    text(speech ? 'BEZIER     /     0.32   0.12   0.64   0.94' : '1280 x 720     /     25 FPS', 17, 131, 548, '0xe3dfd6')
  ].join(',')
  const tone = warm ? 220 : 164.81
  const audio = 'aevalsrc=0.06*sin(2*PI*' + tone + '*t)+0.03*sin(3*PI*' + tone + '*t):s=48000:d=4'
  execFileSync('ffmpeg', ['-v', 'error', '-n', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
    '-s', width + 'x' + height, '-r', '25', '-i', 'pipe:0', '-f', 'lavfi', '-i', audio, '-vf', vf,
    '-af', 'afade=t=in:d=0.3,afade=t=out:st=3.7:d=0.3', '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-crf', '14', '-c:a', 'aac', path.resolve(file)], { input: rgb, windowsHide: true })
}
