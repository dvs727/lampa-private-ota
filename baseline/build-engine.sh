#!/bin/bash
set -euo pipefail
private_root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
private_sdk="$private_root/emsdk/upstream/emscripten"
private_prefix="$private_root/ffmpeg-wasm"
mkdir -p "$private_prefix" "$private_root/widget/private/vendor"
export PATH="$private_sdk:$private_root/emsdk/upstream/bin:$PATH"
private_flags='-O3 -mno-bulk-memory -mno-sign-ext -mno-nontrapping-fptoint -mno-simd128 -sMIN_CHROME_VERSION=69'
cd "$private_root/ffmpeg"
./configure --prefix="$private_prefix" --enable-cross-compile --target-os=none --arch=x86_32 \
  --cc=emcc --cxx=em++ --ar=emar --nm=emnm --ranlib=emranlib \
  --disable-asm --disable-inline-asm --disable-runtime-cpudetect --disable-autodetect \
  --disable-pthreads --disable-w32threads --disable-os2threads --disable-network \
  --disable-programs --disable-doc --disable-debug --disable-stripping --disable-avdevice --disable-avfilter \
  --disable-everything --disable-small --optflags=-O3 --enable-avcodec --enable-avformat --enable-swresample --enable-swscale \
  --enable-protocol=file \
  --enable-demuxer=matroska,avi,mov,mpegts,mpegps,asf,ogg,wav,flac,mp3,aac \
  --enable-muxer=mp4 \
  --enable-parser=aac,aac_latm,ac3,dca,h264,hevc,mpeg4video,mpegaudio,vc1,opus,vorbis,flac \
  --enable-decoder=vc1,wmv3,wmv1,wmv2,mpeg4,mpeg2video,mpeg1video,mjpeg,h263,h264,hevc,vp8,vp9,aac,aac_latm,ac3,eac3,dca,truehd,mlp,mp3float,mp3,mp2,pcm_s16le,pcm_s24le,pcm_f32le,flac,vorbis,opus \
  --extra-cflags="$private_flags" --extra-ldflags="$private_flags"
make -j4
make install
emcc "$private_root/private-src/player.c" -I"$private_prefix/include" \
  "$private_prefix/lib/libavformat.a" "$private_prefix/lib/libavcodec.a" \
  "$private_prefix/lib/libswresample.a" "$private_prefix/lib/libswscale.a" "$private_prefix/lib/libavutil.a" \
  $private_flags -sMODULARIZE=1 -sEXPORT_NAME=createPrivateFFmpeg \
  -sENVIRONMENT=web,worker,node -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=33554432 -sMAXIMUM_MEMORY=536870912 \
  -sFILESYSTEM=1 -sFORCE_FILESYSTEM=1 \
  '-sEXPORTED_FUNCTIONS=["_private_open","_private_probe","_private_config","_private_step","_private_clock","_private_perf","_private_seek","_private_error","_private_close","_malloc","_free"]' \
  '-sEXPORTED_RUNTIME_METHODS=["ccall","cwrap","FS","UTF8ToString","stringToUTF8","lengthBytesUTF8"]' \
  -o "$private_root/widget/private/vendor/private-ffmpeg.js"
printf 'Built private FFmpeg engine.\n'
