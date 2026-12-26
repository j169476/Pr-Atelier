import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
const ffmpeg = ['-nostdin','-v','error','-xerror','-protocol_whitelist','file,pipe']
const maxFrames = 100000

// Record actual presentation timestamps after the detectors, including VFR.
// "add" fills missing tags only. A real black_end tag marks the first nonblack
// frame. At EOF blackdetect logs the last black frame with no corresponding tag.
// Bound stdout even on high-rate streams. The null muxer emits no bytes.
export const evidenceClock = ',settb=AVTB,select=lte(n\\,'+maxFrames+'),'+
  'metadata=mode=add:key=lavfi.black_end:value=-,metadata=mode=print:key=lavfi.black_end:file=-'

function positions(times, item, end, closedBlack) {
  // FFmpeg's event log can round a boundary to six significant digits.
  // Snap the detector endpoints only. A window ending mid-frame is exclusive.
  const first = times.findIndex(t => t >= item.start-0.000501)
  const tail = item.type === 'black' && !closedBlack && Math.abs(times.at(-1)-item.end) < 0.000501
  const last = times.findLastIndex(t => t < (tail || item.end === end ? end : item.end-0.000501))
  if (first < 0 || last < first) throw Error('Missing candidate timestamps.')
  const midpoint = (item.start+item.end)/2
  const middle = times.findLastIndex(t => t <= midpoint)
  return [first,Math.max(first,Math.min(last,middle)),last]
}

async function sample(input, at, seek, video, sheet, threshold, signal) {
  const { width, height } = video
  const { cellWidth, cellHeight } = sheet
  const { stdout:rgb } = await run('ffmpeg',[...ffmpeg,'-ss',seek.toFixed(6),'-noautorotate','-i',input,
    '-map','0:v:0','-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],
  { windowsHide:true, encoding:'buffer', maxBuffer:width*height*3+4096, timeout:12000, signal })
  if (rgb.length !== width*height*3) throw Error('Unexpected frame dimensions.')
  let maxLuma = 0, highlightPixels = 0, left = width, top = height, right = -1, bottom = -1
  const maxima = new Uint8Array(cellWidth*cellHeight)
  const tile = Buffer.alloc(maxima.length*3)
  for (let y=0, i=0; y<height; y++) {
    const row = Math.floor(y*cellHeight/height)*cellWidth
    for (let x=0; x<width; x++,i+=3) {
      const luma = Math.round((2126*rgb[i]+7152*rgb[i+1]+722*rgb[i+2])/10000)
      if (luma > maxLuma) maxLuma = luma
      if (luma >= threshold) {
        highlightPixels++
        left = Math.min(left,x); top = Math.min(top,y)
        right = Math.max(right,x); bottom = Math.max(bottom,y)
      }
      // Keep the brightest source pixel in each tile bin so tiny lights survive.
      const j = row+Math.floor(x*cellWidth/width)
      if (luma > maxima[j]) {
        maxima[j] = luma
        tile[j*3] = rgb[i]; tile[j*3+1] = rgb[i+1]; tile[j*3+2] = rgb[i+2]
      }
    }
  }
  const highlightBox = highlightPixels ? {x:left,y:top,width:right-left+1,height:bottom-top+1} : null
  return { tile, metrics:{at,maxLuma,highlightPixels,highlightBox} }
}

async function png(rgb, {width,height}, signal) {
  const job = run('ffmpeg',[...ffmpeg,'-f','rawvideo','-pix_fmt','rgb24','-s',width+'x'+height,
    '-i','pipe:0','-frames:v','1','-c:v','png','-f','image2pipe','pipe:1'],
  { windowsHide:true, encoding:'buffer', maxBuffer:800000, timeout:5000, signal })
  // execFile reports early process exits via the rejected promise.
  job.child.stdin.on('error',()=>{}).end(rgb)
  const { stdout } = await job
  if (stdout.toString('hex',0,8) !== '89504e470d0a1a0a') throw Error('Missing PNG.')
  return stdout
}

export async function visualEvidence(input, video, intervals, start, end, clock,
  {offset=0,limit=3,highlightThreshold=64}, signal) {
  const visual = intervals.map((item,intervalIndex)=>({item,intervalIndex})).filter(x=>x.item.type !== 'silence')
  const page = visual.slice(offset,offset+limit)
  const nextOffset = offset+page.length < visual.length ? offset+page.length : null
  const evidence = { offset, nextOffset, visualCount:visual.length, highlightThreshold, rows:[] }
  if (!page.length) return { evidence }
  const { width, height } = video
  if (!(width > 0 && height > 0 && width*height <= 4096*2160)) {
    return { evidence:{...evidence,warning:'Evidence supports up to 8,847,360 source pixels per frame.'} }
  }
  const times = Array.from(clock.matchAll(/^frame:\s*\d+\s+pts:\s*(-?\d+)\s/gm),
    m => (Math.round(start*1e6)+Number(m[1]))/1e6)
  const closedBlack = !clock.trimEnd().endsWith('lavfi.black_end=-')
  if (!times.length || times.length > maxFrames) {
    return { evidence:{...evidence,warning:'Choose a window with 1 to 100,000 video timestamps.'} }
  }
  const scale = Math.min(1,192/width,108/height)
  const cellWidth = Math.max(1,Math.round(width*scale)), cellHeight = Math.max(1,Math.round(height*scale))
  const gap = 2
  const sheet = { width:3*(cellWidth+gap)-gap, height:page.length*(cellHeight+gap)-gap,
    cellWidth,cellHeight,gap,columns:['first','middle','last'] }
  const rgb = Buffer.alloc(sheet.width*sheet.height*3,48)
  const budget = AbortSignal.timeout(60000)
  const bounded = signal ? AbortSignal.any([signal,budget]) : budget
  const cache = new Map(), rows = []
  try {
    for (const {item,intervalIndex} of page) {
      const samples = []
      for (const index of positions(times,item,end,closedBlack)) {
        bounded.throwIfAborted()
        // Seek between consecutive timestamps so rounding cannot advance one frame.
        const at = times[index], seek = index ? (times[index-1]+at)/2 : start
        if (!cache.has(index)) cache.set(index,await sample(input,at,seek,video,sheet,highlightThreshold,bounded))
        const { tile, metrics } = cache.get(index)
        const x = samples.length*(cellWidth+gap), y = rows.length*(cellHeight+gap)
        for (let line=0; line<cellHeight; line++) {
          tile.copy(rgb,((y+line)*sheet.width+x)*3,line*cellWidth*3,(line+1)*cellWidth*3)
        }
        samples.push(metrics)
      }
      rows.push({intervalIndex,samples})
    }
    const image = await png(rgb,sheet,bounded)
    return { image, evidence:{...evidence,rows,sheet,
      units:'Absolute seconds. Full-resolution 8-bit RGB, Rec.709 luma (0–255). Box of pixels >= threshold in encoded coordinates from top left. Thumbnails retain the brightest pixel per bin.'} }
  } catch {
    signal?.throwIfAborted()
    return { evidence:{...evidence,warning:'Could not sample all frames within budget. Try a shorter window or smaller page.'} }
  }
}
