/* GPL-2.0-or-later. Built-in integration, initialized before third-party extensions. */
(function(root){
    'use strict';
    root.LampaPrivateInit=function(){
        if(root.LampaPrivateInstalled)return;root.LampaPrivateInstalled=true;
        var L=root.Lampa, current=null, monitor=null;
        function toast(s){L.Noty.show(s);}
        function clone(data){var result={};Object.keys(data || {}).forEach(function(k){result[k]=data[k];});return result;}
        function stopMonitor(){clearInterval(monitor);monitor=null;}
        function replay(software,reason){
            if(!current || current.fallback)return;
            var attempt=current,next=clone(current.original),video;
            try{video=L.PlayerVideo.video();}catch(ignore){}
            var position=Number(video && video.currentTime);
            if(!isFinite(position) || position<0)position=Number(next.timeline && next.timeline.time) || 0;
            next.private_resume=position;next.private_recoveries=(current.recoveries || 0)+1;
            next.timeline=clone(next.timeline);next.timeline.time=position;
            var duration=Number(video && video.duration);
            if(duration>0){next.timeline.duration=duration;next.timeline.percent=position/duration*100;}
            next.transcoding=true;next.launch_player='inner';
            if(software){next.private_software=true;next.url='lpcodec:'+next.url;next.ffprobe=null;delete next.quality;}
            delete next.url_reserve;delete next.error;
            current.fallback=true;stopMonitor();
            root.LampaPrivateLastReport={version:'0.1.5',stage:'recovering',mode:software?'native → private':'native restart',position:position,recoveries:next.private_recoveries,message:reason};
            toast(software?'Переключение на собственный движок…':'Восстановление воспроизведения…');
            setTimeout(function(){
                if(current!==attempt || !L.Player.opened())return;
                L.PlayerVideo.destroy(true);L.Player.play(next);
            },0);
        }
        function watchNative(){
            if(!current || current.fallback || !L.Player.opened())return;
            var video;
            try{video=L.PlayerVideo.video();}catch(ignore){return;}
            if(!video || video.privatePlayer)return;
            var time=Number(video.currentTime),now=Date.now();
            if(!isFinite(time))return;
            if(document.hidden || video.paused || video.ended){current.progressAt=now;current.lastTime=time;return;}
            if(Math.abs(time-current.lastTime)>.05){current.moved=true;current.progressAt=now;current.lastTime=time;return;}
            // Do not mistake initial torrent preload or a resume dialog for a stalled movie.
            if(!current.moved || now-current.progressAt<25000)return;
            if(current.recoveries>=2){
                current.fallback=true;stopMonitor();
                L.PlayerVideo.listener.send('error',{fatal:true,error:'Не удалось восстановить воспроизведение после двух попыток. Выберите другой источник.'});
                return;
            }
            replay(current.recoveries>0 && L.Storage.field('private_media_engine')==='auto','Воспроизведение остановилось и не возобновилось.');
        }
        function rawSource(url){
            return /^https?:\/\//i.test(url) &&
                ((/\/stream(?:\/|\?)/i.test(url) && /[?&]link=[a-f0-9]{40}/i.test(url)) || /\/play\/[a-f0-9]{40}\/\d+/i.test(url));
        }
        function sizeHint(data,raw){
            // The upstream torrent-file element carries id, hash and length in bytes.
            // Never reuse a size belonging to a different file or torrent.
            try{
                var url=new URL(raw), match=/\/play\/([a-f0-9]{40})\/(\d+)(?:\/|$)/i.exec(url.pathname);
                var hash=url.searchParams.get('link') || (match && match[1]);
                var id=url.searchParams.get('index');
                if(id===null && match)id=match[2];
                if(!hash || id===null || !/^\d+$/.test(id))return 0;
                if(String(data.torrent_hash || '').toLowerCase()!==hash.toLowerCase() || data.id===null || typeof data.id==='undefined' || Number(data.id)!==Number(id))return 0;
                var size=Number(data.length);
                return Number.isSafeInteger(size) && size>0?size:0;
            }catch(ignore){return 0;}
        }
        function auth(url){
            var headers={};
            try{
                var server=new URL(L.Torserver.url()),target=new URL(url);
                if(server.origin===target.origin && L.Storage.field('torrserver_auth'))
                    headers.Authorization='Basic '+btoa(unescape(encodeURIComponent(L.Storage.value('torrserver_login','')+':'+L.Storage.value('torrserver_password',''))));
            }catch(ignore){}
            return headers;
        }
        if(!L.Storage.get('private_first_setup',false)){

            L.Storage.set('torrserver_preload',true);L.Storage.set('torrserver_gts',false);
            L.Storage.set('player',root.webapis && webapis.avplay?'tizen':'inner');
            L.Storage.set('player_torrent','inner');L.Storage.set('private_first_setup',true);
        }
        if(!L.Storage.get('private_network_v2',false)){
            // Restore Lampa's original preload default once for older Private installations.
            L.Storage.set('torrserver_preload',true);
            L.Storage.set('private_network_v2',true);
        }
        L.SettingsApi.addParam({component:'player',param:{name:'private_media_engine',type:'select',values:{auto:'Авто: ТВ → свой движок',native:'Только декодер телевизора',custom:'Свой движок FFmpeg'},default:'auto'},field:{name:'Lampa Private: движок',description:'Обработка на телевизоре, без сохранения фильма на сервере. Для FHD выбирайте источники до 1080p.'}});
        L.SettingsApi.addParam({component:'player',param:{name:'private_demo',type:'button'},field:{name:'Lampa Private: тест декодера',description:'Встроенный ролик MPEG-4 + AC-3. Не требует TorrServer.'},onRender:function(item){
            item.on('hover:enter',function(){
                root.LampaPrivatePlayer.demoBytes().then(function(bytes){
                    L.Player.play({url:'lpcodec:http://fixture.invalid/demo',private_fixture:bytes,private_software:true,transcoding:true,launch_player:'inner',card:{title:'Тест декодера',type:'movie'},title:'Тест собственного декодера: изображение и тон 440 Гц'});
                }).catch(function(e){toast(e.message);});
            });
        }});
        L.SettingsApi.addParam({component:'player',param:{name:'private_diagnostics',type:'button'},field:{name:'Lampa Private: диагностика',description:'Последний режим, кодеки и скорость. Ссылки и реквизиты не сохраняются.'},onRender:function(item){
            item.on('hover:enter',function(){
                var report=root.LampaPrivateLastReport || L.Storage.get('private_last_report',{});
                var controller=L.Controller.enabled().name;
                var summary='';
                if(report.stats){
                    var st=report.stats;
                    summary='Скорость обработки: '+Number(st.decodeSpeed || 0).toFixed(2)+'×\n'+
                        'Скорость с учётом ожиданий: '+Number(st.wallSpeed || 0).toFixed(2)+'×\n'+
                        'Кадры без преобразования: '+(st.directFrames || 0)+' / '+(st.frames || 0)+'\n'+
                        'Остановки на буферизацию: '+(st.rebuffers || 0)+'\n'+
                        'Ошибочные пакеты: видео '+(st.videoErrors || 0)+', звук '+(st.audioErrors || 0)+'\n'+
                        'Запас входных данных: '+((st.aheadBytes || 0)/1048576).toFixed(2)+' МиБ; фоновых запросов: '+(st.prefetchRequests || 0)+'\n'+
                        'HTTP: обязательных '+(st.syncRequests || 0)+', фоновых ошибок '+(st.prefetchErrors || 0)+', отмен '+(st.prefetchAborts || 0)+'\n'+
                        'Видео: '+Math.round(st.videoMs || 0)+' мс; звук: '+Math.round(st.audioMs || 0)+' мс; сеть: '+Math.round(st.ioMs || 0)+' мс\n\n';
                }
                var content=$('<pre style="white-space:pre-wrap;font-size:20px;line-height:1.5"></pre>').text(summary+JSON.stringify(report,null,2));
                L.Modal.open({title:'Lampa Private 0.1.5',html:content,size:'large',onBack:function(){L.Modal.close();L.Controller.toggle(controller);}});
            });
        }});
        L.PlayerVideo.registerTube({
            verify:function(src){return /^lpcodec:/.test(String(src));},
            create:function(callback){
                var data=L.Player.playdata(),raw=String(data && data.url || '').replace(/^lpcodec:/,'');
                var p=new root.LampaPrivatePlayer.Player({headers:auth(raw),sizeHint:sizeHint(data,raw),fixtureBytes:data.private_fixture,recoveries:data.private_recoveries});callback(p.node);return $(p.node);
            }
        });
        L.Player.listener.follow('create',function(e){
            var data=e.data;if(!data)return;
            stopMonitor();current=null;
            if(data.private_software){data.transcoding=true;return;}
            if(!rawSource(String(data.url || ''))) {current=null;return;}
            data.url=String(data.url).replace(/([?&])(?:preload|stat|m3u)(?:=[^&]*)?(?=&|$)/g,'$1play');
            current={original:clone(data),fallback:false,recoveries:Number(data.private_recoveries) || 0,progressAt:Date.now(),lastTime:0,moved:false};
            // These flags prevent old server-transcoding plugins from intercepting our raw source.
            data.transcoding=true;data.launch_player='inner';
            var mode=L.Storage.field('private_media_engine');
            if(mode==='custom'){
                data.private_software=true;data.url='lpcodec:'+data.url;data.ffprobe=null;delete data.quality;
                current.fallback=true;
            }
            else monitor=setInterval(watchNative,1000);
        });
        L.PlayerVideo.listener.follow('error',function(e){
            if(!current || current.fallback || !e.fatal || L.Storage.field('private_media_engine')!=='auto')return;
            var message=String(e.error || '').toUpperCase();
            if(/TIMEOUT|LOADERROR|NETWORK|HTTP|MANIFEST|FRAGLOAD/.test(message))return;
            var media;
            try{media=L.PlayerVideo.video().error || {};}catch(ignore){media={};}
            if([3,4].indexOf(Number(media.code))<0 && !/NOT_SUPPORTED|DECODE|CODEC|FORMAT|FAILED TO INITIALIZE/.test(message))return;
            if(current.recoveries>=2)return;
            // This error is recoverable while the alternative player is being started.
            e.fatal=false;e.error='Переключение на собственный движок…';
            replay(true,'Ошибка декодера телевизора.');
        });
        L.Player.listener.follow('destroy',function(){current=null;stopMonitor();});
        toast('Lampa Private 0.1.5: собственные декодеры доступны в настройках плеера');
    };
})(window);
