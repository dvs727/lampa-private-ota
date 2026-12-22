/* GPL-2.0-or-later. Single decoder instance, bounded input cache and cooperative packet loop. */
'use strict';
if(typeof createPrivateFFmpeg !== 'function')importScripts('range-reader.js', 'vendor/private-ffmpeg.js');
var engine = null, reader = null, active = false, paused = false, wanted = 0;
var timer = null, configured = false, frames = 0, audioSamples = 0, started = 0, lookAhead=1, workMs=0, ioMs=0, statsAt=0;
var videoCopyMs=0,audioCopyMs=0,audioBlock=null,audioUsed=0,audioPTS=0,decoderLog=[];
function flushAudio(){
    if(!audioUsed)return;
    var copy=audioUsed===audioBlock.length?audioBlock:audioBlock.slice(0,audioUsed);
    postMessage({type:'audio',data:copy.buffer,pts:audioPTS},[copy.buffer]);
    audioBlock=null;audioUsed=0;
}
function appendAudio(samples,pts){
    var before=performance.now(),offset=0;
    audioSamples+=samples.length/2;
    if(audioUsed && Math.abs(pts-(audioPTS+audioUsed/96000))>2/48000)flushAudio();
    while(offset<samples.length){
        if(!audioBlock){audioBlock=new Float32Array(12288);audioPTS=pts+offset/96000;}
        var count=Math.min(samples.length-offset,audioBlock.length-audioUsed);
        audioBlock.set(samples.subarray(offset,offset+count),audioUsed);
        audioUsed+=count;offset+=count;
        if(audioUsed===audioBlock.length)flushAudio();
    }
    audioCopyMs+=performance.now()-before;
}
function statsObject(){
    var detail=JSON.parse(engine.UTF8ToString(engine._private_perf()));
    detail.type='stats';detail.frames=frames;detail.workMs=workMs;detail.ioMs=ioMs;
    detail.position=engine._private_clock();detail.bytes=reader?reader.bytesRead:0;
    detail.videoCopyMs=videoCopyMs;detail.audioCopyMs=audioCopyMs;
    if(reader){
        detail.rangeRequests=reader.requests;detail.syncRequests=reader.syncRequests;
        detail.prefetchRequests=reader.prefetchRequests;detail.prefetchErrors=reader.prefetchErrors;
        detail.prefetchAborts=reader.prefetchAborts;detail.prefetchMs=reader.prefetchMs;
        detail.cachedBytes=reader.cachedBytes;detail.aheadBytes=reader.aheadBytes();
        detail.peakCachedBytes=reader.peakCachedBytes;
    }
    return detail;
}
function stats(){postMessage(statsObject());}
function safeError(value) {
    return String(value || 'Decoder failure').replace(/https?:\/\/[^\s"']+/g, '[URL]').slice(0, 400);
}
function postError(value) {
    active=false;clearTimeout(timer);if(reader)reader.cancelPrefetch();
    var detail=null;
    try{if(configured && engine)detail=statsObject();}catch(ignore){}
    postMessage({type:'error',message:safeError(value),stats:detail,decoderLog:decoderLog.slice()});
}
function check(value) {
    if (value < 0) throw new Error(engine.UTF8ToString(engine._private_error()));
    return value;
}
function stringArgument(text) {
    var size = engine.lengthBytesUTF8(text) + 1, ptr = engine._malloc(size);
    engine.stringToUTF8(text, ptr, size); return ptr;
}
function runLoop() {
    if (!active || !configured) return;
    if(paused){timer=setTimeout(runLoop,25);return;}
    // Keep a bounded compressed-data reserve even when decoded frames are
    // already far enough ahead of the playback clock.
    if(reader)reader.pump();
    if(engine._private_clock()>wanted+lookAhead || (reader && reader.waitForPrefetch())){
        if(Date.now()-statsAt>1000){statsAt=Date.now();stats();}
        timer=setTimeout(runLoop,15);return;
    }
    var before=performance.now(),measured=false;
    try {
        var result=1, packets=0;
        // Bound each slice by elapsed work, rather than a fixed four packets
        // followed by a timer delay on every slice.
        do {
            result=check(engine._private_step(1));packets++;
            if(reader && result){reader.prefetchEnabled=true;reader.pump();}
        } while(result && packets<32 && performance.now()-before<18 &&
                engine._private_clock()<=wanted+lookAhead && !(reader && reader.waitForPrefetch()));
        if(!result)flushAudio();
        workMs+=performance.now()-before;measured=true;
        if(!result || Date.now()-statsAt>1000){statsAt=Date.now();stats();}
        if (!result) {
            active = false;if(reader)reader.cancelPrefetch();
            postMessage({type:'end', frames:frames, audioSamples:audioSamples, wallSeconds:(Date.now()-started)/1000});
            return;
        }
        timer = setTimeout(runLoop, 0);
    } catch (e) {if(!measured)workMs+=performance.now()-before;postError(e.message);}
}
function rangeRequest(config,start,end,async){
    var xhr=new XMLHttpRequest();
    xhr.open('GET',config.url,async);xhr.responseType='arraybuffer';
    try{xhr.timeout=25000;}catch(ignore){}
    xhr.setRequestHeader('Range','bytes='+start+'-'+end);
    Object.keys(config.headers || {}).forEach(function(key){xhr.setRequestHeader(key,config.headers[key]);});
    return xhr;
}
function validateRange(xhr,config,start,end){
    if(xhr.status!==206)throw new Error('Source HTTP '+xhr.status+'; byte-range response required');
    var range=xhr.getResponseHeader('Content-Range');
    if(range){
        var match=/^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(range);
        if(!match || Number(match[1])!==start || Number(match[2])!==end || Number(match[3])!==config.size)
            throw new Error('HTTP Range returned the wrong byte offsets or file size');
    }
    if(!xhr.response || xhr.response.byteLength!==end-start+1)
        throw new Error('HTTP Range returned an unexpected number of bytes');
    return new Uint8Array(xhr.response);
}
function fetchRange(config,start,end){
    var xhr=rangeRequest(config,start,end,false),before=performance.now();
    try{xhr.send();}finally{ioMs+=performance.now()-before;}
    return validateRange(xhr,config,start,end);
}
function prefetchRange(config,start,end,complete){
    var xhr=rangeRequest(config,start,end,true),settled=false;
    function done(error,bytes){
        if(settled)return;settled=true;complete(error,bytes);
    }
    xhr.onload=function(){try{done(null,validateRange(xhr,config,start,end));}catch(e){done(e);}};
    xhr.onerror=xhr.ontimeout=function(){done(new Error('Read-ahead request failed'));};
    xhr.onabort=function(){done(new Error('Read-ahead cancelled'));};
    xhr.send();
    return function(){settled=true;try{xhr.abort();}catch(ignore){}};
}
function init(config) {
    createPrivateFFmpeg({
        wasmBinary:config.wasmBinary?new Uint8Array(config.wasmBinary):undefined,
        locateFile:function(file){return config.wasmBinary?file:new URL('vendor/' + file, self.location.href).href;},
        print:function(){}, printErr:function(line){
            decoderLog.push(safeError(line));if(decoderLog.length>6)decoderLog.shift();
        }, noInitialRun:true
    }).then(function (module) {
        engine = module; frames = audioSamples = 0;
        engine.onAudio = appendAudio;
        engine.onFrame = function (y, u, v, ys, us, vs, width, height, pts, matrix, fullRange) {
            var before=performance.now();
            var bytes = new Uint8Array(width * height * 3 / 2), heap = engine.HEAPU8;
            function plane(ptr,stride,w,h,offset) {
                if(stride===w){bytes.set(heap.subarray(ptr,ptr+w*h),offset);return;}
                for(var row=0;row<h;row++)bytes.set(heap.subarray(ptr+row*stride,ptr+row*stride+w),offset+row*w);
            }
            plane(y,ys,width,height,0);
            plane(u,us,width/2,height/2,width*height);
            plane(v,vs,width/2,height/2,width*height*1.25);
            frames++;
            postMessage({type:'frame', data:bytes.buffer, width:width, height:height, pts:pts,matrix:matrix,fullRange:fullRange}, [bytes.buffer]);
            videoCopyMs+=performance.now()-before;
        };
        engine.onMux = function (bytes) {
            var copy = new Uint8Array(bytes); postMessage({type:'mux', data:copy.buffer}, [copy.buffer]);
        };
        engine.onMuxBase = function (seconds) { postMessage({type:'muxbase', seconds:seconds}); };
        if (config.bytes) engine.FS.writeFile('/input.media', new Uint8Array(config.bytes));
        else {
            reader = new PrivateRangeReader(config.size, function (start,end) {return fetchRange(config,start,end);},{
                blockSize:524288,maxBlocks:32,aheadBlocks:24,batchBlocks:4,
                asyncFetch:function(start,end,done){return prefetchRange(config,start,end,done);}
            });
            reader.install(engine.FS, '/input.media');
        }
        var name = stringArgument('/input.media');
        try { check(engine._private_open(name)); } finally { engine._free(name); }
        var info = JSON.parse(engine.UTF8ToString(engine._private_probe()));
        postMessage({type:'probe', info:info});
    }).catch(function(e){postError(e.message);});
}
self.onmessage = function(event) {
    var msg = event.data || {};
    try {
        if (msg.type === 'init') init(msg);
        else if (msg.type === 'configure') {
            wanted = Number(msg.position || 0);
            lookAhead=Number(msg.lookAhead || 1);
            if (wanted > 0) check(engine._private_seek(wanted));
            check(engine._private_config(msg.hybrid ? 1 : 0, msg.audio === undefined ? 0 : msg.audio));
            workMs=ioMs=videoCopyMs=audioCopyMs=0;statsAt=Date.now();
            configured = active = true; paused = false; started=Date.now(); runLoop();
        }
        else if (msg.type === 'clock') { wanted=Number(msg.time || 0); paused=Boolean(msg.paused);if(paused && reader)reader.cancelPrefetch(); }
        else if (msg.type === 'stop') { active=false; clearTimeout(timer);if(reader)reader.cancelPrefetch(); if(engine) engine._private_close(); close(); }
    } catch(e) { postError(e.message); }
};
