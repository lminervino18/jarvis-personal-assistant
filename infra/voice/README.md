# Voice sidecars

One CPU-only container the server talks to over HTTP. It is not exposed publicly; keep it on the private Docker network.

## faster-whisper (speech to text)

```bash
docker build -t jarvis-faster-whisper infra/voice/faster-whisper
docker run -d --name whisper -p 127.0.0.1:8000:8000 jarvis-faster-whisper
```

Server settings: `STT_PROVIDER=faster-whisper`, `FASTER_WHISPER_URL=http://whisper:8000/v1`.

`POST /v1/audio/transcriptions` follows the OpenAI multipart format (`file`, `language`, `prompt`), runs int8 on CPU and keeps the model loaded. Build with `--build-arg WHISPER_MODEL=small|medium|large-v3-turbo`; the model is baked into the image so the container needs no network. Runtime knobs: `WHISPER_THREADS` (default 4), `WHISPER_BEAM_SIZE` (default 1). The `av` version is pinned because faster-whisper 1.2.1 breaks with newer releases.

## Licenses (checked 2026-10-24)

| Component | License | Notes |
| --- | --- | --- |
| faster-whisper 1.2.1 | MIT | CTranslate2 and PyAV are MIT/BSD-style as well. |
| Whisper weights (`Systran/faster-whisper-small`, `-base`, `-large-v3`, `deepdml/faster-whisper-large-v3-turbo-ct2`) | MIT | Converted from OpenAI Whisper, which is MIT. |
