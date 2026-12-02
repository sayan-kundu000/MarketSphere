"""Mux each recorded browser clip with its matching male-voice MP3 and concatenate into final MP4."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
import imageio_ffmpeg

ROOT = Path(__file__).resolve().parents[1]
TOUR_DIR = ROOT / ".runtime" / "tour"
CLIPS_DIR = TOUR_DIR / "clips"
MUXED_DIR = TOUR_DIR / "muxed"
MUXED_DIR.mkdir(parents=True, exist_ok=True)
OUT_MP4 = ROOT / "docs" / "MarketSphere_Website_Tour.mp4"


def main():
    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    manifest = json.loads((TOUR_DIR / "manifest.json").read_text(encoding="utf-8"))
    concat_lines = []

    for ch in manifest:
        webm = CLIPS_DIR / f"{ch['id']}.webm"
        mp3 = Path(ch["audio"])
        out_seg = MUXED_DIR / f"{ch['id']}.mp4"
        dur = float(ch["duration"]) + 0.35

        # Re-encode clip cleanly to 1280x720 H.264 + AAC matching exact audio length
        subprocess.run(
            [
                ffmpeg,
                "-y",
                "-i",
                str(webm),
                "-i",
                str(mp3),
                "-vf",
                "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,fps=25",
                "-c:v",
                "libx264",
                "-preset",
                "fast",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-t",
                f"{dur:.2f}",
                str(out_seg),
            ],
            check=True,
            capture_output=True,
        )
        concat_lines.append(f"file '{out_seg.as_posix()}'")
        print(f"Muxed segment {out_seg.name} ({dur:.2f}s)")

    concat_list = TOUR_DIR / "concat.txt"
    concat_list.write_text("\n".join(concat_lines), encoding="utf-8")

    subprocess.run(
        [
            ffmpeg,
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(concat_list),
            "-c",
            "copy",
            "-movflags",
            "+faststart",
            str(OUT_MP4),
        ],
        check=True,
        capture_output=True,
    )
    size_mb = OUT_MP4.stat().st_size / (1024 * 1024)
    print(f"Created complete website tour video: {OUT_MP4} ({size_mb:.2f} MB)")


if __name__ == "__main__":
    main()
