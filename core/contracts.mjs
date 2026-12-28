import Ajv from 'ajv'
import { ensure } from './errors.mjs'
import { tasks } from './skill-catalog.mjs'
import { assemblySchema } from './assembly.mjs'

const obj = (properties, required = Object.keys(properties)) =>
  ({ type: 'object', properties, required, additionalProperties: false })
const str = (maxLength = 160) => ({ type: 'string', minLength: 1, maxLength, pattern: '^[^\\u0000-\\u001f]+$' })
const choice = (...values) => ({ type: 'string', enum: values })
const array = (items, maxItems) => ({ type: 'array', items, minItems: 1, maxItems })
const integer = maximum => ({ type: 'integer', minimum: 0, maximum })
const id = str(), name = str(), at = { type: 'number', minimum: 0, maximum: 86400 }
const bool = { type: 'boolean' }, index = integer(255)
const file = { ...str(512), description: 'Workspace-relative path, e.g. edits/shot-01.mov. No drive, parent traversal or links.' }
export const maxOperations = 32
const revision = { type: 'string', pattern: '^[0-9a-f]{64}$' }
const scalar = { type: 'number', minimum: -1000000, maximum: 1000000 }
const value = { anyOf: [scalar, bool, { type: 'array', minItems: 2, maxItems: 2, items: scalar }] }
const stream = { clipId: id, component: index, param: integer(4095), effectRevision: revision }
const cue = obj({ start: at, end: at, text: { type: 'string', minLength: 1, maxLength: 2048 } })
const uuid = { type: 'string', pattern: '^[0-9a-f-]{36}$' }
const format = choice('xml', 'mp4')
const ops = []
function op(key, description, props, required = Object.keys(props)) {
  ops.push({ description, ...obj({ op: { type: 'string', const: key }, ...props }, ['op', ...required]) })
}
op('newProject', 'Create a new .prproj when no project is open. Use alone.', { file })
op('copy', 'Save As a new working .prproj and switch to it. Use alone.', { file })
op('snapshot', 'Keep a restorable copy of the saved workspace project without switching. Use alone.', {savedRevision:revision}, [])
op('restoreCheckpoint','Open a saved checkpoint in a new sibling .prproj. Use alone.',{checkpointId:uuid,file,savedRevision:revision},['checkpointId','file'])
op('save', 'Save the working project, including outstanding manual edits. Must be last.', {})
op('bin', 'Create a project bin.', { name, binId: id }, ['name'])
op('import', 'Import workspace files. Panel 0.5.1 returns ordered file and itemId pairs in edits[].items.', { files: array(file, 64), binId: id }, ['files'])
op('subclip', 'Make a bounded subclip from source seconds, keeping audio and video. Reinspect for its new media ID.', { itemId: id, name, start: at, end: at })
op('sequence', 'Create and verify a new sequence from ordered media. Avoid path separators. Read edits[].actualName and sequenceId. Use alone.', { name, itemIds: array(id, 100) })
op('renameSequence', 'Rename one sequence by ID without activating it. Use alone with a plain, unique name and panel 0.5.1.', { sequenceId:id, name })
op('openSequence', 'Activate an existing sequence. Use alone.', { sequenceId: id })
op('insert', 'Insert media, shifting later clips. Track indices are zero-based. Use alone.', { itemId: id, at, videoTrack: index, audioTrack: index })
op('marker', 'Add a sequence marker, optionally a duration marker.', { at, name, comments: str(1024), end: at }, ['at','name'])
op('markers', 'Plan alone. Add up to 128 sequence markers at unique zero-based frames. Optional endFrame is exclusive. Unique keys are stored in the visible comments as [PrAtelier:key]. Exact matches are skipped. Conflicting keys or occupied start frames stop the plan.',
  { items:array(obj({ key:str(64), frame:integer(100000000), name, comments:str(900), endFrame:integer(100000000) },
    ['key','frame','name']),128) })
op('range', 'Set sequence In and Out in seconds.', { start: at, end: at })
op('seek', 'Move the playhead to seconds.', { at })
op('play','Start normal program playback. Use alone.',{})
op('pause','Stop program playback at its current position. Use alone.',{})
op('step','Step by a signed number of frames while paused. Use alone.',{frames:{type:'integer',minimum:-1000000,maximum:1000000}})
op('select','Select A/V clips by clipIds or by kind, track and clip index. [] clears the selection. Optional add preserves other selections.',
  {clipIds:{type:'array',items:id,maxItems:200,uniqueItems:true},kind:choice('video','audio'),track:index,index:integer(4999),add:bool},[])
