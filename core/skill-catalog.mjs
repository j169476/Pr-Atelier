// Only local, reviewed data. IDs are lookup keys, never filenames or commands.
export const tasks = {
  inspect: [], project: ['project'], media: ['media'], timeline: ['timeline'],
  effects: ['effects'], motion: ['motion','effects'], transitions: ['transitions'],
  captions: ['captions'], audio: ['audio'], speech: ['speech'], export: ['export'],
  verify: ['verify'], recovery: ['recovery'], 'talking-head': ['timeline','speech','captions'],
  lesson: ['speech','captions']
}
export const foundation = [...new Set(['workbench', ...Object.values(tasks).flat()])].map(id => 'pr-' + id)

// Evidence counts independent acceptance runs, not individual captions or unit tests.
const sync = { repeats: 1, subjects: 1, limitsRecorded: true, record: 'docs/ACCEPTANCE.md#v040' }
const voice = { repeats: 2, subjects: 1, limitsRecorded: true, record: 'docs/ACCEPTANCE.md#v030' }
const workflow = { repeats: 2, subjects: 1, limitsRecorded: true, record: 'docs/ACCEPTANCE.md#v050' }
const timeline = { repeats: 1, subjects: 1, limitsRecorded: true, record: 'docs/ACCEPTANCE.md#v060' }
const finishing = { repeats: 2, subjects: 1, limitsRecorded: true, record: 'docs/ACCEPTANCE.md#v080' }
export const techniques = [
  { id:'checkpoint-recovery',tasks:['recovery'],skills:['recovery','verify'],tools:['pr_history','pr_run','pr_verify'],
    ops:['snapshot','restoreCheckpoint'],checks:['restore'],
    evidence:{repeats:1,subjects:1,limitsRecorded:true,record:'docs/ACCEPTANCE.md#v070'},
    steps:['Find a saved checkpoint with pr_history. Check its source and ID.',
      'Restore to a new sibling file. Verify the project, sequence and job result.'] },
  { id:'native-timeline',tasks:['timeline'],skills:['timeline','verify'],tools:['pr_timeline'],ops:['timelineEdit'],checks:['saved','timeline'],evidence:timeline,
    steps:['Back up and save the working sequence. Check native links and locks with pr_timeline. Use original frames for the entire plan.',
      'Review affected tracks. Verify edit boundaries, links, captions, effects and volume samples in the new project.'] },
  { id:'speech-ripple',tasks:['speech','talking-head'],skills:['timeline','speech','verify'],tools:['pr_timeline','pr_speech_cut'],
    ops:['timelineEdit'],checks:['saved','timeline','asr','tenMinutes'],evidence:timeline,
    steps:['Check the saved mix and track locks. Call pr_speech_cut with file and savedRevision. Omit name.',
      'Review each omission against all tracks. After applying inspect caption wording and the mix at every join.'] },
  { id:'speech-cleanup', tasks:['speech','talking-head'], skills:['timeline','speech'],
    tools:['pr_speech_cut'], ops:['speechCut'], checks:['asr','paired','tenMinutes'], evidence:sync,
    steps:['Use pr_speech_cut on the full source sequence. Review cuts, frame-aligned parts and intentional repetitions.',
      'After approval apply once. Confirm the new sequence duration and A/V order. Effects, mix and captions stay on the source.'] },
  { id:'word-highlight', tasks:['captions','talking-head'], skills:['captions'],
    tools:['pr_caption_track'], ops:['karaoke'], checks:['saved'], evidence:sync,
    steps:['Use reviewed cues and optional word times for the current edit. For new timings transcribe again after cuts.',
      'Plan karaoke alone with a fresh sibling file. Check timing copy, visible track, color runs and sampled frames.'] },
  { id:'transcribe-captions', tasks:['speech','captions','lesson'], skills:['speech','captions'],
    tools:['pr_transcribe','pr_captions'], ops:['captions'], checks:['asr','tenMinutes'], evidence:voice,
    steps:['Transcribe the active revision, review text and absolute sequence seconds, then plan captions alone with a new SRT.',
      'Check the new track against the saved project using pr_captions after saving the working copy.'] },
  { id:'frame-assembly', tasks:['timeline'], skills:['timeline'], tools:[], ops:['assembly'], checks:['paired'],evidence:workflow,
    steps:['Use integer frames in the current assembly. Keep the half-open end exclusive. Review source ranges and the new total.',
      'Apply assembly alone. Verify each cut in the new raw-source sequence. The original edit stays intact.'] },
  { id:'motion-path', tasks:['motion'], skills:['motion','effects'],
    tools:['pr_effects','pr_curve'], ops:['keyframes','editSaved'], checks:['saved'], evidence:sync,
    steps:['Check normal-speed Motion Position keys in a saved working copy. Bind savedRevision and effectRevision.',
      'Use two normalized absolute controls between adjacent keys in editSaved.paths. Sample endpoints and interior frames after opening the sibling.'] },
  { id:'cut-transition', tasks:['transitions'], skills:['transitions'],
    tools:['pr_catalog'], ops:['transition'], checks:['qe'],
    steps:['Resolve the localized transition and inspect adjoining handles. Use the left clip, cut edge and duration in frames.',
      'Check actual transition bounds before moving to another cut.'] },
  { id:'timeline-preview', tasks:['verify'], skills:['verify'], tools:['pr_preview'],ops:[],checks:['preview'], evidence:workflow,
    steps:['Check a current timeline revision. Sample one frame before and after each relevant edit point and subtitle boundary.',
      'Use the original clip timing to compare source frames when needed. Report missing or unconfirmed samples.'] },
  { id:'dialogue-ducking', tasks:['audio'], skills:['audio'],tools:['pr_effects'],ops:['audioLevel'],checks:['native24'],
    steps:['Read the static stereo Volume component of the music clip. Review absolute dialogue spans and choose attenuation and ramp times.',
      'Inspect the generated audioLevel keys. Verify samples before, during and after speech and listen to the rendered mix.'] },
  { id:'basic-color', tasks:['effects'], skills:['effects'],tools:['pr_effects'],ops:['lumetri'],checks:['native24'],
    steps:['Select a video clip. Use lumetri with absolute settings. It adds Lumetri if absent. Specify component for multiple instances.',
      'Inspect the native values compiled for lumetri. Compare the same frames before and after the adjustment.'] },
  { id:'auto-mix',tasks:['audio'],skills:['audio'],tools:['pr_run','pr_quality'],ops:['normalizeAudio','autoDuck'],
    checks:['native24','panel04'],evidence:finishing,
    steps:['Use normalizeAudio on a voice clip. Check limitedBy and estimatedLUFS.',
      'Use autoDuck on music with a separate dialogue track. Listen through the ramps. Measure the rendered mix with pr_quality.'] },
  { id:'shot-match',tasks:['effects'],skills:['effects'],tools:['pr_run'],ops:['matchColor'],
    checks:['native24','panel04'],evidence:finishing,
    steps:['Select the target and pass referenceClipId. Source samples drive four absolute Lumetri controls.',
      'Check skin tones, contrast and color across the cut.'] },
  { id:'lut-overlay',tasks:['effects'],skills:['effects'],tools:['pr_run'],ops:['applyLut'],
    checks:['panel04'],evidence:finishing,
    steps:['Choose a 3D .cube and a fresh MP4 name. Allow a free upper video track.',
      'Check the silent render against the original clip. It covers underlying effects and titles.'] },
  { id:'delivery-check', tasks:['verify','media'], skills:['verify','media'],
    tools:['pr_media','pr_quality'], ops:[], checks:['file'],evidence:workflow,
    steps:['Select the exported media file. Compare streams, duration and frame rate with the intended delivery.',
      'When an aligned reference mix is available, pass audioReference with file and cut times to pr_quality. Review the fixed delay, coverage and channel differences.',
      'Review the pr_quality intervals. Inspect flagged frames and listen before classifying anomalies as faults.'] }
]
export const styles = [
  { id:'talking-head', version:1, task:'talking-head', techniques:['speech-cleanup','word-highlight'],
    instructions:'Review pauses and retakes first. Reinspect the new cut, transcribe it with words enabled and correct the transcript before highlighting.', evidence:sync },
  { id:'captioned-lesson', version:1, task:'lesson', techniques:['transcribe-captions'],
    instructions:'Preserve explanations and intentional pauses. Review technical terms before creating a plain editable subtitle track.', evidence:voice }
]
export const presets = [
  { id:'gold-captions', version:1, style:'talking-head', host:'24.5', panel:'0.3.0', fps:25, width:1280, height:720,
    defaults:{ karaoke:{ mode:'progressive', maxChars:18, activeColor:'#FFCA4A', baseColor:'#FCFAF4',
      style:{ fontSize:56, stroke:{enabled:true,color:'#0A1730',width:3},
        background:{enabled:true,color:'#2E4168',opacity:94,padding:16,radius:52},
        shadow:{enabled:true,color:'#050B1B',opacity:76,angle:138,distance:5,size:2,blur:5} } } } },
  { id:'mandarin-lesson', version:1, style:'captioned-lesson', host:'24.5', panel:'0.3.0', fps:25,
    defaults:{ pr_transcribe:{ language:'zh', script:'simplified' } } }
]
