"""Finds faces in raw BGR frames read from stdin with OpenCV's YuNet detector.

Usage: faces.py <model.onnx> <width> <height> <fps>
Writes one JSON line per frame: {"t": seconds, "faces": [[x, y, w, h, score], ...]},
boxes as fractions of the frame.
"""

import json
import sys

import cv2
import numpy as np


def main() -> None:
    model, width, height, fps = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), float(sys.argv[4])
    detector = cv2.FaceDetectorYN.create(model, "", (width, height), 0.75, 0.3, 20)
    size = width * height * 3
    index = 0
    while True:
        data = sys.stdin.buffer.read(size)
        if len(data) < size:
            break
        frame = np.frombuffer(data, np.uint8).reshape(height, width, 3)
        _, faces = detector.detect(frame)
        boxes = []
        if faces is not None:
            for face in faces:
                boxes.append([round(float(face[0]) / width, 4), round(float(face[1]) / height, 4), round(float(face[2]) / width, 4), round(float(face[3]) / height, 4), round(float(face[14]), 3)])
        sys.stdout.write(json.dumps({"t": round(index / fps, 3), "faces": boxes}) + "\n")
        index += 1
    sys.stdout.flush()


if __name__ == "__main__":
    main()