op('mute', 'Set audio or video track mute state.', { kind: choice('video','audio'), track: index, muted: bool })
op('renameClip', 'Rename a track item.', { clipId: id, name })
op('enableClip', 'Enable or disable one track item.', { clipId: id, enabled: bool })
op('trimEnd', 'Shorten a single track item to an absolute timeline end in seconds.', { clipId: id, end: at })
op('removeClip', 'Remove one track item leaving a gap. Use alone.', { clipId: id })
op('addEffect', 'Append a video effect by exact localized pr_catalog name (QE). Use alone. Reinspect with pr_effects.', { clipId: id, name })
op('setParam', 'Set a scalar, Boolean or 2D effect parameter by pr_effects indices. clearAnimation explicitly discards existing keys.',
  { ...stream, value, clearAnimation: bool }, [...Object.keys(stream), 'value'])
op('keyframes', 'Upsert or remove keys. Times are seconds from clip start. Upserts require value, removals only at. Use pr_effects indices and effectRevision.',
  { ...stream, mode: choice('upsert', 'remove'), keys: array(obj({ at, value, interpolation: choice('linear','hold','bezier') }, ['at']), 128) })
op('transition', 'Apply a native QE transition by pr_catalog name. start/end are single-sided, cut centers on the end touching the next clip. Use alone.',
  { clipId: id, name, edge: choice('start','end','cut'), frames: { type: 'integer', minimum: 1, maximum: 1500 } })
op('captions', 'Create a native subtitle track. Supply a new .srt and cues, or an existing UTF-8 .srt without cues. Times in seconds from sequence start plus optional offset. Use alone.',
  { file, cues: array(cue, 500), offset: at }, ['file'])
const range = (minimum,maximum) => ({type:'number',minimum,maximum})
const binding = {clipId:id,component:index,effectRevision:revision}
const deltaDb = range(-60,12)
op('audioLevel','Pr 24.5 stereo clip volume. Supply exactly one: deltaDb relative to current static level, envelope in clip seconds starting at zero, or duck with reviewed speech spans in sequence seconds. Use alone.',
  {...binding, deltaDb, envelope:array(obj({at,deltaDb}),128),
    duck:obj({spans:array(obj({start:at,end:at}),500),deltaDb:range(-60,-0.1),rampSeconds:range(0.01,5)})},
  ['clipId','effectRevision'])
op('normalizeAudio','Measure source LUFS and true peak. Set static Volume to targetLufs (default -16), subject to peakDb (default -1 dBTP). Use alone.',
  {...binding,targetLufs:range(-40,-5),peakDb:range(-12,0)},['clipId'])
op('autoDuck','Lower music under audible source spans on dialogueTrack (zero-based, default 0). Use alone.',
  {...binding,dialogueTrack:index,deltaDb:range(-60,-0.1),rampSeconds:range(0.01,5),thresholdDb:range(-80,-10),minSilence:range(0.1,10)},['clipId'])
op('matchColor','Match source samples to a reference video clip using native Lumetri. Adds the effect if absent. Use alone.',
  {...binding,referenceClipId:id,strength:range(0,1)},['clipId','referenceClipId'])
op('applyLut','Render a workspace 3D .cube LUT on source frames to a new silent MP4. Place over the clip on a free video track. Use alone.',
  {clipId:id,lut:file,file,videoTrack:index},['clipId','lut','file'])
const adjust = range(-100,100)
op('lumetri','Pr 24.5 Basic Correction on a recognized Lumetri component. Set absolute static values only. Use alone.',
  {...binding, settings:{...obj({temperature:adjust,tint:adjust,saturation:range(0,200),exposure:range(-5,5),
    contrast:adjust,highlights:adjust,shadows:adjust,whites:adjust,blacks:adjust},[]), minProperties:1}},['clipId','effectRevision','settings'])
const color = {type:'string',pattern:'^#[0-9A-Fa-f]{6}$'}
const point = {type:'array',items:range(-5,5),minItems:2,maxItems:2}
const decoration = fields => ({ ...obj({ enabled:bool, color, ...fields }, []), minProperties:1 })
const style = { ...obj({ font: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
  fontSize: { type: 'number', minimum: 5, maximum: 400 },
  fill: color, stroke:decoration({width:range(0.1,100)}),
  background:decoration({ opacity:range(0,100), padding:range(0,100), radius:range(0,100) }),
  shadow:decoration({ opacity:range(0,100), angle:range(-360,360), distance:range(0,200), size:range(0,100), blur:range(0,200) }) }, []), minProperties: 1 }
