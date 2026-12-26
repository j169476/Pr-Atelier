// ES3. Premiere does not guarantee a global JSON implementation in ExtendScript.
var prAtelier = (function () {
    var previous = null;
    var TPS = 254016000000;

    function quote(str) {
        return '"' + str.replace(/["\\\x00-\x1f\u2028\u2029]/g, function (c) {
            return '\\u' + ('0000' + c.charCodeAt(0).toString(16)).slice(-4);
        }) + '"';
    }

    function json(v) {
        if (v === null || v === undefined) return 'null';
        if (typeof v === 'string') return quote(v);
        if (typeof v === 'number') return isFinite(v) ? String(v) : 'null';
        if (typeof v === 'boolean') return v ? 'true' : 'false';
        var values = [], i;
        if (v instanceof Array) {
            for (i = 0; i < v.length; i++) values.push(json(v[i]));
            return '[' + values.join(',') + ']';
        }
        for (i in v) if (v.hasOwnProperty(i)) values.push(quote(i) + ':' + json(v[i]));
        return '{' + values.join(',') + '}';
    }

    function check(ok, reason) {
        if (!ok) throw new Error(reason);
    }

    function time(seconds) {
        var t = new Time();
        t.seconds = seconds;
        return t;
    }

    function notExists(path) {
        check(!new File(path).exists, 'Output already exists');
    }

    function walk(parent, items, findId) {
        var n = parent.children.numItems, item, id, bin, child, i, kind;
        for (i = 0; i < n; i++) {
            item = parent.children[i];
            id = String(item.nodeId);
            if (id === findId) return item;
            bin = item.type === ProjectItemType.BIN;
            if (items) {
                kind = bin ? 'bin' : (item.isSequence() ? 'sequence' : 'media');
                items.push({id: id, name: String(item.name), kind: kind,
                    parentId: parent.type === ProjectItemType.ROOT ? null : String(parent.nodeId),
                    offline: kind === 'media' && !!item.isOffline()});
                check(items.length <= 5000, 'Project has more than 5000 items');
            }
            if (bin) {
                child = walk(item, items, findId);
                if (child) return child;
            }
        }
        return null;
    }

    function find(id) {
        var item = walk(app.project.rootItem, null, id);
        check(item, 'Missing project item ' + id);
        return item;
    }

    function readTracks(seq, tracks, kind) {
        var all = kind === 'video' ? seq.videoTracks : seq.audioTracks;
        var track, clip, data, i, j;
        for (i = 0; i < all.numTracks; i++) {
            track = all[i];
            data = {kind: kind, index: i, name: String(track.name), muted: !!track.isMuted(),
                transitions: transitions(track), clips: []};
            tracks.push(data);
            for (j = 0; j < track.clips.numItems; j++) {
                clip = track.clips[j];
                data.clips.push({id: String(clip.nodeId), name: String(clip.name), componentCount: clip.components ? clip.components.numItems : 0,
                    itemId: clip.projectItem ? String(clip.projectItem.nodeId) : null,
                    start: clip.start.seconds, end: clip.end.seconds,
                    sourceIn: clip.inPoint.seconds, sourceOut: clip.outPoint.seconds,
                    speed: clip.getSpeed(), reversed: !!clip.isSpeedReversed(), disabled: !!clip.disabled,
                    selected: !!clip.isSelected()});
            }
        }
    }

    function projectsOpen() {
        try {
            var n = app.projects.numProjects;
            if (typeof n === 'number' && n >= 0 && n === Math.floor(n)) return n;
        } catch (_) {}
        return null;
    }

    function sameDocument(p, file, id) {
        return p && p.path && p.documentID && String(p.documentID) === id &&
            new File(p.path).fsName === new File(file).fsName;
    }

    function singleProject(file, id) {
        check(projectsOpen() === 1 && sameDocument(app.projects[0], file, id) &&
            sameDocument(app.project, file, id), 'Expected just the requested project');
    }

    function nativeProject(req) {
        var f = new File(req.file), p, v;
        check(/\.prproj$/i.test(f.fsName), 'Invalid project file');
        if (req.command === 'create') {
            check(projectsOpen() === 0 && !app.isDocumentOpen(), 'Close other projects first');
            notExists(f.fsName);
            check(app.newProject(f.fsName), 'Cannot create project');
            p = app.project;
            check(p && p.documentID, 'Missing new project');
            singleProject(f.fsName, String(p.documentID));
        } else {
            singleProject(f.fsName, req.projectId);
            check(f.exists, 'Project is missing');
            if (req.command === 'quit') {
                // Keep Premiere's own save prompt for edits outside the structural revision.
                app.quit();
                return {quitting: true};
            }
            check(req.command === 'save', 'Invalid project command');
            v = app.project.save();
            check(v === 0 || v === true, 'Save failed');
            singleProject(f.fsName, req.projectId);
        }
        check(new File(f.fsName).exists, 'Expected a saved project');
        return {state: snapshot()};
    }

    function snapshot() {
        var state = {version: String(app.version), projectCount: projectsOpen(), project: null, items: [], sequences: [], active: null};
        // On the 24.5 welcome screen app.project is a native placeholder whose path getter throws.
        if (state.projectCount === 0) return state;
        var p = app.project, i, seq, a, m, markers;
        if (!p || !p.path) return state;
        state.project = {id: String(p.documentID), name: String(p.name), path: String(p.path)};
        walk(p.rootItem, state.items, null);
        for (i = 0; i < p.sequences.numSequences; i++) {
            seq = p.sequences[i];
            state.sequences.push({id: String(seq.sequenceID), name: String(seq.name)});
        }
        seq = p.activeSequence;
        if (!seq) return state;
        a = {id: String(seq.sequenceID), name: String(seq.name), width: seq.frameSizeHorizontal,
            height: seq.frameSizeVertical, ticksPerFrame: String(seq.timebase),
            end: Number(seq.end) / TPS, playhead: seq.getPlayerPosition().seconds,
            inPoint: Number(seq.getInPoint()) < 0 ? null : Number(seq.getInPoint()),
            outPoint: Number(seq.getOutPoint()) < 0 ? null : Number(seq.getOutPoint()),
            tracks: [], markers: []};
        state.active = a;
        readTracks(seq, a.tracks, 'video');
        readTracks(seq, a.tracks, 'audio');
        markers = seq.markers;
        m = markers.getFirstMarker();
        while (m) {
            a.markers.push({name: String(m.name), comments: String(m.comments), at: m.start.seconds, end: m.end.seconds});
            m = markers.getNextMarker(m);
        }
        return state;
    }

    function byClip(seq, id) {
        var tracks, clips, k, i, j;
        for (k = 0; k < 2; k++) {
            tracks = k ? seq.audioTracks : seq.videoTracks;
            for (i = 0; i < tracks.numTracks; i++) {
                clips = tracks[i].clips;
                for (j = 0; j < clips.numItems; j++) {
                    if (String(clips[j].nodeId) === id) return clips[j];
                }
            }
        }
        throw new Error('Missing track item ' + id);
    }


    // Read detailed parameter streams on demand. A full project scan stays lightweight.
    var pendingEffects = null;
    function valueOfParam(v) {
        if (typeof v === 'boolean') return v;
        if (typeof v === 'number' && isFinite(v)) return v;
        if (v && typeof v === 'object' && v.length === 2 &&
            typeof v[0] === 'number' && typeof v[1] === 'number') return [v[0], v[1]];
        return null;
    }

    function readParam(prop, index, clip, sample) {
        var d = {index: index, name: String(prop.displayName), value: null, animated: false,
            keyframable: false, keys: []}, k, keys, value;
        try {
            d.keyframable = !!prop.areKeyframesSupported();
            d.animated = d.keyframable && !!prop.isTimeVarying();
            if (d.animated) {
                keys = prop.getKeys();
                if (keys) {
                    for (k = 0; k < keys.length && k < 500; k++) {
                        value = valueOfParam(prop.getValueAtKey(keys[k]));
                        d.keys.push({at: keys[k].seconds - clip.inPoint.seconds, value: value});
                    }
                    if (keys.length > 500) d.truncated = true;
                }
                d.value = valueOfParam(prop.getValueAtTime(time(clip.inPoint.seconds + sample)));
            } else {
                d.value = valueOfParam(prop.getValue());
            }
        } catch (ignore) { d.unsupported = true; }
        return d;
    }

    function effects(s, clipId, sample) {
        var clip = byClip(s, clipId), components = clip.components;
        var list = [], component, part, i, j;
        for (i = 0; i < components.numItems; i++) {
            component = components[i];
            part = {index: i, name: String(component.displayName),
                matchName: String(component.matchName), params: []};
            for (j = 0; j < component.properties.numItems; j++) {
                part.params.push(readParam(component.properties[j], j, clip, sample || 0));
            }
            list.push(part);
        }
        return {clipId: clipId, components: list};
    }

    function transitions(track) {
        var list = [], t, i;
        if (track.transitions) {
            for (i = 0; i < track.transitions.numItems; i++) {
                t = track.transitions[i];
                list.push({name: String(t.name), start: t.start.seconds, end: t.end.seconds});
            }
        }
        return list;
    }

    function catalog(kind) {
        app.enableQE();
        var p = qe.project, names, list = [], i;
        switch (kind) {
        case 'videoEffect': names = p.getVideoEffectList(); break;
        case 'videoTransition': names = p.getVideoTransitionList(); break;
        case 'audioTransition': names = p.getAudioTransitionList(); break;
        default: throw new Error('Unknown catalog');
        }
        for (i = 0; names && i < names.length; i++) list.push(String(names[i]));
        return {names: list};
    }

    function qeItem(s, op, clip) {
        app.enableQE();
        var active = qe.project.getActiveSequence(), track, i, item, result = null;
        check(active && String(active.name) === String(s.name), 'QE active sequence mismatch');
        track = op.kind === 'audio' ? active.getAudioTrackAt(op.track) : active.getVideoTrackAt(op.track);
        check(track, 'Missing QE track');
        // The QE track includes empty spans and transitions. Clip ordinal is unsafe here.
        for (i = 0; i < track.numItems; i++) {
            item = track.getItemAt(i);
            if (!item || item.type !== 'Clip') continue;
            if (String(item.start.ticks) === String(clip.start.ticks) && String(item.end.ticks) === String(clip.end.ticks)) {
                check(!result, 'Ambiguous QE clip');
                result = item;
            }
        }
        check(result, 'Cannot match QE clip by in/out ticks');
        return result;
    }

    function addNative(s, op) {
        var clip = byClip(s, op.clipId), item = qeItem(s, op, clip), effect, tr, duration, t;
        if (op.op === 'addEffect') {
            effect = qe.project.getVideoEffectByName(op.name);
            check(effect, 'Missing video effect');
            item.addVideoEffect(effect);
        } else {
            tr = op.kind === 'audio' ? qe.project.getAudioTransitionByName(op.name) :
                qe.project.getVideoTransitionByName(op.name);
            check(tr, 'Missing transition');
            t = time(op.frames * Number(s.timebase) / TPS);
            duration = t.getFormatted(s.getSettings().videoFrameRate, s.videoDisplayFormat);
            item.addTransition(tr, op.edge === 'start', duration, '00:00:00:00',
                op.edge === 'cut' ? 0.5 : (op.edge === 'end' ? 1 : 0), op.edge !== 'cut', true);
        }
    }

    function nativeKey(prop, seconds) {
        var list = prop.getKeys(), i;
        for (i = 0; list && i < list.length; i++) {
            if (Math.abs(list[i].seconds - seconds) < 0.000001) return list[i];
        }
        return null;
    }

    function writeParameter(s, op) {
        var clip = byClip(s, op.clipId);
        var prop = clip.components[op.component].properties[op.param], k, pt, seconds, t, existing, interp;
        if (op.op === 'setParam') {
            if (prop.areKeyframesSupported() && prop.isTimeVarying()) {
                check(op.clearAnimation || !prop.getKeys().length, 'Existing keys would be lost');
                prop.setTimeVarying(false);
            }
            prop.setValue(op.value, 1);
            return;
        }
        check(prop.areKeyframesSupported(), 'Parameter does not support animation');
        if (!prop.isTimeVarying()) prop.setTimeVarying(true);
        for (k = 0; k < op.keys.length; k++) {
            pt = op.keys[k];
            seconds = clip.inPoint.seconds + pt.at;
            existing = nativeKey(prop, seconds);
            if (op.mode === 'remove') {
                check(existing, 'No key at this time');
                prop.removeKey(existing);
            } else {
                t = existing || time(seconds);
                if (!existing) prop.addKey(t);
                prop.setValueAtKey(t, pt.value, 1);
                if (pt.interpolation) {
                    interp = pt.interpolation === 'hold' ? 4 : (pt.interpolation === 'bezier' ? 5 : 0);
                    prop.setInterpolationTypeAtKey(t, interp, true);
                }
            }
        }
    }

    function addCaptions(p, s, op) {
        var target = new File(op.path).fsName, i, item, matches;
        matches = p.rootItem.findItemsMatchingMediaPath(target, 1);
        if (!matches || matches.length === 0) {
            check(p.importFiles([target], true, p.rootItem, false), 'SRT import failed');
            matches = p.rootItem.findItemsMatchingMediaPath(target, 1);
        }
        if (matches && matches.length) item = matches[0];
        if (!item) {
            for (i = p.rootItem.children.numItems - 1; i >= 0; i--) {
                item = p.rootItem.children[i];
                if (item.type !== ProjectItemType.BIN && item.getMediaPath() &&
                    new File(item.getMediaPath()).fsName === target) break;
                item = null;
            }
        }
        check(item, 'Cannot resolve imported SRT');
        check(s.createCaptionTrack(item, op.offset, Sequence.CAPTION_FORMAT_SUBTITLE), 'Caption track creation failed');
        return {itemId: String(item.nodeId), name: String(item.name), offset: op.offset};
    }

    function transport(op) {
        var p = app.project, s = p && p.activeSequence;
        check(s && String(p.path) === op.projectPath && String(s.sequenceID) === op.sequenceId, 'Active sequence changed');
        app.enableQE();
        var active = qe.project.getActiveSequence(), player = active && active.player;
        check(player && String(active.name) === String(s.name), 'Program monitor unavailable');
        if (op.op === 'pause') player.stop();
        else player.play(1);
        return {completed: 1, state: snapshot(), receipt: {op: op.op, sequenceId: op.sequenceId}};
    }

    function selectItems(s, op) {
        var chosen = {}, pending = [], i, k, t, j, tracks, clips, c, wanted;
        for (i = 0; i < op.clipIds.length; i++) chosen['$' + op.clipIds[i]] = true;
        for (k = 0; k < 2; k++) {
            tracks = k ? s.audioTracks : s.videoTracks;
            for (t = 0; t < tracks.numTracks; t++) {
                clips = tracks[t].clips;
                for (j = 0; j < clips.numItems; j++) {
                    c = clips[j];
                    wanted = !!chosen['$' + String(c.nodeId)];
                    if ((wanted || !op.add) && wanted !== !!c.isSelected()) pending.push({clip:c, value:wanted});
                }
            }
        }
        for (i = 0; i < pending.length; i++) pending[i].clip.setSelected(pending[i].value ? 1 : 0, i === pending.length - 1 ? 1 : 0);
    }

    function importItems(p, op) {
        var bin = op.binId ? find(op.binId) : p.rootItem;
        var seen = {}, rows = [], i, item, path;
        for (i = 0; i < bin.children.numItems; i++) seen['id' + bin.children[i].nodeId] = true;
        check(p.importFiles(op.paths, true, bin, false), 'Import failed');
        for (i = 0; i < bin.children.numItems; i++) {
            item = bin.children[i];
            if (seen['id' + item.nodeId] || item.type === ProjectItemType.BIN) continue;
            path = '';
            try { path = String(item.getMediaPath() || ''); } catch (ignore) {}
            rows.push({id: String(item.nodeId), path: path});
        }
        return rows;
    }

    function apply(op) {
        var p = app.project, s = p && p.activeSequence, i, it, v, c, track, list = [];
        if (op.output) notExists(op.output);
        switch (op.op) {
        case 'addEffect':
        case 'transition':
            addNative(s, op);
            break;
        case 'setParam':
        case 'keyframes':
            writeParameter(s, op);
            break;
        case 'captions':
            return addCaptions(p, s, op);
        case 'newProject':
            check(projectsOpen() === 0 && !app.isDocumentOpen(), 'Close the current project first');
            check(app.newProject(op.output), 'Cannot create project');
            break;
        case 'copy':
            p.saveAs(op.output);
            check(new File(op.output).exists, 'Save As failed');
            break;
        case 'openRevision':
            it = new File(op.path);
            check(it.exists && /\.prproj$/i.test(it.name), 'Missing project revision');
            app.openDocument(it.fsName, true, true, true, true);
            p = app.project;
            check(p && new File(p.path).fsName === it.fsName, 'Edited revision did not open');
            if (!p.activeSequence || String(p.activeSequence.sequenceID) !== op.sequenceId) p.openSequence(op.sequenceId);
            check(p.activeSequence && String(p.activeSequence.sequenceID) === op.sequenceId, 'Activate the revised sequence');
            break;
        case 'save':
            v = p.save();
            check((v === 0 || v === true) && new File(p.path).exists, 'Save failed');
            break;
        case 'bin':
            check((op.binId ? find(op.binId) : p.rootItem).createBin(op.name), 'Cannot create bin');
            break;
        case 'import':
            return importItems(p, op);
        case 'subclip':
            it = find(op.itemId);
            check(it.createSubClip(op.name, time(op.start).ticks, time(op.end).ticks, 1, 1, 1), 'Subclip creation failed');
            break;
        case 'sequence':
            for (i = 0; i < op.itemIds.length; i++) list.push(find(op.itemIds[i]));
            v = p.createNewSequenceFromClips(op.name, list, p.rootItem);
            check(v, 'Sequence creation failed');
            if (!p.activeSequence || p.activeSequence.sequenceID !== v.sequenceID) p.openSequence(v.sequenceID);
            break;
        case 'renameSequence':
            for (i = 0; i < p.sequences.numSequences; i++) {
                v = p.sequences[i];
                if (String(v.sequenceID) === op.sequenceId) {
                    v.name = op.name;
                    return;
                }
            }
            throw new Error('Missing sequence');
        case 'openSequence':
            p.openSequence(op.sequenceId);
            check(p.activeSequence && String(p.activeSequence.sequenceID) === op.sequenceId, 'Cannot activate sequence');
            break;
        case 'insert':
            it = find(op.itemId);
            check(s.insertClip(it, time(op.at), op.videoTrack, op.audioTrack), 'Insert failed');
            break;
        case 'marker':
            v = s.markers.createMarker(op.at);
            check(v, 'Cannot add marker');
            v.name = op.name;
            if (op.comments) v.comments = op.comments;
            if (op.end !== undefined) v.end = op.end;
            break;
        case 'range':
            s.setInPoint(op.start);
            s.setOutPoint(op.end);
            break;
        case 'seek':
            check(s.setPlayerPosition(time(op.at).ticks), 'Seek failed');
            break;
        case 'step':
            check(s.setPlayerPosition(String(op.frame * Number(s.timebase))), 'Frame step failed');
            break;
        case 'select':
            selectItems(s, op);
            break;
        case 'placeGrade':
            track = s.videoTracks[op.track];
            check(track && !track.isMuted() && (!track.isLocked || !track.isLocked()), 'Choose an unlocked, visible target track');
            for (i = 0; i < track.clips.numItems; i++) {
                c = track.clips[i];
                check(c.end.seconds <= op.at + 0.000001 || c.start.seconds >= op.end - 0.000001, 'Target range is occupied');
            }
            it = find(op.itemId);
            check(Math.abs((it.getOutPoint(1).seconds - it.getInPoint(1).seconds) - (op.end-op.at)) < 0.00001, 'Rendered duration mismatch');
            track.overwriteClip(it, time(op.at).ticks);
            break;
        case 'mute':
            track = (op.kind === 'video' ? s.videoTracks : s.audioTracks)[op.track];
            track.setMute(op.muted ? 1 : 0);
            check(!!track.isMuted() === op.muted, 'Mute failed');
            break;
        case 'renameClip':
            c = byClip(s, op.clipId);
            c.name = op.name;
            check(String(c.name) === op.name, 'Rename failed');
            break;
        case 'enableClip':
            c = byClip(s, op.clipId);
            c.disabled = !op.enabled;
            check(!!c.disabled !== op.enabled, 'Cannot change clip state');
            break;
        case 'trimEnd':
            c = byClip(s, op.clipId);
            check(c.start.seconds < op.end && op.end < c.end.seconds, 'Invalid end');
            v = c.inPoint.seconds + op.end - c.start.seconds;
            c.outPoint = time(v);
            c.end = time(op.end);
            check(Math.abs(c.end.seconds - op.end) < Number(s.timebase) / TPS + 0.000001 &&
                Math.abs(c.outPoint.seconds - v) < Number(s.timebase) / TPS + 0.000001, 'Trim failed');
            break;
        case 'removeClip':
            c = byClip(s, op.clipId);
            c.remove(0, 1);
            break;
        case 'exportXML':
            check(s.exportAsFinalCutProXML(op.output) !== false, 'XML export failed');
            break;
        case 'exportMedia':
            check(s.exportAsMediaDirect(op.output, op.preset, op.range === 'inOut' ? 1 : 0) !== false, 'Media export failed');
            break;
        default:
            throw new Error('Unsupported operation');
        }
    }

    function frame(req) {
        var seq = app.project.activeSequence, t = time(req.at), tc, active;
        notExists(req.output);
        app.enableQE();
        active = qe.project.getActiveSequence();
        check(active, 'QE is unavailable');
        t.seconds += Number(seq.zeroPoint || 0) / TPS;
        tc = t.getFormatted(seq.getSettings().videoFrameRate, seq.videoDisplayFormat);
        active.exportFramePNG(tc, req.output);
        return json({timecode: tc});
    }

    return function (req) {
        var done = 0, raw, result, streams, receipt, imports;
        try {
            if (req.action === 'catalog') return json(catalog(req.kind));
            if (req.action === 'transport') return json(transport(req.command));
            raw = json(snapshot());
            if (req.action === 'inspect') {
                pendingEffects = null;
                previous = raw;
                return raw;
            }
            if (raw !== previous) return json({error: {code: 'STALE', message: 'Project changed during dispatch'}});
            if (req.action === 'mediaPath') {
                result = byClip(app.project.activeSequence, req.clipId).projectItem.getMediaPath();
                check(result, 'Clip has no direct source media');
                return json({path: String(result)});
            }
            if (req.action === 'effects') {
                streams = effects(app.project.activeSequence, req.clipId, 0);
                pendingEffects = json(streams);
                result = {effects: streams};
                if (req.at !== undefined) result.sample = effects(app.project.activeSequence, req.clipId, req.at);
                return json(result);
            }
            previous = null;
            if (req.action === 'lifecycle') return json(nativeProject(req));
            if (req.action === 'frame') return frame(req);
            check(req.action === 'execute', 'Invalid action');
            if (req.effectClipId && json(effects(app.project.activeSequence, req.effectClipId, 0)) !== pendingEffects) {
                return json({error: {code: 'STALE', message: 'Effects changed during dispatch'}});
            }
            for (; done < req.operations.length; done++) {
                receipt = apply(req.operations[done]);
                if (req.operations[done].op === 'import') {
                    if (!imports) imports = {};
                    imports[String(done)] = receipt;
                    receipt = null;
                }
            }
            result = {completed: done, state: snapshot()};
            if (imports) result.imports = imports;
            if (receipt) result.receipt = receipt;
            if (req.effectClipId) result.effects = effects(app.project.activeSequence, req.effectClipId, 0);
            return json(result);
        } catch (e) {
            return json({error: {code: 'PREMIERE', message: String(e) + ' [line ' + e.line + ']', completed: done}});
        }
    };
}());
