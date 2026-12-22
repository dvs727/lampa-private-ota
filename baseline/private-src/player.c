/* Lampa Private experimental media engine. GPL-2.0-or-later.
 * Uses public FFmpeg APIs. No network, DRM or platform-signature handling here.
 */
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <inttypes.h>
#include <string.h>
#include <math.h>
#include <emscripten.h>
#include <libavformat/avformat.h>
#include <libavcodec/avcodec.h>
#include <libavutil/avutil.h>
#include <libavutil/channel_layout.h>
#include <libavutil/imgutils.h>
#include <libavutil/pixdesc.h>
#include <libswresample/swresample.h>
#include <libswscale/swscale.h>

static AVFormatContext *input, *output;
static AVCodecContext *video_decoder, *audio_decoder;
static AVIOContext *mux_io;
static struct SwsContext *scaler;
static SwrContext *resampler;
static AVFrame *frame, *converted;
static AVPacket *packet;
static int video_index = -1, audio_index = -1, hybrid, ended;
static int out_width, out_height, pcm_capacity;
static float *pcm;
static double clock_position, seek_floor, mux_base, audio_cursor;
static int mux_base_set, mux_header_ready;
static char error_text[320], probe_text[16384], perf_text[1024];
static double demux_ms, video_ms, audio_ms, convert_ms;
static unsigned direct_frames, scaled_frames;
typedef struct { unsigned errors, consecutive, window_errors, window_packets; } Recovery;
static Recovery video_recovery, audio_recovery;
static int last_bad_stream = -1;
static int64_t last_bad_offset = -1;
static double last_bad_time;
static unsigned emitted_audio_samples;

EMSCRIPTEN_KEEPALIVE const char *private_perf(void) {
    snprintf(perf_text,sizeof(perf_text),
        "{\"demuxMs\":%.3f,\"videoMs\":%.3f,\"audioMs\":%.3f,\"convertMs\":%.3f,\"directFrames\":%u,\"scaledFrames\":%u,"
        "\"videoErrors\":%u,\"audioErrors\":%u,\"lastBadStream\":%d,\"lastBadOffset\":%" PRId64 ",\"lastBadTime\":%.6f}",
        demux_ms,video_ms,audio_ms,convert_ms,direct_frames,scaled_frames,
        video_recovery.errors,audio_recovery.errors,last_bad_stream,last_bad_offset,last_bad_time);
    return perf_text;
}

EM_JS(void, deliver_audio, (float *p, int samples, double pts), {
    if (Module.onAudio) Module.onAudio(HEAPF32.subarray(p >> 2, (p >> 2) + samples * 2), pts);
});
EM_JS(void, deliver_video, (uint8_t *y, uint8_t *u, uint8_t *v, int ys, int us, int vs, int w, int h, double pts, int matrix, int full_range), {
    if (Module.onFrame) Module.onFrame(y, u, v, ys, us, vs, w, h, pts, matrix, full_range);
});
EM_JS(void, deliver_mux, (uint8_t *p, int n), {
    if (Module.onMux) Module.onMux(HEAPU8.subarray(p, p + n));
});
EM_JS(void, deliver_base, (double seconds), {
    if (Module.onMuxBase) Module.onMuxBase(seconds);
});

static int failure(int code, const char *what) {
    char detail[128];
    av_strerror(code, detail, sizeof(detail));
    snprintf(error_text, sizeof(error_text), "%s: %s (%d)", what, detail, code);
    return code < 0 ? code : AVERROR(EINVAL);
}
EMSCRIPTEN_KEEPALIVE const char *private_error(void) { return error_text; }
EMSCRIPTEN_KEEPALIVE double private_clock(void) { return clock_position; }

