"""Fetch the public weights used by the live stack and record their SHA-256."""
import argparse
import hashlib
import json
import shutil
from pathlib import Path
from urllib.request import urlopen

ASR = "https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-en-2023-06-26/resolve/main/"
VOICE = "https://huggingface.co/rhasspy/piper-voices/resolve/b145f2ac26522d6a2ccde0164b7b0e48b1e3199c/en/en_US/lessac/medium/"
LLM = "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/"
FILES = {
    "asr/tokens.txt": ASR + "tokens.txt",
    "asr/encoder.onnx": ASR + "encoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx",
    "asr/decoder.onnx": ASR + "decoder-epoch-99-avg-1-chunk-16-left-128.onnx",
    "asr/joiner.onnx": ASR + "joiner-epoch-99-avg-1-chunk-16-left-128.int8.onnx",
    "tts/voice.onnx": VOICE + "en_US-lessac-medium.onnx",
    "tts/voice.onnx.json": VOICE + "en_US-lessac-medium.onnx.json",
    "llm/model.gguf": LLM + "qwen2.5-1.5b-instruct-q4_k_m.gguf",
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, nargs="?", default=Path("models"))
    root = parser.parse_args().directory
    manifest_path = root / "manifest.json"
    previous = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {}
    manifest = {}
    for relative, url in FILES.items():
        output = root / relative
        output.parent.mkdir(parents=True, exist_ok=True)
        if not output.exists():
            partial = output.with_suffix(output.suffix + ".partial")
            print("Downloading " + relative, flush=True)
            with urlopen(url, timeout=30) as response, partial.open("wb") as target:
                shutil.copyfileobj(response, target)
            partial.replace(output)
        with output.open("rb") as handle:
            digest = hashlib.file_digest(handle, "sha256").hexdigest()
        if relative in previous and previous[relative].get("sha256") != digest:
            raise SystemExit("Model checksum changed: " + relative)
        manifest[relative] = {"url": url, "sha256": digest}
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print("Voice models ready: " + str(root))


if __name__ == "__main__":
    main()
