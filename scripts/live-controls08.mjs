import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'

export async function liveControls({read,run}) {
  const start=await read()
  const video=start.active.tracks.find(t=>t.kind==='video' && t.index===0).clips[0]
  const audio=start.active.tracks.find(t=>t.kind==='audio' && t.index===0).clips[0]
  const selected=async()=> (await read()).active.tracks.flatMap(t=>t.clips.filter(c=>c.selected).map(c=>c.id))
  const head=async()=> (await read()).active.playhead
  const select=async fields=>{await run({op:'select',...fields});return selected()}
  const only=await select({kind:'video',track:0,index:0})
  assert.deepEqual(only,[video.id])
  const both=await select({clipIds:[audio.id],add:true})
  assert.deepEqual(both,[video.id,audio.id])
  const cleared=await select({clipIds:[]})
  assert.deepEqual(cleared,[])
  await run({op:'seek',at:1})
  const steps=[await head()]
  for(const frames of [1,-1,9,-5]) {
    await run({op:'step',frames})
    steps.push(await head())
  }
  assert.deepEqual(steps.map(t=>Math.round(t*25)),[25,26,25,34,29])
  const before=await head()
  await run({op:'play'})
  try {
    await wait(850)
  } finally { await run({op:'pause'}) }
  await wait(250)
  const stopped=await head()
  await wait(500)
  const stable=await head()
  assert.ok(stopped>before && stable===stopped && stable<start.active.end,JSON.stringify({before,stopped,stable}))
  await run({op:'seek',at:0})
  return {only,both,cleared,steps,before,stopped,stable}
}
