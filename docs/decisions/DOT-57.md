### DOT-57 — Transcribe recordings with the Hex speech model

**Decision.** The owner transcribes audio and video files with `hex transcribe` and the speech model that Hex already uses for dictation. whisper.cpp is not installed on the Mac. `nix-darwin/flake.nix` adds `pkgs.ffmpeg` to crop, cut and convert recordings. The owner made this choice on 2026-12-15.

**What prompted it.** The owner cropped a screen recording of a 58-minute call and made a transcript and meeting notes. For that task, ffmpeg and whisper.cpp ran from a temporary `nix shell`, and whisper.cpp downloaded its own 1.6 GB model (`ggml-large-v3-turbo.bin`). The owner wants one speech model on disk, not two.

**Why the model cannot be shared.** Hex runs GGUF models with its own engine. whisper.cpp reads only the ggml `.bin` format. A test of whisper.cpp's `parakeet-cli` with the Hex Parakeet GGUF file failed with `bad magic`. So whisper.cpp needs a second model file.

**Why the Hex model is enough.** The two tools ran on the same 58-minute call:

| | Hex, Parakeet Unified English | whisper.cpp, large-v3-turbo |
|---|---|---|
| Time | 90 s | 230 s |
| Invented text | none seen | one line repeated about ten times, so an answer was lost |
| Timestamps or SRT from the command line | no | yes |
| Languages | English | 99 |

The owner does not need timestamps, and the recordings are mostly in English. Hex's Parakeet model also uses the owner's vocabulary list.

**How to use it.**

```
/Applications/Hex.app/Contents/MacOS/hex transcribe "<file>"
/Applications/Hex.app/Contents/MacOS/hex transcribe --json "<file>"
```

The command reads WAV, M4A, MP4, MOV, CAF, AIFF, MP3, FLAC, Ogg and WebM. It works when Hex is not running. `--model <id>` selects another installed model from `hex model list`. For a language other than English, install a multilingual model in Hex, such as `parakeet_v3` or `whisper_large_v3_turbo`. Do not install whisper.cpp for that.

**To go back.** Add `pkgs.whisper-cpp` to `environment.systemPackages`. Then run `whisper-cpp-download-ggml-model large-v3-turbo` in `~/.cache/whisper`. Keep the model out of the repo.
