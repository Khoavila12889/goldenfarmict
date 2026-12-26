"""Build static browser-only pilot assets after npm ci; no user data."""
from pathlib import Path
from shutil import copy2, copytree
import urllib.request
from models import PIN, digest
root=Path(__file__).resolve().parent
dist=root/"dist"; dist.mkdir(exist_ok=True)
for f in (root/"static").iterdir(): copy2(f,dist/f.name)
assets=dist/"assets"; assets.mkdir(exist_ok=True)
files={
  "yunet.onnx":("face_detection_yunet/face_detection_yunet_2023mar.onnx","8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"),
  "sface-int8.onnx":("face_recognition_sface/face_recognition_sface_2021dec_int8.onnx","2b0e941e6f16cc048c20aee0c8e31f569118f65d702914540f7bfdc14048d78a")}
for name,(remote,sha) in files.items():
    p=assets/name
    if not p.exists() or digest(p)!=sha:
        tmp=p.with_suffix(".part")
        with urllib.request.urlopen(f"https://media.githubusercontent.com/media/opencv/opencv_zoo/{PIN}/models/{remote}",timeout=60) as r,tmp.open("wb") as f:
            while (b:=r.read(1024*1024)): f.write(b)
        if digest(tmp)!=sha: tmp.unlink(); raise RuntimeError(f"Invalid SHA256: {name}")
        tmp.replace(p)
for name in ("ort.wasm.min.js","ort-wasm-simd-threaded.mjs","ort-wasm-simd-threaded.wasm"):
    copy2(root/"node_modules"/"onnxruntime-web"/"dist"/name,assets/name)
for name in ("LICENSE-YuNet.txt","LICENSE-SFace.txt","LICENSE-ONNXRuntime.txt"):
    copy2(root/name,assets/name)
notice=assets/"ThirdPartyNotices-ONNXRuntime.txt"
if not notice.exists() or digest(notice)!="143764b952fdb1a7c69ce653bfba74a7744d6a8a573bfb73e235fba356c83de3":
    data=urllib.request.urlopen("https://raw.githubusercontent.com/microsoft/onnxruntime/v1.31.1/ThirdPartyNotices.txt",timeout=60).read()
    if __import__("hashlib").sha256(data).hexdigest()!="143764b952fdb1a7c69ce653bfba74a7744d6a8a573bfb73e235fba356c83de3": raise RuntimeError("Third-party notice digest mismatch")
    notice.write_bytes(data)
print("dist/ ready: HTTPS static hosting only, no backend or uploads.")