op('editSaved', 'Experimental Pr 24.5. Edit existing subtitle items and native temporal or spatial Bezier handles in a NEW sibling .prproj, then open it. Uses only saved state. Use alone. Font is a PostScript name. Curves use [x1,y1,x2,y2]. Motion paths use two absolute normalized [x,y] control points between adjacent clip-relative keys.',
  { file, savedRevision: revision, captions: array(obj({ track: index, index: integer(499), text: str(2048), start: at, end: at, style, runs:array(obj({text:str(2048),fill:color}),32) }, ['track','index']), 100),
    paths: array(obj({ ...stream, from:at, to:at, controls:{type:'array',items:point,minItems:2,maxItems:2} }),32),
    curves: array(obj({ ...stream, from: at, to: at, controls: { type: 'array', items: scalar, minItems: 4, maxItems: 4 } }), 32) },
  ['file','savedRevision'])

const word = obj({start:at,end:at,text:{type:'string',minLength:1,maxLength:256},probability:range(0,1)},['start','end','text'])
op('karaoke','Generate a native timed highlight track. Creates a new .srt, a staging .prproj and opens a new .prproj. Optional pr_transcribe words use sequence seconds. Use alone.',
  { file, cues:array(cue,500), words:array(word,3000), mode:choice('current','progressive'), maxChars:{type:'integer',minimum:1,maximum:500},
    activeColor:color, baseColor:color, style },['file','cues'])
op('speechCut','Create a NEW rough cut from reviewed sequence keep ranges. Requires contiguous normal-speed linked A/V. Uses raw source subclips, without effects, graphics or captions. Use alone.',
  {name, keep:array(obj({start:at,end:at}),100)})
ops.push(assemblySchema)
const frameNumber=integer(100000000)
op('timelineEdit','Pr 24.5 saved timeline. Use alone. Open an edited sibling project preserving native clip effects and linked items. Use original zero-based video frames. cuts split selected or all A/V tracks. remove ripples all tracks including subtitles, end exclusive. Alternatively transfer one all-track range with move, duplicate or equal-length overwrite.',
  {file,savedRevision:revision,cuts:array(frameNumber,100),remove:array(obj({start:frameNumber,end:frameNumber}),100),
    transfer:obj({type:choice('move','duplicate','overwrite'),start:frameNumber,end:frameNumber,to:frameNumber}),
    tracks:array(obj({kind:choice('video','audio'),index}),64)},['file','savedRevision'])
const terms = {type:'array',items:str(120),maxItems:64}
const detection = { language:{type:'string',pattern:'^(auto|[a-z]{2,3})$'}, script:choice('simplified','original'),
  minSilence:range(0.1,10), padding:range(0,1), thresholdDb:range(-80,-10), fillers:terms, removePhrases:terms, repeats:bool, corrections:bool }

function tool(name, description, inputSchema, readOnlyHint = true) {
  return { name, description, inputSchema, annotations: { readOnlyHint, openWorldHint: false } }
}

