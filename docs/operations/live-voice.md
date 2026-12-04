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

## Serve a public HTTPS origin

On the EC2 host, use a domain whose DNS resolves to the instance. Allow public inbound TCP 80 and 443 in its security group for Caddy and certificate issuance. Restrict any management access to your own administration channel. Choose a fixed EC2 address or update DNS when the instance address changes. Set the following values in the Compose environment on the host, using your real domain.

```dotenv
LINE_TEST_SITE=https://line-test.example.com
LINE_TEST_PUBLIC_ORIGIN=https://line-test.example.com
LINE_TEST_HTTP_BIND=0.0.0.0:80
LINE_TEST_HTTPS_BIND=0.0.0.0:443
```

Start the stack with the same Compose command and check `https://your-domain/live/health`. Only Caddy publishes ports. Keep benchmark operator credentials outside the public app environment to leave benchmark mutations disabled. To reproduce a deployment, set `LINE_TEST_LLAMA_IMAGE` to the tested image digest and retain `models/manifest.json`.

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
