"""Utilities for chunking Instagram video files for Gemini Embedding 2."""

from __future__ import annotations

import os
import subprocess
from pathlib import Path
from typing import List

import cv2

from config import THUMBS_DIR, VIDEO_CHUNKS_DIR, VIDEO_SEGMENT_DURATION, VIDEO_SEGMENT_OVERLAP


def get_duration(video_path: str) -> float:
  result = subprocess.run(
    [
      "ffprobe",
      "-v",
      "quiet",
      "-show_entries",
      "format=duration",
      "-of",
      "csv=p=0",
      video_path,
    ],
    capture_output=True,
    text=True,
    check=True,
  )
  raw = result.stdout.strip()
  if not raw or raw.upper() == "N/A":
    raise RuntimeError(f"ffprobe did not return a usable duration for {video_path}: {raw or '<empty>'}")
  try:
    return float(raw)
  except ValueError as error:
    raise RuntimeError(f"Invalid ffprobe duration for {video_path}: {raw}") from error


def chunk_video(
  input_path: str,
  output_dir: str | None = None,
  segment_duration: int = VIDEO_SEGMENT_DURATION,
  overlap: int = VIDEO_SEGMENT_OVERLAP,
) -> List[str]:
  output_root = Path(output_dir or VIDEO_CHUNKS_DIR)
  output_root.mkdir(parents=True, exist_ok=True)

  duration = get_duration(input_path)
  chunks: List[str] = []
  start = 0
  index = 0
  stem = Path(input_path).stem

  while start < duration:
    chunk_path = output_root / f"{stem}_chunk_{index:03d}.mp4"
    command = [
      "ffmpeg",
      "-y",
      "-ss",
      str(start),
      "-t",
      str(segment_duration),
      "-i",
      input_path,
      "-c",
      "copy",
      str(chunk_path),
    ]
    subprocess.run(command, capture_output=True, check=False)
    if chunk_path.exists():
      chunks.append(str(chunk_path))
    start += segment_duration - overlap
    index += 1

  return chunks


def extract_thumbnail(video_path: str, output_path: str | None = None) -> str:
  cap = cv2.VideoCapture(video_path)
  total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
  cap.set(cv2.CAP_PROP_POS_FRAMES, max(total_frames // 2, 0))
  success, frame = cap.read()
  cap.release()

  if not success:
    raise RuntimeError(f"Failed to extract a frame from {video_path}")

  target = Path(output_path) if output_path else THUMBS_DIR / f"{Path(video_path).stem}.jpg"
  target.parent.mkdir(parents=True, exist_ok=True)
  cv2.imwrite(str(target), frame)
  return str(target)


if __name__ == "__main__":
  import sys

  if len(sys.argv) < 2:
    print("Usage: python video_chunker.py <video_file>")
    raise SystemExit(1)

  video_file = sys.argv[1]
  print(f"Chunking {video_file}...")
  chunk_paths = chunk_video(video_file)
  print(f"Created {len(chunk_paths)} chunks.")