static void free_output(void) {
    if (output) {
        if (mux_header_ready && !ended) av_write_trailer(output);
        if (mux_io) avio_flush(mux_io);
        avformat_free_context(output);
        output = NULL;
    }
    if (mux_io) { av_freep(&mux_io->buffer); avio_context_free(&mux_io); }
    mux_header_ready = 0;
}
EMSCRIPTEN_KEEPALIVE void private_close(void) {
    free_output();
    avcodec_free_context(&video_decoder);
    avcodec_free_context(&audio_decoder);
    av_frame_free(&frame); av_frame_free(&converted); av_packet_free(&packet);
    sws_freeContext(scaler); scaler = NULL;
    swr_free(&resampler); av_freep(&pcm); pcm_capacity = 0;
    avformat_close_input(&input);
    video_index = audio_index = -1;
    ended = 0;
}
EMSCRIPTEN_KEEPALIVE int private_open(const char *filename) {
    private_close(); error_text[0] = 0;
    av_log_set_level(AV_LOG_ERROR);
    AVDictionary *options = NULL;
    av_dict_set(&options, "probesize", "4194304", 0);
    av_dict_set(&options, "analyzeduration", "3000000", 0);
    int result = avformat_open_input(&input, filename, NULL, &options);
    av_dict_free(&options);
    if (result < 0) return failure(result, "open");
    result = avformat_find_stream_info(input, NULL);
    if (result < 0) return failure(result, "probe");
    for (unsigned i = 0; i < input->nb_streams; i++) {
        AVStream *stream = input->streams[i];
        if (video_index < 0 && stream->codecpar->codec_type == AVMEDIA_TYPE_VIDEO &&
            !(stream->disposition & AV_DISPOSITION_ATTACHED_PIC)) video_index = i;
    }
    if (video_index < 0) return failure(AVERROR_STREAM_NOT_FOUND, "video");
    frame = av_frame_alloc(); converted = av_frame_alloc(); packet = av_packet_alloc();
    if (!frame || !converted || !packet) return failure(AVERROR(ENOMEM), "buffers");
    clock_position = seek_floor = audio_cursor = 0;
    return 0;
}

static void escaped(char *dest, size_t capacity, const char *source) {
    size_t n = 0;
    while (source && *source && n + 3 < capacity) {
        unsigned char c = (unsigned char)*source++;
        if (c == '"' || c == '\\') dest[n++] = '\\';
        if (c >= 32) dest[n++] = c;
    }
    dest[n] = 0;
}
EMSCRIPTEN_KEEPALIVE const char *private_probe(void) {
    if (!input || video_index < 0) return "{}";
    AVStream *video = input->streams[video_index];
    AVCodecParameters *p = video->codecpar;
    AVRational rate = av_guess_frame_rate(input, video, NULL);
    char extra[513]; int count = p->extradata_size < 256 ? p->extradata_size : 256;
    for (int i = 0; i < count; i++) snprintf(extra + i * 2, 3, "%02X", p->extradata[i]);
    extra[count * 2] = 0;
    double duration = input->duration > 0 ? input->duration / (double)AV_TIME_BASE : 0;
    int pos = snprintf(probe_text, sizeof(probe_text),
        "{\"duration\":%.6f,\"video\":{\"index\":%d,\"codec\":\"%s\",\"width\":%d,\"height\":%d,"
        "\"level\":%d,\"profile\":%d,\"transfer\":%d,\"fps\":%.9f,\"extra\":\"%s\"},\"audio\":[",
        duration, video_index, avcodec_get_name(p->codec_id), p->width, p->height,
        p->level, p->profile, p->color_trc, rate.den ? av_q2d(rate) : 0, extra);
    int ordinal = 0;
    for (unsigned i = 0; i < input->nb_streams && pos < (int)sizeof(probe_text) - 1024; i++) {
        AVStream *stream = input->streams[i];
        if (stream->codecpar->codec_type != AVMEDIA_TYPE_AUDIO) continue;
        AVDictionaryEntry *language = av_dict_get(stream->metadata, "language", NULL, 0);
        AVDictionaryEntry *title = av_dict_get(stream->metadata, "title", NULL, 0);
        char safe_title[256], safe_lang[32];
        escaped(safe_title, sizeof(safe_title), title ? title->value : "");
        escaped(safe_lang, sizeof(safe_lang), language ? language->value : "");
        pos += snprintf(probe_text + pos, sizeof(probe_text) - pos,
            "%s{\"index\":%u,\"ordinal\":%d,\"codec\":\"%s\",\"channels\":%d,\"language\":\"%s\",\"title\":\"%s\",\"default\":%d}",
            ordinal ? "," : "", i, ordinal, avcodec_get_name(stream->codecpar->codec_id),
            stream->codecpar->ch_layout.nb_channels, safe_lang, safe_title,
            !!(stream->disposition & AV_DISPOSITION_DEFAULT));
        ordinal++;
    }
    snprintf(probe_text + pos, sizeof(probe_text) - pos, "]}");
    return probe_text;
}

