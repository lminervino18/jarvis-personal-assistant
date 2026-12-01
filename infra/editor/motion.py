"""Finds where things move in raw BGR frames read from stdin, for a camera that follows the play.

Usage: motion.py <width> <height> <fps>
Writes one JSON line per frame: {"t": seconds, "x": 0-1, "y": 0-1, "amount": share that moved},
without x and y when almost nothing moved.
"""

import json
import sys

import cv2
import numpy as np


def main() -> None:
    width, height, fps = int(sys.argv[1]), int(sys.argv[2]), float(sys.argv[3])
    size = width * height * 3
    kernel = np.ones((3, 3), np.uint8)
    previous = None
    index = 0
    while True:
        data = sys.stdin.buffer.read(size)
        if len(data) < size:
            break
        frame = np.frombuffer(data, np.uint8).reshape(height, width, 3)
        gray = cv2.GaussianBlur(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), (5, 5), 0)
        sample = {"t": round(index / fps, 3), "amount": 0.0}
        if previous is not None:
            _, mask = cv2.threshold(cv2.absdiff(gray, previous), 18, 255, cv2.THRESH_BINARY)
            mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, kernel)
            moments = cv2.moments(mask, True)
            amount = moments["m00"] / (width * height)
            sample["amount"] = round(float(amount), 4)
            if amount > 0.002:
                sample["x"] = round(float(moments["m10"] / moments["m00"] / width), 4)
                sample["y"] = round(float(moments["m01"] / moments["m00"] / height), 4)
        previous = gray
        sys.stdout.write(json.dumps(sample) + "\n")
        index += 1
    sys.stdout.flush()


if __name__ == "__main__":
    main()
