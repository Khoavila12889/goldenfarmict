from pathlib import Path
import hashlib, urllib.request
ROOT=Path(__file__).resolve().parent
PIN="48b10fa505aeb51fbd127fc60a5c660040e823b7"
MODELS={
"face_detection_yunet_2023mar.onnx":("face_detection_yunet","8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"),
"face_recognition_sface_2021dec.onnx":("face_recognition_sface","0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79")}
def digest(path):
    h=hashlib.sha256()
    with path.open("rb") as f:
        for b in iter(lambda:f.read(1024*1024),b""): h.update(b)
    return h.hexdigest()
def prepare():
    for name,(folder,sha) in MODELS.items():
        p=ROOT/"models"/name; p.parent.mkdir(exist_ok=True)
        if p.exists() and digest(p)==sha: continue
        url=f"https://media.githubusercontent.com/media/opencv/opencv_zoo/{PIN}/models/{folder}/{name}"
        tmp=p.with_suffix(".part")
        with urllib.request.urlopen(url,timeout=60) as r,tmp.open("wb") as out:
            while (b:=r.read(1024*1024)): out.write(b)
        if digest(tmp)!=sha:
            tmp.unlink(); raise RuntimeError("Sai SHA-256 của model "+name)
        tmp.replace(p)
        print("Đã kiểm tra SHA-256:",name)
if __name__=="__main__": prepare()