static int open_decoder(int index, AVCodecContext **dest) {
    AVCodecParameters *p = input->streams[index]->codecpar;
    const AVCodec *codec = avcodec_find_decoder(p->codec_id);
    if (!codec) return failure(AVERROR_DECODER_NOT_FOUND, "decoder");
    *dest = avcodec_alloc_context3(codec);
    if (!*dest) return failure(AVERROR(ENOMEM), "decoder context");
    int result = avcodec_parameters_to_context(*dest, p);
    if (result < 0) return failure(result, "decoder parameters");
    (*dest)->thread_count = 1;
    (*dest)->pkt_timebase = input->streams[index]->time_base;
    result = avcodec_open2(*dest, codec, NULL);
    return result < 0 ? failure(result, "decoder open") : 0;
}
static int mux_write(void *opaque, const uint8_t *bytes, int length) {
    (void)opaque; deliver_mux((uint8_t *)bytes, length); return length;
}
static int open_mux(void) {
    int result = avformat_alloc_output_context2(&output, NULL, "mp4", NULL);
    if (result < 0 || !output) return failure(result, "MP4 muxer");
    unsigned char *buffer = av_malloc(65536);
    if (!buffer) return failure(AVERROR(ENOMEM), "mux buffer");
    mux_io = avio_alloc_context(buffer, 65536, 1, NULL, NULL, mux_write, NULL);
    if (!mux_io) { av_free(buffer); return failure(AVERROR(ENOMEM), "mux I/O"); }
    output->pb = mux_io; output->flags |= AVFMT_FLAG_CUSTOM_IO | AVFMT_FLAG_FLUSH_PACKETS;
    output->avoid_negative_ts = AVFMT_AVOID_NEG_TS_DISABLED;
    AVStream *stream = avformat_new_stream(output, NULL);
    if (!stream) return failure(AVERROR(ENOMEM), "mux stream");
    result = avcodec_parameters_copy(stream->codecpar, input->streams[video_index]->codecpar);
    if (result < 0) return failure(result, "mux parameters");
    stream->codecpar->codec_tag = stream->codecpar->codec_id == AV_CODEC_ID_HEVC ? MKTAG('h','v','c','1') : 0;
    stream->time_base = input->streams[video_index]->time_base;
    AVDictionary *options = NULL;
    av_dict_set(&options, "movflags", "frag_keyframe+empty_moov+default_base_moof+negative_cts_offsets", 0);
    av_dict_set(&options, "frag_duration", "500000", 0);
    result = avformat_write_header(output, &options);
    mux_header_ready = result >= 0;
    av_dict_free(&options); avio_flush(mux_io);
    mux_base_set = 0;
    return result < 0 ? failure(result, "mux header") : 0;
}
EMSCRIPTEN_KEEPALIVE int private_config(int use_hybrid, int audio_ordinal) {
    if (!input) return failure(AVERROR(EINVAL), "no input");
    hybrid = use_hybrid; audio_index = -1;
    demux_ms = video_ms = audio_ms = convert_ms = 0; direct_frames = scaled_frames = 0;
    memset(&video_recovery,0,sizeof(video_recovery)); memset(&audio_recovery,0,sizeof(audio_recovery));
    last_bad_stream=-1; last_bad_offset=-1; last_bad_time=0; emitted_audio_samples=0;
    int ordinal = 0;
    for (unsigned i = 0; i < input->nb_streams; i++) {
        if (input->streams[i]->codecpar->codec_type == AVMEDIA_TYPE_AUDIO && ordinal++ == audio_ordinal) {
            audio_index = i; break;
        }
    }
    if (audio_index >= 0) { int r = open_decoder(audio_index, &audio_decoder); if (r < 0) return r; }
    if (hybrid) return open_mux();
    AVCodecParameters *p = input->streams[video_index]->codecpar;
    if (p->color_trc == AVCOL_TRC_SMPTE2084 || p->color_trc == AVCOL_TRC_ARIB_STD_B67)
        return failure(AVERROR(ENOSYS), "software HDR tone mapping is not implemented");
    int result = open_decoder(video_index, &video_decoder);
    if (result < 0) return result;
    double scale = fmin(1.0, fmin(1920.0 / p->width, 1080.0 / p->height));
    out_width = ((int)(p->width * scale)) & ~1; out_height = ((int)(p->height * scale)) & ~1;
    if (out_width < 2 || out_height < 2) return failure(AVERROR_INVALIDDATA, "dimensions");
    converted->format = AV_PIX_FMT_YUV420P; converted->width = out_width; converted->height = out_height;
    result = av_frame_get_buffer(converted, 32);
    return result < 0 ? failure(result, "video buffer") : 0;
}