export function contracts({ write, preview, backend }) {
  const real = backend === 'panel'
  const panelOnly = ['addEffect', 'setParam', 'keyframes', 'transition', 'captions', 'editSaved', 'karaoke', 'speechCut', 'assembly', 'audioLevel', 'lumetri','timelineEdit','snapshot','restoreCheckpoint']
  panelOnly.push('play','pause','normalizeAudio','autoDuck','matchColor','applyLut')
  const available = real ? ops : ops.filter(op => !panelOnly.includes(op.properties.op.const))
  const tools = [
    tool('pr_capabilities', 'Report backend, connection, permissions, conventions and available operations.', obj({})),
    tool('pr_help', 'Describe a tool or a plan operation. Omit topic for workflow.', obj({ topic: name }, [])),
    tool('pr_inspect', 'Read project, bins, sequences, markers and timeline. Use returned IDs and revision for planning.' +
      (real ? ' Request captions separately for saved Pr 24.5 subtitle track summaries.' : ''),
      obj({ section: choice('all', 'project', 'items', 'timeline', ...(real ? ['captions'] : [])), offset: integer(100000), limit: integer(1000) }, [])),
    tool('pr_verify', 'Compare current revision with a prior revision or check an applied job.', obj({ revision, jobId: uuid }, [])),
    tool('pr_route', 'List the Skill catalog with {}. Supply a task to check current L0–L3 guidance. A style needs its version. Presets require a matching style. Advisory only.',
      obj({task:choice(...Object.keys(tasks)), technique:str(64),style:str(64),version:{type:'integer',minimum:1,maximum:999},preset:str(64),
        preserveTimeline:{...bool,description:'Require existing effects, subtitles and mixing on the edited sequence. Blocks source-only assemblies.'}},[]))
  ]
  if (real) tools.push(tool('pr_media', 'List supported files in a workspace directory or probe a media file with ffprobe.',
    obj({ directory: file, file }, [])))
  if (real) tools.push(
    tool('pr_timeline','Read the saved Pr 24.5 working sequence, track locks, native link groups and frame spans. Save edits before relying on this snapshot.',obj({})),
    tool('pr_quality', 'Scan up to 600 seconds for black, still or quiet intervals, loudness and true peak. Optional audioReference compares a time-aligned mix per channel across the scan, at head/tail and around cuts. Inspect audioComparison.matches and coverage. Optional intentRanges annotate candidates in absolute file seconds without suppressing them. With --preview, evidence:{} adds a first/middle/last PNG and source pixel measurements for black and frozen candidates (offset 0, limit 3, highlightThreshold 64).',
      obj({file, start:at, end:at, blackSeconds:range(0.04,60), frozenSeconds:range(0.1,60), silenceSeconds:range(0.05,60), silenceDb:range(-90,-10),
        audioReference:obj({file,
          cuts:{type:'array',items:at,maxItems:100,description:'Increasing absolute seconds strictly inside the scan. Use a reference with the same edit and time origin.'},
          toleranceMs:{...range(0,100),description:'Search for one fixed delay in either direction. Default 50 ms, zero disables alignment.'},
          windowSeconds:{...range(0.1,2),description:'Head, tail and each cut side, clipped at adjacent boundaries. Default 0.5 seconds.'}},['file']),
        intentRanges:array(obj({start:at,end:at,label:str(80),type:choice('black','frozen','silence')},['start','end','label']),16),
        ...(preview && {evidence:obj({offset:integer(499),limit:{...integer(4),minimum:1},highlightThreshold:{...integer(255),minimum:1}},[])})},['file'])),
    tool('pr_transcribe', 'Offline speech recognition. Supply file, or revision for a temporary Premiere WAV mixdown (--write --preview). Up to 600 seconds. Returns timed cues. Use words for karaoke, cleanup for silence, filler, phrase and repeat detection.',
      obj({ file, revision, start:at, end:at, ...detection, words:bool, cleanup:bool }, [])),
    tool('pr_caption_track', 'Read native Pr 24.5 subtitle items, text, color runs, styles and appearance and savedRevision from the saved working copy.', obj({ track: index })),
    tool('pr_curve', 'Read saved scalar or Motion Position keys, relative spatial tangents, temporal velocities, influences and savedRevision. Use pr_effects indices.', obj({ clipId: id, component: index, param: integer(4095) })),
    tool('pr_catalog', 'List exact Premiere effect or transition names in the host language.', obj({
      kind: choice('videoEffect','videoTransition','audioTransition'), query: name }, ['kind'])),
    tool('pr_effects', 'Inspect component and parameter indices, values, keyframes and effectRevision. Optional at is seconds from clip start.',
      obj({ clipId: id, at }, ['clipId'])),
    tool('pr_captions', 'Read a workspace UTF-8 SRT. Optional savedTrack compares against the saved Pr 24 project by zero-based subtitle track, ignoring unsaved edits.',
      obj({ file, savedTrack: index, offset: at }, ['file']))
  )
  if (real) tools.push(tool('pr_history','List workspace checkpoints (default) or recent jobs, even offline. Supply checkpointId to verify one snapshot.',
    obj({kind:choice('checkpoints','jobs'),checkpointId:uuid,offset:integer(100000),limit:{type:'integer',minimum:1,maximum:100}},[])))
  if (preview && real) tools.push(tool('pr_preview', 'Get a timeline PNG by zero-based frame or at (seconds). Optional revision checks the sequence. For source media use file and at. Default fits 960x540. Optional crop returns 1:1 pixels from the top left of the sequence or auto-oriented media, up to 1024x1024. Reports imageSize, sourceSize, captured frameSize and scale on both axes.',
    obj({ file, at, frame:frameNumber, revision, crop:obj({ x:integer(65535), y:integer(65535),
      width:{ ...integer(1024), minimum:1 }, height:{ ...integer(1024), minimum:1 } }) }, [])))
  if (write) {
    if (real) tools.push(
      tool('pr_new_project', 'Create a native empty workspace .prproj with zero projects open, panel 0.5.0 or 0.5.1. launch=true can start Premiere. Alternatively supply template (saved empty workspace .prproj) for an offline copy, optionally pin templateSha256. Never opens a template copy or changes the desktop. Existing parent required.',
        obj({ file, launch:bool, template:file, templateSha256:revision }, ['file']), false),
      tool('pr_save_project', 'Explicitly save the sole open workspace project including manual changes. Returns a same-session saveId and file digest.',
        obj({ file, revision }), false),
      tool('pr_quit', 'Request normal Premiere exit after pr_save_project. Use the same file, returned revision and single-use saveId within ten minutes. Keeps native prompts. Never forces exit.',
        obj({ file, revision, saveId:uuid }), false))
    if (real) tools.push(tool('pr_open_project', 'Verify an existing workspace .prproj. Set launch=true to start Premiere once if offline or empty. Never switches away from a detected active project. Allow 120s for panel readiness. After a timeout check pr_job and pr_inspect before retrying.',
      obj({ file, launch:bool }, ['file']), false))
    tools.push(
      tool('pr_run', 'Run operations immediately, auto-reading missing revisions. For audio, Lumetri, color match, LUT or addEffect, omit clipId to use one selected clip of that kind. Example {"operations":[{"op":"step","frames":1}]}. See pr_help for fields or pr_plan for review.',
        obj({revision,operations:array({type:'object',properties:{op:choice(...available.map(o=>o.properties.op.const))},required:['op']},maxOperations)},['operations']),false),
      tool('pr_plan', 'Validate edits without modifying Premiere. Times in seconds. Inspect returned plan before pr_apply.',
        obj({ revision, operations: array({ oneOf: available }, maxOperations) })),
      tool('pr_apply', 'Commit an unexpired plan once. Non-atomic. Query pr_job after interruption.',
        obj({ planId: uuid, revision }), false),
      tool('pr_job', 'Look up a plan or started job by its plan ID. Panel workspaces retain submitted job receipts after restart.', obj({ jobId: uuid })),
      tool('pr_checkpoint', real ? 'Plan Save As with file. Omit file to snapshot the saved workspace project without switching. Commit via pr_apply.' :
        'Plan a working copy. Commit via pr_apply.', obj({revision,file},real?['revision']:['revision','file']))
    )
    if (real && preview) tools.push(tool('pr_speech_cut', 'Analyze the full sequence mix. Use name for a source-only rough cut OR file and savedRevision for a preserved multi-track ripple in a new project. Review before pr_apply.', obj({ revision, name, file, savedRevision:revision, ...detection }, ['revision'])))
    if (real) tools.push(tool('pr_export', 'Plan a new XML or H.264 output. Use pr_apply to export. The default range is the whole sequence.',
      obj({ revision, format, file, range: choice('entire','inOut') }, ['revision','file','format'])))
  }
  const ajv = new Ajv({ strict: true, ownProperties: true })
  const checks = new Map(tools.map(t => [t.name, ajv.compile(t.inputSchema)]))
  return {
    tools, operations: write ? available : [],
    validate(key, args) {
      const check = checks.get(key)
      ensure(check, 'UNAVAILABLE', 'Tool disabled or unknown. See pr_capabilities.')
      if ((key === 'pr_run' || key === 'pr_plan') && Array.isArray(args?.operations)) {
        ensure(args.operations.length <= maxOperations, 'INVALID_ARGUMENT',
          'Received ' + args.operations.length + ' operations. Maximum ' + maxOperations + '. Split the batch and refresh revision after each commit.',
          { field:'operations.length', operationCount:args.operations.length, maxOperations })
      }
      if (!check(args)) {
        if (key === 'pr_plan' && Array.isArray(args?.operations)) {
          for (const [i, action] of args.operations.entries()) {
            const spec = available.find(schema => schema.properties.op.const === action?.op)
            ensure(spec, 'INVALID_ARGUMENT', 'Unknown or disabled operation at index ' + i + '.')
            const single = ajv.compile(spec)
            ensure(single(action), 'INVALID_ARGUMENT', 'Operation ' + i + ': ' + ajv.errorsText(single.errors))
          }
        }
        const errors = check.errors
        const detail = errors.find(e => e.keyword !== 'const' && e.keyword !== 'required') || errors[0]
        ensure(false, 'INVALID_ARGUMENT', detail.instancePath + ' ' + detail.message + '. See pr_help.')
      }
    }
  }
}
