import { randomUUID } from 'node:crypto'
import { ensure } from './errors.mjs'

// Premiere also serializes nested project-view objects with colliding numeric
// IDs. Only the outer, single-tab object table owns timeline references.
const objects = /^\t<(\w+) ObjectU?ID="([^"]+)"[^>]*>[\s\S]*?<\/\1>/gm
const objectRef = /\bObjectRef="(\d+)"/g
const privateChildren = {
  VideoClipTrackItem:['VideoComponentChain','SubClip'],
  AudioClipTrackItem:['AudioComponentChain','SubClip'],
  SubClip:['VideoClip','AudioClip','TranscriptClip'],
  CaptionDataClipTrackItem:['DataComponentChain','SubClip','Block'],
  TranscriptClip:['DataMediaSource'],
  SecondaryContent:['AudioMediaSource'],
  VideoClip:['Markers','VideoMediaSource'], AudioClip:['Markers','AudioMediaSource','SecondaryContent'],
  VideoComponentChain:['VideoFilterComponent'], AudioComponentChain:['AudioFilterComponent'],
  VideoFilterComponent:['VideoComponentParam','PointComponentParam','ArbVideoComponentParam'],
  AudioFilterComponent:['AudioComponentParam']
}
const shared = new Set(['Markers','AudioMediaSource','VideoMediaSource','DataMediaSource'])

export function numberField(body,key) {
  const matches = [...body.matchAll(new RegExp('<'+key+'>(\\d+)</'+key+'>','g'))]
  const n = Number(matches[0]?.[1])
  ensure(matches.length===1 && Number.isSafeInteger(n),'FORMAT','Missing or ambiguous '+key)
  return n
}
export function setNumber(body,key,value) {
  const old = numberField(body,key)
  ensure(Number.isSafeInteger(value) && value>=0,'TIME','Invalid '+key)
  return body.replace('<'+key+'>'+old+'</'+key+'>','<'+key+'>'+value+'</'+key+'>')
}
export function ref(body,key) {
  const matches=[...body.matchAll(new RegExp('<'+key+' ObjectRef="(\\d+)"/?>','g'))]
  ensure(matches.length===1,'FORMAT','Expected a single '+key+' reference.')
  return matches[0][1]
}
export function replaceList(body,outer,inner,ids) {
  const tag=new RegExp('<'+outer+' Version="1">[\\s\\S]*?</'+outer+'>','g')
  const old=[...body.matchAll(tag)]
  ensure(old.length===1,'FORMAT','Expected one '+outer+' container.')
  const list=ids.map((id,i)=>'<'+inner+' Index="'+i+'" ObjectRef="'+id+'"/>').join('\n')
  return body.replace(tag,ids.length?'<'+outer+' Version="1">\n'+list+'\n</'+outer+'>':'')
}

export function objectTable(xml) {
  const source=new Map(), written=new Map(), added=new Map(), incoming=new Map()
  let max=0, growth=0, lastNode=0
  for(const [body,tag,id] of xml.matchAll(objects)) {
    ensure(!source.has(id),'FORMAT','Duplicate top-level object ID.')
    if(/^\d+$/.test(id)) max=Math.max(max,+id)
    if(['VideoClipTrackItem','AudioClipTrackItem','MasterClip'].includes(tag)) {
      for(const [,node] of body.matchAll(/<ID>(\d+)<\/ID>/g)) lastNode=Math.max(lastNode,Number(node))
    }
    source.set(id,{body,tag})
    if(tag!=='Project') for(const [,child] of body.matchAll(objectRef)) {
      incoming.set(child,(incoming.get(child)||0)+1)
    }
  }
  ensure(max>0 && max<1e8 && (xml.match(/^\t<\w+ ObjectU?ID=/gm)||[]).length===source.size,
    'FORMAT','Unexpected Premiere object table.')
  const get=(id,tag)=>{
    const n=source.get(id)
    ensure(n && (!tag||n.tag===tag),'FORMAT','Missing or unexpected '+(tag||'object')+' '+id)
    return n.body
  }
  const project=get('1','Project')
  let next=numberField(project,'NextID')
  ensure(next>lastNode && next<2147000000,'FORMAT','Invalid project node counter.')
  const fresh=()=>{
    ensure(max<1e8 && added.size<50000,'SIZE','Too many cloned project objects.')
    return String(++max)
  }
  const put=(id,body)=>{
    ensure((source.has(id)||+id<=max) && !written.has(id) && !added.has(id),'CONFLICT','Repeated object edit '+id)
    if(source.has(id)) written.set(id,body)
    else {
      growth+=Buffer.byteLength(body)
      ensure(growth<=32*1024*1024,'SIZE','Timeline edits would grow the project by over 32 MiB.')
      added.set(id,body)
    }
  }
  function copy(id, transform, depth=0) {
    const tag=source.get(id)?.tag
    ensure(tag && depth<=5 && !shared.has(tag),'FORMAT','Unsupported component tree.')
    const newId=fresh()
    let raw=get(id).replace(' ObjectID="'+id+'"',' ObjectID="'+newId+'"')
    // Source and marker references are immutable. Effects, channels, clip and
    // subclip objects must be independent for future edits in Premiere.
    raw=raw.replace(objectRef,(whole,child)=>{
      const type=source.get(child)?.tag
      ensure(privateChildren[tag]?.includes(type),'FORMAT','Unsupported '+tag+' reference to '+type)
      if(shared.has(type)) return whole
      return 'ObjectRef="'+copy(child,transform,depth+1)+'"'
    })
    raw=raw.replace(/<(\w+) Encoding="base64" BinaryHash="([a-f0-9-]+)">[A-Za-z0-9+/=\s]*<\/\1>/gi,
      '<$1 Encoding="base64" BinaryHash="$2"/>')
    raw=raw.replace(/<(ClipID|ID)>[0-9a-f-]{36}<\/\1>/gi,(_,k)=>'<'+k+'>'+randomUUID()+'</'+k+'>')
    if(depth===0 && tag!=='CaptionDataClipTrackItem') raw=setNumber(raw,'ID',next++)
    put(newId,transform(id,raw))
    return newId
  }
  const unique=id=>ensure(incoming.get(id)===1,'FORMAT','Shared mutable timeline object '+id)
  function finish() {
    put('1',setNumber(project,'NextID',next))
    const out=xml.replace(objects,(original,tag,id)=>written.get(id)||original)
    return out.replace(/<\/PremiereData>\s*$/,()=>[...added.values()].join('\n')+'\n</PremiereData>\n')
  }
  return { source, get, put, fresh, copy, unique, finish }
}