static double timestamp(AVFrame *f, int index, double fallback) {
    return f->best_effort_timestamp != AV_NOPTS_VALUE ? f->best_effort_timestamp * av_q2d(input->streams[index]->time_base) : fallback;
}
static int emit_audio(void) {
    if (!resampler) {
        AVChannelLayout stereo = AV_CHANNEL_LAYOUT_STEREO;
        int r = swr_alloc_set_opts2(&resampler, &stereo, AV_SAMPLE_FMT_FLT, 48000,
            &frame->ch_layout, frame->format, frame->sample_rate, 0, NULL);
        if (r < 0 || (r = swr_init(resampler)) < 0) return failure(r, "resampler");
        audio_cursor = timestamp(frame, audio_index, fmax(seek_floor,audio_cursor));
    }
    int needed = swr_get_out_samples(resampler, frame->nb_samples);
    if (needed > pcm_capacity) {
        av_freep(&pcm); pcm = av_malloc_array(needed * 2, sizeof(float)); pcm_capacity = needed;
        if (!pcm) return failure(AVERROR(ENOMEM), "PCM buffer");
    }
    uint8_t *dest = (uint8_t *)pcm;
    int count = swr_convert(resampler, &dest, pcm_capacity, (const uint8_t **)frame->extended_data, frame->nb_samples);
    if (count < 0) return failure(count, "resample");
    double pts = audio_cursor;
    audio_cursor += count / 48000.0;
    int skip = pts < seek_floor ? (int)ceil((seek_floor - pts) * 48000) : 0;
    if (skip < count) {
        emitted_audio_samples += count-skip;
        deliver_audio(pcm + skip * 2, count - skip, pts + skip / 48000.0);
    }
    return 0;
}
static int emit_video(void) {
    double pts = timestamp(frame, video_index, clock_position);
    if (pts + .00001 < seek_floor) return 0;
    int matrix = frame->colorspace == AVCOL_SPC_BT709 ? SWS_CS_ITU709 :
        frame->colorspace == AVCOL_SPC_BT2020_NCL ? SWS_CS_BT2020 : SWS_CS_ITU601;
    int full_range = frame->color_range == AVCOL_RANGE_JPEG || frame->format == AV_PIX_FMT_YUVJ420P;
    // The WebGL shader handles range and colour coefficients. No CPU-side
    // YUV->RGB->YUV conversion or extra frame copy for compatible frames.
    if ((frame->format == AV_PIX_FMT_YUV420P || frame->format == AV_PIX_FMT_YUVJ420P) &&
        frame->width == out_width && frame->height == out_height) {
        direct_frames++;
        deliver_video(frame->data[0], frame->data[1], frame->data[2],
            frame->linesize[0], frame->linesize[1], frame->linesize[2],
            out_width, out_height, pts, matrix, full_range);
        return 0;
    }
    double before = emscripten_get_now();
    scaler = sws_getCachedContext(scaler, frame->width, frame->height, frame->format,
        out_width, out_height, AV_PIX_FMT_YUV420P, SWS_FAST_BILINEAR, NULL, NULL, NULL);
    if (!scaler) return failure(AVERROR(ENOMEM), "scaler");
    // Match source matrix on both sides; do not generate an RGB intermediate.
    int r = sws_setColorspaceDetails(scaler, sws_getCoefficients(matrix), full_range,
                            sws_getCoefficients(matrix), 0, 0, 1 << 16, 1 << 16);
    if (r < 0) return failure(r, "color conversion");
    r = av_frame_make_writable(converted); if (r < 0) return failure(r, "video writable");
    r = sws_scale(scaler, (const uint8_t *const *)frame->data, frame->linesize, 0, frame->height,
              converted->data, converted->linesize);
    if (r != out_height) return failure(AVERROR_INVALIDDATA, "scaled frame");
    convert_ms += emscripten_get_now() - before;
    scaled_frames++;
    deliver_video(converted->data[0], converted->data[1], converted->data[2],
        converted->linesize[0], converted->linesize[1], converted->linesize[2], out_width, out_height, pts, matrix, 0);
    return 0;
}
// A damaged compressed packet is not automatically a fatal file error.
// Ordinary FFmpeg decoders can recover at later packets/keyframes. Keep
// bounded per-stream error budgets and never hide other failures (OOM, I/O).
static int invalid_packet(AVCodecContext *decoder, const AVPacket *pkt, int is_video, const char *phase) {
    Recovery *state = is_video ? &video_recovery : &audio_recovery;
    state->errors++; state->consecutive++; state->window_errors++;
    last_bad_stream=is_video?video_index:audio_index;
    last_bad_offset=pkt?pkt->pos:-1;
    last_bad_time=clock_position;
    if (state->consecutive > 8 || state->window_errors > 8) {
        snprintf(error_text,sizeof(error_text),
            "%s %s stream %d: persistent invalid packets (%u errors, pos=%" PRId64 ", t=%.3fs, %s)",
            is_video?"Video":"Audio",avcodec_get_name(decoder->codec_id),last_bad_stream,
            state->errors,last_bad_offset,last_bad_time,phase);
        return AVERROR_INVALIDDATA;
    }
    if (!is_video) {
        // Resume at the next decoded frame timestamp rather than compressing
        // the timeline by the duration of a damaged audio packet.
        swr_free(&resampler); audio_cursor=fmax(audio_cursor,clock_position);
    }
    return 0;
}
static int is_invalid_packet(AVCodecContext *decoder, int error) {
    if (error == AVERROR_INVALIDDATA) return 1;
    // FFmpeg 7.1.3 may propagate AC3ParseError from the internal AC-3
    // header parser through avcodec_send_packet instead of INVALIDDATA.
    if (decoder->codec_id==AV_CODEC_ID_AC3 || decoder->codec_id==AV_CODEC_ID_EAC3)
        switch (error) {
            case -0x1030c0a: case -0x2030c0a: case -0x3030c0a:
            case -0x4030c0a: case -0x5030c0a: case -0x6030c0a: return 1;
        }
    return 0;
}
static int drain_decoder(AVCodecContext *decoder, AVPacket *pkt, int is_video, Recovery *state) {
    int r;
    while ((r = avcodec_receive_frame(decoder, frame)) >= 0) {
        state->consecutive=0;
        int emitted = is_video ? emit_video() : emit_audio(); av_frame_unref(frame);
        if (emitted < 0) return emitted;
    }
    if (is_invalid_packet(decoder,r)) {
        av_frame_unref(frame);
        return invalid_packet(decoder,pkt,is_video,"receive");
    }
    return r==AVERROR(EAGAIN) || r==AVERROR_EOF ? 0 : failure(r,is_video?"video receive":"audio receive");
}
static int decode(AVCodecContext *decoder, AVPacket *pkt, int is_video) {
    Recovery *state = is_video ? &video_recovery : &audio_recovery;
    if (pkt && state->window_packets++>=128) { state->window_packets=1;state->window_errors=0; }
    int r=avcodec_send_packet(decoder,pkt);
    if (r==AVERROR(EAGAIN)) {
        // send_packet did not consume this packet. Drain pending frames and retry once.
        r=drain_decoder(decoder,pkt,is_video,state);
        if (r<0) return r;
        r=avcodec_send_packet(decoder,pkt);
    }
    if (is_invalid_packet(decoder,r)) return invalid_packet(decoder,pkt,is_video,"send");
    if (r<0 && r!=AVERROR_EOF) return failure(r,is_video?"video send":"audio send");
    return drain_decoder(decoder,pkt,is_video,state);
}
EMSCRIPTEN_KEEPALIVE int private_seek(double seconds) {
    if (!input || seconds <= 0) return 0;
    int result = av_seek_frame(input, -1, (int64_t)(seconds * AV_TIME_BASE), AVSEEK_FLAG_BACKWARD);
    if (result < 0) return failure(result, "seek");
    if (video_decoder) avcodec_flush_buffers(video_decoder);
    if (audio_decoder) avcodec_flush_buffers(audio_decoder);
    swr_free(&resampler); seek_floor = clock_position = audio_cursor = seconds;
    return 0;
}
EMSCRIPTEN_KEEPALIVE int private_step(int limit) {
    if (!input || ended) return 0;
    for (int i = 0; i < limit; i++) {
        double before = emscripten_get_now();
        int result = av_read_frame(input, packet);
        demux_ms += emscripten_get_now() - before;
        if (result == AVERROR_EOF) {
            if (video_decoder) { before = emscripten_get_now(); result = decode(video_decoder, NULL, 1); video_ms += emscripten_get_now() - before; if (result < 0) return result; }
            if (audio_decoder) { before = emscripten_get_now(); result = decode(audio_decoder, NULL, 0); audio_ms += emscripten_get_now() - before; if (result < 0) return result; }
            if (output) { av_write_trailer(output); avio_flush(mux_io); }
            if (!hybrid && direct_frames+scaled_frames==0)
                return failure(AVERROR_INVALIDDATA,"no decodable video frames");
            if (audio_decoder && emitted_audio_samples==0)
                return failure(AVERROR_INVALIDDATA,"no decodable audio samples");
            ended = 1; return 0;
        }
        if (result == AVERROR(EAGAIN)) return 1;
        if (result < 0) return failure(result, "read packet");
        int index = packet->stream_index;
        if (index == video_index || index == audio_index) {
            int64_t ts = packet->pts != AV_NOPTS_VALUE ? packet->pts : packet->dts;
            if (ts != AV_NOPTS_VALUE) clock_position = ts * av_q2d(input->streams[index]->time_base);
        }
        if (index == video_index) {
            if (hybrid) {
                AVRational tb = input->streams[video_index]->time_base;
                if (!mux_base_set) {
                    int64_t first = packet->dts != AV_NOPTS_VALUE ? packet->dts : packet->pts;
                    mux_base = first != AV_NOPTS_VALUE ? first * av_q2d(tb) : 0;
                    mux_base_set = 1; deliver_base(mux_base);
                }
                int64_t offset = (int64_t)llround(mux_base / av_q2d(tb));
                if (packet->pts != AV_NOPTS_VALUE) packet->pts -= offset;
                if (packet->dts != AV_NOPTS_VALUE) packet->dts -= offset;
                av_packet_rescale_ts(packet, tb, output->streams[0]->time_base);
                packet->stream_index = 0;
                result = av_interleaved_write_frame(output, packet); avio_flush(mux_io);
            } else {
                before = emscripten_get_now(); result = decode(video_decoder, packet, 1);
                video_ms += emscripten_get_now() - before;
            }
        } else if (index == audio_index) {
            before = emscripten_get_now(); result = decode(audio_decoder, packet, 0);
            audio_ms += emscripten_get_now() - before;
        }
        av_packet_unref(packet);
        if (result < 0) return result;
    }
    return 1;
}
