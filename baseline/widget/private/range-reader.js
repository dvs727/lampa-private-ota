/* GPL-2.0-or-later. Bounded HTTP Range storage for FFmpeg's virtual filesystem.
 * Synchronous demand reads remain available; optional async read-ahead is
 * independent of the decoder clock and never expands beyond the cache budget.
 */
(function (root) {
    'use strict';
    function RangeReader(size, fetchBlock, options) {
        options = options || {};
        if (!(size > 0) || size > 9007199254740991) throw new Error('Invalid source size');
        this.size = size;
        this.fetchBlock = fetchBlock;
        this.blockSize = options.blockSize || 524288;
        this.maxBlocks = options.maxBlocks || 16;
        this.asyncFetch = options.asyncFetch || null;
        this.aheadBlocks = Math.min(Math.max(0,this.maxBlocks-2),options.aheadBlocks || 0);
        this.batchBlocks = Math.max(1,Math.min(this.aheadBlocks || 1,options.batchBlocks || 4));
        this.cache = {}; this.order = []; this.cursor=0;
        this.requests = 0; this.bytesRead = 0; this.hits = 0;
        this.syncRequests=0;this.prefetchRequests=0;this.prefetchErrors=0;this.prefetchAborts=0;
        this.prefetchMs=0;this.retryAfter=0;this.cachedBytes=0;this.peakCachedBytes=0;
        this.pending=null;this.prefetchEnabled=false;
    }
    RangeReader.prototype.remember = function(number,data) {
        var index=this.order.indexOf(number);
        if(index>=0){this.order.splice(index,1);this.cachedBytes-=this.cache[number].length;}
        else if(this.order.length>=this.maxBlocks){
            var evicted=this.order.shift();this.cachedBytes-=this.cache[evicted].length;delete this.cache[evicted];
        }
        this.cache[number]=data;this.order.push(number);this.cachedBytes+=data.length;
        this.peakCachedBytes=Math.max(this.peakCachedBytes,this.cachedBytes);
    };
    RangeReader.prototype.cancelPrefetch=function(){
        var pending=this.pending;if(!pending)return;
        this.pending=null;this.prefetchAborts++;
        if(pending.abort)pending.abort();
    };
    RangeReader.prototype.block = function (number) {
        var index = this.order.indexOf(number), data;
        if (index >= 0) {
            this.hits++; data = this.cache[number]; this.order.splice(index,1);this.order.push(number);
        } else {
            // A real demand (including a seek) always wins over a speculative
            // read. Never synchronously block on an async request in this worker.
            this.cancelPrefetch();
            var start = number * this.blockSize, end = Math.min(this.size, start + this.blockSize) - 1;
            data = this.fetchBlock(start, end);
            data = data instanceof Uint8Array ? data : new Uint8Array(data);
            if (data.length !== end - start + 1) throw new Error('HTTP Range returned an unexpected number of bytes');
            this.requests++; this.syncRequests++; this.bytesRead += data.length;
            this.remember(number,data);
        }
        return data;
    };
    RangeReader.prototype.read = function (target, offset, length, position) {
        if (position < 0 || !isFinite(position)) throw new Error('Invalid read position');
        // A nonsequential read invalidates the direction of speculative I/O.
        if(Math.abs(position-this.cursor)>this.blockSize*2)this.cancelPrefetch();
        length = Math.max(0, Math.min(length, this.size - position));
        var done = 0;
        while (done < length) {
            var number = Math.floor(position / this.blockSize), within = position % this.blockSize;
            var data = this.block(number), count = Math.min(data.length - within, length - done);
            target.set(data.subarray(within, within + count), offset + done);
            done += count; position += count;
        }
        if(done)this.cursor=position;
        return done;
    };
    RangeReader.prototype.aheadBytes=function(){
        var pos=this.cursor,number=Math.floor(pos/this.blockSize),end=pos;
        while(this.cache[number] && end<this.size){
            end=Math.min(this.size,number*this.blockSize+this.cache[number].length);number++;
        }
        return Math.max(0,end-pos);
    };
    RangeReader.prototype.waitForPrefetch=function(){
        if(!this.pending)return false;
        var ahead=this.aheadBytes(),missing=this.cursor+ahead;
        // Let FFmpeg drain its existing packet/AVIO buffers. Yield shortly
        // before the next missing range, so normal sequential playback does
        // not abort its own in-flight download.
        return ahead<32768 && missing>=this.pending.start && missing<=this.pending.end;
    };
    RangeReader.prototype.pump=function(){
        if(!this.prefetchEnabled || !this.asyncFetch || !this.aheadBlocks || this.pending || Date.now()<this.retryAfter)return;
        var ahead=this.aheadBytes(),target=this.aheadBlocks*this.blockSize;
        if(ahead>=target || this.cursor+ahead>=this.size)return;
        var first=Math.floor((this.cursor+ahead)/this.blockSize);
        // The first low-buffer request stays small; once there is a
        // reserve, coalesce four blocks to reduce HTTP request overhead.
        var count=Math.min(ahead<this.blockSize?1:this.batchBlocks,Math.max(1,Math.floor((target-ahead)/this.blockSize)));
        // Avoid re-downloading a discontinuous cached range.
        var n=1;while(n<count && !this.cache[first+n])n++;
        var start=first*this.blockSize,end=Math.min(this.size,(first+n)*this.blockSize)-1;
        if(start>end)return;
        var self=this,pending={start:start,end:end,abort:null,started:Date.now()};
        this.pending=pending;
        function complete(error,bytes){
            if(self.pending!==pending)return; // late completion after seek/stop
            self.pending=null;self.prefetchMs+=Date.now()-pending.started;
            if(error || !bytes || bytes.byteLength!==end-start+1){
                self.prefetchErrors++;self.retryAfter=Date.now()+1500;return;
            }
            var data=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);
            self.requests++;self.prefetchRequests++;self.bytesRead+=data.length;
            // Each batch is partitioned into the same cache blocks used by
            // synchronous reads. Own each block to keep actual resident
            // memory bounded even when only part of a batch remains cached.
            for(var off=0,number=first;off<data.length;off+=self.blockSize,number++)
                if(!self.cache[number])self.remember(number,data.slice(off,Math.min(data.length,off+self.blockSize)));
        }
        try{pending.abort=this.asyncFetch(start,end,complete);}
        catch(error){complete(error);}
    };
    RangeReader.prototype.install = function (FS, filename) {
        var reader = this;
        FS.writeFile(filename, new Uint8Array(0));
        var node = FS.analyzePath(filename).object;
        var baseGetattr = node.node_ops.getattr;
        var baseOps = node.node_ops, ops = {};
        Object.keys(baseOps).forEach(function (key) { ops[key] = baseOps[key]; });
        ops.getattr = function (n) {
            var result = baseGetattr(n); result.size = reader.size; result.blocks = Math.ceil(reader.size / 4096); return result;
        };
        node.node_ops = ops;
        var streamOps = {};
        Object.keys(node.stream_ops).forEach(function (key) { streamOps[key] = node.stream_ops[key]; });
        streamOps.read = function (stream, buffer, offset, length, position) { return reader.read(buffer, offset, length, position); };
        streamOps.llseek = function (stream, offset, whence) {
            var result = offset + (whence === 1 ? stream.position : whence === 2 ? reader.size : 0);
            if (result < 0) throw new FS.ErrnoError(28);
            return result;
        };
        streamOps.write = function () { throw new FS.ErrnoError(8); };
        node.stream_ops = streamOps;
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = RangeReader;
    else root.PrivateRangeReader = RangeReader;
})(this);
