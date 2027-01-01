# Lampa Private updates

Automatic updates of the Lampa web application with the preserved Private 0.1.5 decoder and integration patches.

- Upstream: https://github.com/yumata/lampa-source (GPL-2.0, pinned base f55364059fc4a52c031a1ee0deeea5ce4715b431).
- The local decoder source and exact WASM binary are in baseline/widget/private and baseline/private-src. FFmpeg 7.1.3 and Emscripten source archives and build flags are in baseline/. Test media is synthetic.
- The player patch is applied to an exact upstream revision and the complete regression suite must pass. If the patch or dependency manifest conflicts, or tests fail, the old published update remains unchanged.
- The official original Lampa app and the upstream project are not changed.

## Local playback recovery

All media processing stays on the TV. No film cache, conversion service or media
files are created on the server. TorrServer continues to supply the original stream.

- Auto mode tries the TV decoder, then the private engine on a codec error. A
  stalled native movie is restarted once before trying the private engine. Paused,
  hidden and initially preloading players are excluded from stall detection.
- Automatic recovery preserves the current position, including near the end and
  with Lampa's resume preference set to “ask” or “start again”. The private engine
  also retains its selected audio track and pause state across its own retries.
- Each playback session has at most two automatic recovery attempts. Temporary
  network failures can retry; authentication, invalid byte ranges and persistent
  media damage remain errors. Closing the player cancels pending recovery.
- The private engine checks actual stream dimensions before decoding. When the
  Samsung API explicitly reports an FHD device, UHD is rejected with a request
  to choose a 1080p source. Unknown device capabilities are not treated as FHD.
  UHD software video and software HDR conversion are not attempted. Compatible
  UHD devices can still use the hardware path; this does not add codec support.
- MSE buffer eviction retains an unappended fragment. Diagnostics include the
  recovery reason, position, buffer reserve and processing speed with waiting time.
  Diagnostic persistence is throttled during playback. Source URLs and credentials
  are not included in these reports.

This does not automatically search third-party providers for an alternative movie,
and does not turn the TV into a real-time 4K HDR transcoder. The FFmpeg WASM binary
is unchanged. Automated browser tests exercise recovery and device limits; actual
Samsung hardware still needs a playback check.

## One-time setup

Create an otherwise empty public repository, upload this source tree, and enable Settings → Pages → GitHub Actions. Generate an independent ECDSA P-256 release key, keep the private PEM in the repository Actions secret LAMPA_OTA_SIGNING_KEY, and commit only its public JWK as key.public.json. It must not be the Samsung certificate. No TV DUID, TorrServer addresses, personal configuration, login, passwords, or Samsung certificate belong in this repository.

The workflow checks upstream every six hours and on pushes to main, publishes only if either source commit changed and tests passed, and signs the manifest in a separate trusted job without executing or installing upstream dependencies. Pages only receives verified web assets, the signed manifest and build information.

The signed manifest covers all web assets, sizes, SHA-256 and monotonic sequence. The local widget downloads into its own Tizen private data area, verifies every file before activation, preserves the last working content and starts a verified candidate on next launch. Shell 0.3.0 overlaps two bounded verification reads, uses Tizen asynchronous file operations, defers update work until 30 seconds of inactivity and reuses matching cached files only after verifying their hashes against the new signed manifest. Runtime decoder files and shell ABI remain unchanged. It does not update the native signed widget or permissions. Updates requiring different native privileges/ABI require a proper signed widget upgrade.

## Build locally

Requires Git, Python 3.11+, Node.js 20+, npm, FFmpeg CLI, Playwright and a Chromium shell. Use a fresh work/output path.

```bash
python3 build.py --commit <40-char-upstream-sha> --sequence 1 --chromium /path/chrome-headless-shell --work /tmp/lampa-build --out /tmp/lampa-release
node ota/test.cjs
node ota/test-store.cjs
CHROMIUM=/path/chrome-headless-shell node ota/test-browser.cjs /tmp/lampa-release
python3 shell.py --build /tmp/lampa-release --feed https://OWNER.github.io/lampa-private-ota/ --key key.public.json --factory-sequence 1 --output Lampa-Private-OTA-0.3.0-unsigned.wgt
```

Sign the one-time WGT with your valid Tizen Studio author/distributor certificate for the target TV. The signing certificate and device identifiers are not sent to GitHub. Samsung Tizen 5.5+ target; real device testing required. The OTA signature mechanism and version activation are tested in the local browser with simulated Tizen storage; this is not a real TV test.

Do not deploy if any test fails. Do not copy the private OTA signing key into a repository, package, logs or chat. After deployment verify the public HTTPS address and signed manifest before testing the widget.
