"""Offline worker. Only reads the locally decoded PCM audio and installed model."""
import json
import os
import sys

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
from faster_whisper import WhisperModel
from opencc import OpenCC


def main(model_dir, audio, language, script, timing="0"):
    engine = WhisperModel(model_dir, local_files_only=True, device="cpu",
                          compute_type="int8", cpu_threads=min(os.cpu_count() or 2, 8))
    segments, info = engine.transcribe(
        audio, language=None if language == "auto" else language,
        vad_filter=True, vad_parameters={"min_silence_duration_ms": 450},
        word_timestamps=True, condition_on_previous_text=False, beam_size=5)
    converter = OpenCC("t2s") if info.language == "zh" and script == "simplified" else None
    cues = []
    for segment in segments:
        text = segment.text.strip()
        if converter:
            text = converter.convert(text)
        if text:
            cue = dict(start=segment.start, end=segment.end, text=text)
            if timing == "1":
                cue["words"] = [
                    dict(start=float(w.start), end=float(w.end),
                         text=converter.convert(w.word) if converter else w.word,
                         probability=round(float(w.probability), 4))
                    for w in segment.words or [] if w.word
                ]
            cues.append(cue)
    print(json.dumps(dict(language=info.language, probability=info.language_probability,
                          seconds=info.duration, cues=cues), ensure_ascii=False))


if __name__ == "__main__":
    main(*sys.argv[1:])
