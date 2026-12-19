import path from 'node:path'
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'

export const lines = ['大家好，欢迎来到视频剪辑工作室。','今天我们一起学习，如何添加中文字幕。']

// Three utterances. Take one and take two say the same thing. A different
// take number in the source makes it possible to verify the actual cut.
export function studioMedia(file, edition='0.4') {
  const tmp = fs.mkdtempSync(path.join(path.dirname(file), '.retakes-'))
  try {
    const a = path.join(tmp,'first.wav'), b = path.join(tmp,'second.wav')
    execFileSync('powershell.exe',['-NoProfile','-File',path.join(import.meta.dirname,'synthetic-speech.ps1'),a,b,...lines],{ windowsHide:true })
    const raw = Buffer.alloc(1280*720*3)
    for (let y=0,i=0; y<720; y++) for (let x=0; x<1280; x++) {
      const u = x-891, v = y-334
      const r = Math.hypot(u,v), theta = Math.atan2(v,u)
      const wash = Math.exp(-(r*r)/115000)
      const grid = x%42 === 0 && y%42 === 0 ? 20 : 0
      const band = Math.exp(-(((r-181-16*Math.sin(4*theta)-18*Math.cos(2*theta))/64)**2))
      const crest = Math.cos(5*theta + r/23)
      const wave = (r*0.65 + 6.8*crest + 6*Math.sin(theta*4) + Math.sin(theta*7)*4)
      const line = Math.pow(Math.max(0,Math.cos(wave)),5) * band
      const mix = (Math.sin(theta-0.35)+1)/2
      const base = [12+wash*17,19+wash*30,38+wash*46]
      const bright = [91+mix*155,228-mix*51,226-mix*110]
      for (let j=0; j<3; j++) raw[i++]=Math.min(255,base[j]+grid+line*(bright[j]-base[j]))
    }
    const fonts = (process.env.WINDIR || 'C:/Windows').replace(/\\/g,'/').replace(':','\\:') + '/Fonts/'
    const text = (s,x,y,size,color,face='seguisb',when='') =>
      "drawtext=fontfile='"+fonts+face+".ttf':text='"+s+"':x="+x+":y="+y+":fontsize="+size+":fontcolor="+color+when
    const mint = '0x79eddb', cream='0xfff6e2', gold='0xffcb5c'
    const v = ['loop=loop=399:size=1:start=0',
      text('PR    /    ATELIER      +      '+edition,170,155,19,mint),
      'drawbox=x=170:y=239:w=72:h=4:color='+mint+':t=fill',
      text('In sync',162,272,107,cream),
      text('SPEECH   +   MOTION',171,418,23,mint),
      text('TAKE   01',171,505,19,gold,'consolab',":enable='lt(t,5)'"),
      text('TAKE   02',171,505,19,gold,'consolab',":enable='between(t,5,10)'"),
      text('TAKE   03',171,505,19,gold,'consolab',":enable='gt(t,10)'"),
      text('25 FPS    /    CN',318,505,19,'0xa9b8ce','consola')
    ].join(',')
    const audio = '[1:a]asplit=2[f][r];[f]adelay=600:all=1[i];[r]adelay=5600:all=1[j];[2:a]adelay=10600:all=1[k];[i][j][k]amix=inputs=3:normalize=0,apad[ab]'
    execFileSync('ffmpeg',['-v','error','-n','-f','rawvideo','-pix_fmt','rgb24','-s','1280x720','-r','25','-i','pipe:0',
      '-i',a,'-i',b,'-filter_complex',audio,'-map','0:v','-map','[ab]','-vf',v,'-ar','48000','-ac','2','-t','16',
      '-c:v','libx264','-crf','14','-pix_fmt','yuv420p','-c:a','aac',file],{input:raw,windowsHide:true})
  } finally { fs.rmSync(tmp,{recursive:true,force:true}) }
}
