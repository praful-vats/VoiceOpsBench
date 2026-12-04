# Live calls on AWS

Line Test Live streams 16 kHz mono PCM between the browser and one FastAPI voice worker. The worker keeps conversation state for the lifetime of the connection. sherpa-onnx transcribes the audio and llama.cpp generates a reply. Piper speaks each ready phrase. A failure before the first audio chunk allows the same response to continue through eSpeak NG. The fault control delays the next primary attempt past its deadline and applies to the requesting call.

The browser measures first audio along its audio clock, from the last detected speech frame to the first reply sample rendered by the AudioWorklet. This includes endpoint detection and network transit. It excludes any delay outside the browser audio graph, such as Bluetooth. The server discards microphone audio and call state when the call ends. Exporting a call downloads text and timing to the caller, and saving a question stores its original audio in this browser. Replaying the saved input opens a fresh session and reuses the same PCM with or without the primary timeout.

## Start the stack

Use Docker Engine with Compose and Python 3.12 on the host. The model download needs public HTTPS access. The running voice engines and model server communicate on the private Compose network and require no inference API keys.

```sh
python3 live/prepare_models.py
docker compose up --build -d
docker compose ps
curl -f http://localhost:8787/live/health
```

Once ready, open [Line Test Live](http://localhost:8787/live). The root goes to the live call page, and the benchmark console is at `/benchmarks`. The first public release admits one 180-second call at a time, with a ceiling of 12 accepted starts per minute. Start with one x86-64 Linux EC2 instance that has enough RAM to hold all models. Measure CPU headroom and browser playback latency before choosing instance size or concurrency for a wider audience.

## Deploy the backend on EC2

The public deployment uses [GitHub Pages](https://praful-vats.github.io/VoiceOpsBench/) for the browser UI and [EC2](https://3.105.249.225.sslip.io) for the API and voice WebSocket.

1. Associate an Elastic IP with an Ubuntu EC2 instance, install Docker Engine with Compose and Python, and clone the repository into `~/VoiceOpsBench`. Use the address followed by `.sslip.io` as the Caddy hostname. For `3.105.249.225`, that is `3.105.249.225.sslip.io`.
2. Allow inbound TCP 80 and 443 for Caddy and certificate issuance. Restrict SSH to your administration channel. Only Caddy publishes application ports.
3. Download the models with `python3 live/prepare_models.py`. Start with at least 4 GB of RAM for the 1.1 GB `models/llm/model.gguf`, llama.cpp's runtime memory, ASR, TTS, and the rest of the stack. On a smaller instance, use a 4 GB swapfile as a fallback. Swapping can increase latency, and memory needs still grow with model size and context.

On an Ubuntu host with space for a 4 GB swapfile, run the following. It reuses an existing `/swapfile` and adds an entry for the next boot.

```sh
if [ ! -e /swapfile ]; then
  sudo fallocate -l 4G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
fi
if ! swapon --show=NAME --noheadings | grep -Fxq /swapfile; then
  sudo swapon /swapfile
fi
grep -Eq '^/swapfile[[:space:]]' /etc/fstab ||
  printf '/swapfile none swap sw 0 0\n' | sudo tee -a /etc/fstab
free -h
```

If llama.cpp exits with code 137, check whether Docker recorded an out-of-memory kill.

```sh
docker inspect --format '{{.State.OOMKilled}}' "$(docker compose ps -aq model)"
```

Set these values in `~/VoiceOpsBench/.env` for the split deployment. The Pages origin ends at the hostname, before the repository path.

```dotenv
LINE_TEST_SITE=https://3.105.249.225.sslip.io
LINE_TEST_CORS_ORIGIN=https://praful-vats.github.io
LINE_TEST_HTTP_BIND=0.0.0.0:80
LINE_TEST_HTTPS_BIND=0.0.0.0:443
```

Compose applies the Pages origin to Caddy's API CORS rules and the app's HTTP and WebSocket origin checks. Existing deployments can use `LINE_TEST_PUBLIC_ORIGIN` as a fallback for `LINE_TEST_CORS_ORIGIN`. For a single-origin EC2 deployment, set the HTTPS site and port bindings and omit both extra-origin settings. Keep benchmark operator credentials outside the public app environment to leave benchmark mutations disabled. To reproduce a deployment, set `LINE_TEST_LLAMA_IMAGE` to the tested image digest and retain `models/manifest.json`.

```sh
docker compose config --quiet
docker compose run --rm --no-deps edge caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
docker compose up --build -d
curl -f https://3.105.249.225.sslip.io/live/health
curl -i -X OPTIONS https://3.105.249.225.sslip.io/v1/runs \
  -H 'Origin: https://praful-vats.github.io' \
  -H 'Access-Control-Request-Method: POST' \
  -H 'Access-Control-Request-Headers: authorization, content-type'
```

The preflight returns 204 with `Access-Control-Allow-Origin: https://praful-vats.github.io`.

## Publish the frontend on GitHub Pages

1. In the repository's **Settings → Pages**, select **GitHub Actions** as the publishing source.
2. Set the repository Actions variable `LINE_TEST_BACKEND_ORIGIN` to the backend HTTPS origin. The workflow defaults to `https://3.105.249.225.sslip.io` when the variable is unset.
3. Run **Deploy Frontend to GitHub Pages** or let a push to `main` trigger it. The workflow runs `npm run build:pages` and uploads `dist/`. The build writes the configured origin into `assets/deployment.js`. The frontend uses it for the API and derives its secure WebSocket URL from the same origin.
4. Open [the Pages site](https://praful-vats.github.io/VoiceOpsBench/) and follow the browser checks below. The **Benchmarks** link should load the incident catalog from the EC2 API.

To build the same artifact locally from a shell with Node installed, run:

```sh
LINE_TEST_BACKEND_ORIGIN=https://3.105.249.225.sslip.io npm run build:pages
```

## Verify the deployed call path

1. Start a call in Chrome or Edge on a desktop with a microphone. Say an order number and confirm the transcript and spoken reply.
2. Correct the number while a reply is playing. The old reply should stop and the next reply should respond to the correction.
3. Arm **Fail primary on next reply**. Ask the agent to repeat the new number. Verify that the call ID stays the same, eSpeak NG plays the reply, and the trace records the primary timeout and the browser playback timestamp.
4. Save a question. Run its normal replay and timeout replay in fresh sessions. Check both outcomes and export one call to inspect its events.
5. Try opening a second call from another browser tab. It should get a busy response. End the first call and confirm the next call can connect.

With two of your own 16 kHz mono PCM16 WAV inputs, the transport smoke test verifies real speech recognition, voice output, and failover over one connection. The browser walkthrough above measures playback latency.

```sh
node scripts/smoke-live.mjs https://your-domain first.wav second.wav
```

After playback begins, a synthesis error marks the current turn incomplete. A visitor can speak again on the same call. Voice quality, endpoint timing and load capacity depend on the selected models and host. Check the upstream model and software licenses before redistributing an image bundled with the weights.
