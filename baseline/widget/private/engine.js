/* Lampa Private 0.1.5. GPL-2.0-or-later.
 * Own demux/audio decoder with either MSE video passthrough or software YUV video.
 */
(function (root) {
    'use strict';
    var sharedAudio = null, audioOwner = null;
    function audioContext() {
        if (!sharedAudio || sharedAudio.state === 'closed') {
            var Constructor = root.AudioContext || root.webkitAudioContext;
            if (!Constructor) throw new Error('Web Audio API is unavailable');
            sharedAudio = new Constructor();
        }
        return sharedAudio;
    }
    function unlock() {
        // Navigation keys must not resume scheduled sound while the movie is paused/buffering.
        if(audioOwner && (audioOwner.isPaused || audioOwner.buffering))return;
        try { var c=audioContext();if(c.state==='suspended')c.resume().catch(function(){}); } catch(ignore){}
    }
    document.addEventListener('keydown', unlock, true);
    document.addEventListener('pointerdown', unlock, true);
    function safe(value) { return String(value || '').replace(/https?:\/\/[^\s"']+/g, '[URL]').slice(0, 400); }
    function notify(s) { if(root.Lampa && Lampa.Noty)Lampa.Noty.show(s); }
    function event(node, name) { node.dispatchEvent(new Event(name)); }
    var bundlePromise=null;
    function bytesFromBase64(text) {
        var binary=atob(text),bytes=new Uint8Array(binary.length);
        for(var i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
        return bytes.buffer;
    }
    function loadBundle() {
        if(bundlePromise)return bundlePromise;
        bundlePromise=new Promise(function(resolve,reject){
            if(typeof WebAssembly!=='object' || typeof Worker!=='function'){
                reject(new Error('WebAssembly или Web Worker недоступен на этом телевизоре'));return;
            }
            var script=document.createElement('script'),timer;
            function done(err){
                clearTimeout(timer);script.onload=script.onerror=null;script.remove();
                var bundle=root.LampaPrivateWorkerBundle;
                if(err || !bundle || !bundle.source || !bundle.wasm)reject(err || new Error('Не удалось прочитать пакет декодера'));
                else resolve(bundle);
            }
            script.src='private/worker-bundle.js';
            script.onload=function(){done();};
            script.onerror=function(){done(new Error('Не удалось загрузить локальный пакет декодера'));};
            timer=setTimeout(function(){done(new Error('Истёк таймаут загрузки пакета декодера'));},20000);
            document.head.appendChild(script);
        }).catch(function(e){bundlePromise=null;throw e;});
        return bundlePromise;
    }
    function demoBytes(){return loadBundle().then(function(b){return bytesFromBase64(b.demo);});}
    function startWorker(bundle){
        var url=URL.createObjectURL(new Blob([bundle.source],{type:'application/javascript'}));
        try{return {worker:new Worker(url),url:url,wasmBytes:bytesFromBase64(bundle.wasm)};}
        catch(e){URL.revokeObjectURL(url);throw e;}
    }
    function source(raw, extraHeaders) {
        var url = new URL(raw), headers={};
        if(!/^https?:$/.test(url.protocol))throw new Error('Only HTTP sources are supported');
        Object.keys(extraHeaders || {}).forEach(function(k){headers[k]=extraHeaders[k];});
        if(url.username || url.password) {
            headers.Authorization='Basic '+btoa(unescape(encodeURIComponent(decodeURIComponent(url.username)+':'+decodeURIComponent(url.password))));
            url.username='';url.password='';
        }
        url.hash='';return {url:url.href,headers:headers};
    }
    function byteSize(value) {
        var n=Number(value);
        return Number.isSafeInteger(n) && n>0?n:0;
    }
    function sourceSize(config) {
        // A 206 response may hide Content-Range from JavaScript because of CORS.
        // Torrent list metadata already contains the exact length of the selected file.
        var known=byteSize(config.sizeHint);
        function checkAuth(r) {
            if(r.status===401 || r.status===403)throw new Error('Авторизация источника: HTTP '+r.status);
        }
        var headers={Range:'bytes=0-0'};
        Object.keys(config.headers).forEach(function(k){headers[k]=config.headers[k];});
        var options={headers:headers,credentials:'omit',cache:'no-store',signal:config.signal};
        return fetch(config.url,options).then(function(r){
            checkAuth(r);
            var range=r.headers.get('Content-Range') || '';
            var match=/^bytes\s+0-0\/(\d+)$/i.exec(range);
            if(r.body)r.body.cancel().catch(function(){});
            if(r.status!==206)throw new Error('Источник не поддерживает чтение по частям: HTTP '+r.status);
            if(range && !match)throw new Error('Источник вернул неверный диапазон байтов');
            var size=match?byteSize(match[1]):0;
            if(size && known && size!==known)throw new Error('Размер файла отличается от данных TorrServer');
            if(size || known)return size || known;
            // HEAD is optional: some HTTP streaming servers do not implement it.
            return fetch(config.url,{method:'HEAD',headers:config.headers,credentials:'omit',cache:'no-store',signal:config.signal}).then(function(h){
                checkAuth(h);
                var length=h.ok?byteSize(h.headers.get('Content-Length')):0;
                if(!length)throw new Error('Размер файла неизвестен: нет данных TorrServer или заголовка Content-Range');
                return length;
            });
        });
    }
    function reverse32(x) { var v=0;for(var i=0;i<32;i++){v=(v<<1)|(x&1);x>>>=1;}return v>>>0; }
    function codec(info) {
        var v=info.video, bytes=(v.extra || '').match(/../g) || [];
        bytes=bytes.map(function(b){return parseInt(b,16);});
        if(v.codec==='h264')return 'avc1.'+(bytes[0]===1 && bytes.length>=4 ? v.extra.slice(2,8) : '640029');
        if(v.codec==='hevc' && bytes[0]===1 && bytes.length>=13) {
            var profile=['','A','B','C'][bytes[1]>>6]+(bytes[1]&31);
            var compat=reverse32(((bytes[2]<<24)|(bytes[3]<<16)|(bytes[4]<<8)|bytes[5])>>>0).toString(16).toUpperCase();
            var parts=['hvc1',profile,compat,((bytes[1]&32)?'H':'L')+bytes[12]];
            var end=11;while(end>=6 && bytes[end]===0)end--;
            for(var i=6;i<=end;i++)parts.push(bytes[i].toString(16).toUpperCase());
            return parts.join('.');
        }
        return '';
    }
    function selectAudio(info) {
        var tracks=info.audio || [], preferred=tracks.filter(function(t){return /^(rus|ru)$/i.test(t.language);});
        if(!preferred.length)preferred=tracks;
        return preferred.filter(function(t){return t.default;})[0] || preferred[0] || null;
    }
    function panelUHD() {
        try {
            var info=root.webapis && root.webapis.productinfo;
            var check=info && (info.isUdPanelSupported || info.isUDPanelSupported);
            var value=check && check.call(info);
            return typeof value==='boolean'?value:null;
        } catch(ignore) { return null; }
    }
    function playbackPolicy(info,hardware,uhd) {
        var video=info.video,large=video.width>1920 || video.height>1080;
        if(large && uhd===false)return 'Этот телевизор поддерживает видео до 1080p. Выберите источник 1080p вместо '+video.width+'×'+video.height+'.';
        if(!hardware && large)return 'Для этого файла недоступно аппаратное видео. Программное преобразование '+video.width+'×'+video.height+' слишком тяжёлое для ТВ; выберите 1080p.';
        if(!hardware && [16,18].indexOf(video.transfer)>=0)return 'Для HDR нужен аппаратный декодер. Программное преобразование HDR в SDR не поддерживается; выберите SDR-версию.';
        return '';
    }
    function transientNetwork(message) {
        return /\bHTTP (?:408|429|5\d\d)\b|NetworkError|Failed to (?:fetch|load)|Read-ahead request failed|Источник не ответил/i.test(String(message));
    }
    function Renderer(canvas) {
        var gl=canvas.getContext('webgl',{alpha:false,antialias:false});
        if(!gl)throw new Error('WebGL is unavailable');
        function shader(kind,text){var s=gl.createShader(kind);gl.shaderSource(s,text);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw new Error('Video shader failed');return s;}
        var p=gl.createProgram();
        gl.attachShader(p,shader(gl.VERTEX_SHADER,'attribute vec2 p;varying vec2 uv;void main(){gl_Position=vec4(p,0.,1.);uv=(p+1.)*.5;uv.y=1.-uv.y;}'));
        gl.attachShader(p,shader(gl.FRAGMENT_SHADER,'precision mediump float;varying vec2 uv;uniform sampler2D y;uniform sampler2D u;uniform sampler2D v;uniform vec4 coeff;uniform vec3 levels;void main(){float Y=levels.y*(texture2D(y,uv).r-levels.x);float U=levels.z*(texture2D(u,uv).r-128./255.);float V=levels.z*(texture2D(v,uv).r-128./255.);gl_FragColor=vec4(Y+coeff.x*V,Y-coeff.y*U-coeff.z*V,Y+coeff.w*U,1.);}'));
        gl.linkProgram(p);if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw new Error('Video renderer failed');
        gl.useProgram(p);
        var buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),gl.STATIC_DRAW);
        var loc=gl.getAttribLocation(p,'p');gl.enableVertexAttribArray(loc);gl.vertexAttribPointer(loc,2,gl.FLOAT,false,0,0);
        var textures=[];['y','u','v'].forEach(function(name,index){
            var t=gl.createTexture();textures.push(t);gl.activeTexture(gl.TEXTURE0+index);gl.bindTexture(gl.TEXTURE_2D,t);
            gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
            gl.uniform1i(gl.getUniformLocation(p,name),index);
        });
        gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
        var coeff=gl.getUniformLocation(p,'coeff'),levels=gl.getUniformLocation(p,'levels');
        var lastW=0,lastH=0,lastMatrix=-1,lastRange=-1;
        var matrices={1:[1.5748,.187324,.468124,1.8556],5:[1.402,.344136,.714136,1.772],9:[1.4746,.164553,.571353,1.8814]};
        this.draw=function(frame){
            var w=frame.width,h=frame.height,bytes=new Uint8Array(frame.data),sizes=[w*h,w*h/4,w*h/4],offset=0;
            var resize=lastW!==w || lastH!==h;
            if(resize){canvas.width=w;canvas.height=h;gl.viewport(0,0,w,h);lastW=w;lastH=h;}
            var matrix=frame.matrix || 5,range=Number(!!frame.fullRange);
            if(lastMatrix!==matrix){gl.uniform4fv(coeff,matrices[matrix] || matrices[5]);lastMatrix=matrix;}
            if(lastRange!==range){gl.uniform3f(levels,range?0:16/255,range?1:255/219,range?1:255/224);lastRange=range;}
            for(var index=0;index<3;index++){
                var size=sizes[index],tw=index?w/2:w,th=index?h/2:h;
                gl.activeTexture(gl.TEXTURE0+index);gl.bindTexture(gl.TEXTURE_2D,textures[index]);
                if(resize)gl.texImage2D(gl.TEXTURE_2D,0,gl.LUMINANCE,tw,th,0,gl.LUMINANCE,gl.UNSIGNED_BYTE,null);
                gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,tw,th,gl.LUMINANCE,gl.UNSIGNED_BYTE,bytes.subarray(offset,offset+size));offset+=size;
            }
            gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
        };
        this.destroy=function(){textures.forEach(function(t){gl.deleteTexture(t);});gl.deleteBuffer(buffer);gl.deleteProgram(p);};
    }
    function Player(options) {
        var self=this;options=options || {};
        this.node=document.createElement('div');this.node.className='player-video__video private-player';
        this.node.style.cssText='position:absolute;left:0;top:0;width:100%;height:100%;background:#000;';
        this.canvas=document.createElement('canvas');this.picture=document.createElement('video');this.badge=document.createElement('div');
        this.canvas.style.cssText=this.picture.style.cssText='position:absolute;left:0;top:0;width:100%;height:100%;object-fit:contain;';
        this.picture.muted=true;this.picture.playsInline=true;
        this.badge.style.cssText='position:absolute;right:3%;top:5%;padding:8px 14px;background:rgba(0,0,0,.7);color:white;font:18px sans-serif;z-index:3;';
        this.node.appendChild(this.canvas);this.node.appendChild(this.picture);this.node.appendChild(this.badge);
        this.config=options;this.listeners=[];this.worker=null;this.sources=[];this.audioQueue=[];this.frames=[];this.muxQueue=[];
        this.position=0;this.length=0;this.width=0;this.height=0;this.isPaused=true;this.volumeValue=1;this.isMuted=false;
        this.clockStarted=false;this.buffering=true;this.ready=false;this.dead=false;this.generation=0;this.selectedAudio=null;this.forcedSoft=false;
        this.audioEnd=0;this.videoEnd=0;this.muxBase=0;this.eof=false;this.metadataSent=false;this.nodes=[];
        this.recoveries=Math.min(2,Math.max(0,Number(options.recoveries) || 0));this.recoveryLog=[];this.uhd=panelUHD();this.watchdogAt=Date.now();this.watchdogPosition=-1;
        this.picture.addEventListener('error',function(){
            if(self.dead || !self.worker || !self.hybrid)return;
            var e=self.picture.error || {};
            self.report('MSE',safe(e.message || e.code));
            self.softwareFallback('Аппаратный вывод этого потока недоступен.');
        });
        this.picture.addEventListener('waiting',function(){if(self.hybrid)self.setBuffering(true);});
        this.picture.addEventListener('canplay',function(){self.maybeStart();});
        this.clockTimer=setInterval(function(){self.tick();},100);
        this.raf=requestAnimationFrame(function draw(){if(self.dead)return;self.draw();self.raf=requestAnimationFrame(draw);});
        function property(name,get,set){Object.defineProperty(self.node,name,{configurable:true,get:get,set:set || function(){}});}
        property('src',function(){return self.raw || '';},function(value){self.raw=String(value || '').replace(/^lpcodec:/,'');self.node.setAttribute('src',String(value || ''));});
        property('currentTime',function(){return self.current();},function(value){if(self.raw)self.begin(Math.max(0,Number(value)||0));});
        property('duration',function(){return self.length;});property('paused',function(){return self.isPaused;});
        property('videoWidth',function(){return self.width;});property('videoHeight',function(){return self.height;});
        property('readyState',function(){return self.ready?3:0;});property('ended',function(){return self.didEnd || false;});
        property('volume',function(){return self.volumeValue;},function(value){self.volumeValue=Math.max(0,Math.min(1,Number(value)));self.updateGain();});
        property('muted',function(){return self.isMuted;},function(value){self.isMuted=Boolean(value);self.updateGain();});
        property('playbackRate',function(){return 1;},function(value){if(Number(value)!==1)notify('Свой движок: пока поддерживается скорость 1×');});
        property('buffered',function(){var end=self.bufferEnd();return {length:end>self.position?1:0,start:function(){return self.position;},end:function(){return end;}};});
        property('audioTracks',function(){return self.tracks || [];});property('textTracks',function(){return [];});
        this.node.canPlayType=function(){return '';};
        this.node.load=function(){if(self.raw)self.begin(0);};
        this.node.play=function(){self.isPaused=false;self.maybeStart();if(self.worker)self.worker.postMessage({type:'clock',time:self.current(),paused:false});return Promise.resolve();};
        this.node.pause=function(){self.isPaused=true;self.setBuffering(true);if(self.worker)self.worker.postMessage({type:'clock',time:self.current(),paused:true});return Promise.resolve();};
        this.node.destroy=function(){self.destroy();};
        this.node.privatePlayer=self;
    }
    Player.prototype.report=function(stage,message){
        var data={version:'0.1.5',stage:stage,message:safe(message),mode:this.hybrid?'demux + software audio + MSE':'software video + audio'};
        data.recoveries=this.recoveries;data.recoveryLog=this.recoveryLog.slice();data.uhdPanel=this.uhd;
        data.position=this.current();data.bufferSeconds=Math.max(0,this.bufferEnd()-data.position);
        if(this.probe)data.media={duration:this.probe.duration,video:Object.assign({},this.probe.video,{extra:undefined}),audio:this.probe.audio.map(function(t){return {codec:t.codec,channels:t.channels,language:t.language};})};
        if(this.stats)data.stats=Object.assign({},this.stats,{renderMs:this.renderMs,renderedFrames:this.renderedFrames,rebuffers:this.rebuffers});
        if(this.decoderLog && this.decoderLog.length)data.decoderLog=this.decoderLog;
        root.LampaPrivateLastReport=data;
        if(root.Lampa && Lampa.Storage && (stage!=='playing' || Date.now()-(this.persistedAt || 0)>=5000)){
            this.persistedAt=Date.now();Lampa.Storage.set('private_last_report',data);
        }
    };
    Player.prototype.fail=function(message){
        if(this.dead)return;
        this.report('error',message);this.badge.textContent=safe(message);this.generation++;clearTimeout(this.recoveryTimer);this.stopPipeline();
        this.node.error={code:3,message:safe(message)};event(this.node,'error');
    };
    Player.prototype.resumePosition=function(){
        var position=this.current();
        if(this.hybrid && this.clockStarted)position=Math.min(position,this.muxBase+this.picture.currentTime);
        return Math.max(this.position,position);
    };
    Player.prototype.recover=function(reason){
        if(this.dead)return;
        if(this.recoveries>=2){this.fail('Не удалось восстановить воспроизведение после двух попыток. '+reason);return;}
        var position=this.resumePosition(),self=this;
        this.recoveries++;this.recoveryLog.push({reason:safe(reason),position:position});
        this.report('recovering',reason);this.generation++;this.stopPipeline();
        this.position=position;this.clockStarted=false;
        this.badge.textContent='Восстановление воспроизведения…';
        clearTimeout(this.recoveryTimer);
        this.recoveryTimer=setTimeout(function(){if(!self.dead)self.begin(position);},500);
    };
    Player.prototype.softwareFallback=function(reason){
        var blocked=this.probe && playbackPolicy(this.probe,false,this.uhd);
        if(blocked){this.fail(blocked);return;}
        if(this.forcedSoft){this.fail(reason);return;}
        this.forcedSoft=true;this.recover(reason);
    };
    Player.prototype.current=function(){return this.clockStarted && this.context?Math.max(this.position,this.context.currentTime-this.base):this.position;};
    Player.prototype.updateGain=function(){if(this.gain)this.gain.gain.value=this.isMuted?0:this.volumeValue;};
    Player.prototype.stopPipeline=function(){
        if(audioOwner===this)audioOwner=null;
        clearTimeout(this.fetchTimer);
        if(this.fetchAbort){this.fetchAbort.abort();this.fetchAbort=null;}
        if(this.worker){this.worker.terminate();this.worker=null;}
        if(this.workerURL){URL.revokeObjectURL(this.workerURL);this.workerURL=null;}
        this.sources.forEach(function(s){try{s.stop();s.disconnect();}catch(ignore){}});this.sources=[];
        this.audioQueue=[];this.frames=[];this.muxQueue=[];
        if(this.context){try{this.context.suspend();}catch(ignore){}}
        if(this.gain){this.gain.disconnect();this.gain=null;}
        this.picture.pause();this.picture.removeAttribute('src');this.picture.load();
        if(this.objectURL){URL.revokeObjectURL(this.objectURL);this.objectURL=null;}
        this.sourceBuffer=null;this.mediaSource=null;
    };
    Player.prototype.begin=function(position){
        if(this.dead)return;
        clearTimeout(this.recoveryTimer);
        var self=this, generation=++this.generation;
        this.stopPipeline();this.position=position;this.clockStarted=false;this.buffering=true;this.ready=false;this.eof=false;this.didEnd=false;
        this.node.error=undefined;this.probe=null;this.watchdogAt=Date.now();this.watchdogPosition=-1;
        this.pipelineAt=Date.now();this.quotaRetries=0;
        this.audioEnd=this.videoEnd=position;this.muxBase=0;
        this.renderMs=0;this.renderedFrames=0;this.rebuffers=0;this.stats=null;this.decoderLog=null;this.slowNotified=false;
        this.badge.textContent='Свой движок: анализ файла…';event(this.node,'waiting');
        var config;
        try{config=source(this.raw,this.config.headers);config.sizeHint=this.config.sizeHint;this.context=audioContext();audioOwner=this;this.context.suspend().catch(function(){});this.gain=this.context.createGain();this.gain.connect(this.context.destination);this.updateGain();}
        catch(e){this.fail(e.message);return;}
        if(root.AbortController){this.fetchAbort=new AbortController();config.signal=this.fetchAbort.signal;this.fetchTimer=setTimeout(function(){if(generation===self.generation)self.recover('Источник не ответил за 60 секунд.');},60000);}
        (this.config.fixtureBytes?Promise.resolve(this.config.fixtureBytes.byteLength):sourceSize(config)).then(function(size){
            if(self.dead || generation!==self.generation)return;
            clearTimeout(self.fetchTimer);
            self.badge.textContent='Свой движок: загрузка WebAssembly…';
            self.report('loading-engine','');
            return loadBundle().then(function(bundle){
                if(self.dead || generation!==self.generation)return;
                var launch=startWorker(bundle);
                self.worker=launch.worker;self.workerURL=launch.url;
                self.worker.onerror=function(e){if(generation===self.generation)self.fail('Ошибка запуска WebAssembly: '+(e.message || 'Web Worker не запустился'));};
                self.worker.onmessage=function(e){if(!self.dead && generation===self.generation)self.message(e.data);};
                self.worker.postMessage({type:'init',url:config.url,headers:config.headers,size:size,bytes:self.config.fixtureBytes || null,wasmBinary:launch.wasmBytes},[launch.wasmBytes]);
            });
        }).catch(function(e){if(!self.dead && generation===self.generation && e.name!=='AbortError'){
            if(transientNetwork(e.message))self.recover(e.message);else self.fail(e.message);
        }});
    };
    Player.prototype.setupMux=function(){
        var self=this, generation=this.generation;
        this.picture.style.display='block';this.canvas.style.display='none';
        this.mediaSource=new MediaSource();this.objectURL=URL.createObjectURL(this.mediaSource);this.picture.src=this.objectURL;
        this.mediaSource.addEventListener('sourceopen',function(){
            if(self.dead || generation!==self.generation)return;
            try{
                self.sourceBuffer=self.mediaSource.addSourceBuffer(self.mime);
                self.sourceBuffer.addEventListener('updateend',function(){if(generation===self.generation){self.feedMux();self.maybeStart();}});
                self.sourceBuffer.addEventListener('error',function(){if(generation===self.generation)self.softwareFallback('Ошибка перепаковки для аппаратного декодера.');});
                self.feedMux();
            }catch(e){self.softwareFallback('Аппаратный вывод MSE недоступен: '+safe(e.message));}
        });
    };
    Player.prototype.feedMux=function(){
        var b=this.sourceBuffer;if(!b || b.updating || this.dead)return;
        try{
            var t=this.picture.currentTime;
            if(b.buffered.length && t>30 && b.buffered.start(0)<t-20){b.remove(b.buffered.start(0),t-15);return;}
            // Keep the fragment until the append succeeds (e.g. after quota eviction).
            if(this.muxQueue.length){b.appendBuffer(this.muxQueue[0]);this.muxQueue.shift();this.quotaRetries=0;return;}
            if(this.eof && this.mediaSource.readyState==='open')this.mediaSource.endOfStream();
        }catch(e){
            if(e.name==='QuotaExceededError' && (this.quotaRetries || 0)<2 && b.buffered.length && b.buffered.start(0)<t-5){
                this.quotaRetries=(this.quotaRetries || 0)+1;
                try{b.remove(b.buffered.start(0),t-5);return;}catch(ignore){}
            }
            this.softwareFallback('Буфер аппаратного декодера: '+safe(e.message));
        }
    };
    Player.prototype.message=function(msg){
        var self=this;
        if(msg.type==='probe'){
            this.probe=msg.info;this.length=msg.info.duration;this.width=msg.info.video.width;this.height=msg.info.video.height;
            var chosen=this.selectedAudio===null?selectAudio(msg.info):msg.info.audio[this.selectedAudio];
            this.selectedAudio=chosen?chosen.ordinal:0;this.hasAudio=msg.info.audio.length>0;
            var videoCodec=codec(msg.info);this.mime='video/mp4; codecs="'+videoCodec+'"';
            try{this.hybrid=!this.forcedSoft && !!videoCodec && !!root.MediaSource && MediaSource.isTypeSupported(this.mime);}
            catch(ignore){this.hybrid=false;}
            var blocked=playbackPolicy(msg.info,this.hybrid,this.uhd);
            if(blocked){this.fail(blocked);return;}
            this.tracks=(msg.info.audio || []).map(function(track){
                var item={index:track.ordinal,language:track.language,label:track.title || track.codec.toUpperCase(),extra:{fourCC:track.codec.toUpperCase(),channels:track.channels}};
                Object.defineProperty(item,'enabled',{get:function(){return self.selectedAudio===track.ordinal;},set:function(value){if(value && self.selectedAudio!==track.ordinal){self.selectedAudio=track.ordinal;self.begin(self.current());}}});return item;
            });
            if(this.hybrid)this.setupMux();
            else{
                this.picture.style.display='none';this.canvas.style.display='block';
                try{if(!this.renderer)this.renderer=new Renderer(this.canvas);}catch(e){this.fail(e.message);return;}
            }
            this.badge.textContent=this.hybrid?'Свой звук + аппаратное видео':'Свой декодер видео и звука';
            this.report('prepared','');
            var scale=Math.min(1,1920/this.width,1080/this.height),bytes=Math.floor(this.width*scale)*Math.floor(this.height*scale)*1.5;
            var ahead=this.hybrid?1.75:Math.min(2.5,Math.max(.12,33554432/(bytes*(msg.info.video.fps || 24))));
            this.startBuffer=Math.min(1.5,ahead*.60);
            this.resumeBuffer=Math.min(1.25,ahead*.55);
            this.lowBuffer=Math.min(.12,ahead*.2);
            this.worker.postMessage({type:'configure',hybrid:this.hybrid,audio:this.selectedAudio,position:this.position,lookAhead:ahead});
        }
        else if(msg.type==='frame'){
            this.frames.push(msg);this.videoEnd=Math.max(this.videoEnd,msg.pts+1/(this.probe.video.fps || 24));
            this.width=msg.width;this.height=msg.height;this.maybeStart();
        }
        else if(msg.type==='audio'){
            this.audioEnd=Math.max(this.audioEnd,msg.pts+msg.data.byteLength/8/48000);
            if(this.clockStarted)this.schedule(msg);else this.audioQueue.push(msg);
            this.maybeStart();
        }
        else if(msg.type==='mux'){this.muxQueue.push(msg.data);this.feedMux();}
        else if(msg.type==='muxbase'){this.muxBase=msg.seconds;}
        else if(msg.type==='end'){this.eof=true;this.feedMux();this.maybeStart();}
        else if(msg.type==='error'){
            this.decoderLog=(msg.decoderLog || []).map(safe);
            if(msg.stats){this.stats=msg.stats;var errorCost=(this.stats.workMs-this.stats.ioMs)/1000;this.stats.decodeSpeed=errorCost>0?(this.stats.position-this.position)/errorCost:0;}
            if(transientNetwork(msg.message))this.recover(msg.message);else this.fail(msg.message);
        }
        else if(msg.type==='stats'){
            this.stats=msg;
            var cost=(msg.workMs-msg.ioMs)/1000;
            var speed=cost>0?(msg.position-this.position)/cost:0;
            this.stats.decodeSpeed=speed;
            this.stats.wallSpeed=(msg.position-this.position)/Math.max(.001,(Date.now()-this.pipelineAt)/1000);
            this.report('playing','');
            if(!this.slowNotified && cost>4 && speed<.9){this.slowNotified=true;notify('Свой декодер не успевает: '+speed.toFixed(2)+'×. Результат сохранён в диагностике.');}
        }
    };
    Player.prototype.bufferEnd=function(){
        var video=this.videoEnd;
        if(this.hybrid){var b=this.picture.buffered;video=b.length?this.muxBase+b.end(b.length-1):this.position;}
        return this.hasAudio?Math.min(video,this.audioEnd):video;
    };
    Player.prototype.schedule=function(msg){
        var samples=new Float32Array(msg.data),frames=samples.length/2;
        var buffer=this.context.createBuffer(2,frames,48000),left=buffer.getChannelData(0),right=buffer.getChannelData(1);
        for(var i=0;i<frames;i++){left[i]=samples[i*2];right[i]=samples[i*2+1];}
        var node=this.context.createBufferSource(),self=this;node.buffer=buffer;node.connect(this.gain);this.sources.push(node);
        node.onended=function(){var index=self.sources.indexOf(node);if(index>=0)self.sources.splice(index,1);node.disconnect();};
        var when=this.base+msg.pts,late=this.context.currentTime-when;
        if(late>=frames/48000){node.disconnect();this.sources.splice(this.sources.indexOf(node),1);return;}
        if(late>0)node.start(this.context.currentTime,late);else node.start(when);
    };
    Player.prototype.setBuffering=function(value){
        if(this.buffering===value)return;
        this.buffering=value;
        if(value){if(this.context)this.context.suspend().catch(function(){});this.picture.pause();event(this.node,'waiting');}
        else if(!this.isPaused){this.context.resume().catch(function(){});if(this.hybrid)this.picture.play().catch(function(){});event(this.node,'playing');}
    };
    Player.prototype.maybeStart=function(){
        if(this.dead || !this.probe)return;
        var end=this.bufferEnd(),time=this.current(),videoReady=this.hybrid?this.picture.readyState>=2:this.frames.length>0;
        if(!videoReady)return;
        // Only resume after a useful reserve has accumulated. A sufficiently
        // short file can start immediately after EOF, even below the threshold.
        var need=this.clockStarted?this.resumeBuffer:this.startBuffer;
        if((!this.clockStarted || this.buffering) && end-time<need && !this.eof)return;
        if(!this.clockStarted){
            this.base=this.context.currentTime+.12-this.position;this.clockStarted=true;this.ready=true;
            this.audioQueue.forEach(this.schedule.bind(this));this.audioQueue=[];
            if(!this.metadataSent){this.metadataSent=true;event(this.node,'loadedmetadata');event(this.node,'loadeddata');}
            event(this.node,'canplay');
        }
        if(this.isPaused)return;
        var restarting=this.buffering;
        this.setBuffering(false);
        if(this.hybrid && restarting){
            var target=Math.max(0,this.current()-this.muxBase);
            if(Math.abs(this.picture.currentTime-target)>.15){try{this.picture.currentTime=target;}catch(ignore){}}
            this.picture.play().catch(function(){});
        }
    };
    Player.prototype.draw=function(){
        if(!this.clockStarted || this.hybrid || this.isPaused || this.buffering || !this.renderer)return;
        var time=this.current(),frame=null;
        while(this.frames.length && this.frames[0].pts<=time+.025)frame=this.frames.shift();
        if(frame){var before=performance.now();this.renderer.draw(frame);this.renderMs+=performance.now()-before;this.renderedFrames++;}
    };
    Player.prototype.tick=function(){
        if(this.dead || !this.worker)return;
        var time=this.current();
        this.worker.postMessage({type:'clock',time:time,paused:this.isPaused});
        if(this.clockStarted && !this.isPaused){
            if(!this.eof && !this.buffering && this.bufferEnd()-time<(this.lowBuffer || .045)){this.rebuffers++;this.setBuffering(true);}
            this.maybeStart();event(this.node,'timeupdate');event(this.node,'progress');
            if(this.eof && time>=this.bufferEnd()-.025 && !this.didEnd){this.didEnd=true;this.isPaused=true;this.setBuffering(true);this.report('ended','');event(this.node,'ended');}
        }
        this.watchdog();
    };
    Player.prototype.watchdog=function(){
        var now=Date.now();
        var position=this.hybrid?this.picture.currentTime:this.renderedFrames;
        if(this.dead || !this.worker || this.isPaused || this.didEnd || document.hidden ||
                (this.context && this.context.state==='suspended' && !this.buffering)){
            this.watchdogAt=now;this.watchdogPosition=position;return;
        }
        if(position!==this.watchdogPosition){this.watchdogAt=now;this.watchdogPosition=position;return;}
        if(now-this.watchdogAt>(this.ready?25000:60000))this.recover('Воспроизведение остановилось и не возобновилось.');
    };
    Player.prototype.destroy=function(){
        this.dead=true;this.generation++;clearTimeout(this.recoveryTimer);clearInterval(this.clockTimer);cancelAnimationFrame(this.raf);this.stopPipeline();
        if(this.renderer)this.renderer.destroy();
    };
    root.LampaPrivatePlayer={Player:Player,source:source,sourceSize:sourceSize,demoBytes:demoBytes,codec:codec,Renderer:Renderer,playbackPolicy:playbackPolicy,panelUHD:panelUHD};
})(window);
