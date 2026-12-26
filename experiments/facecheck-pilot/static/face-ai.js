/* Browser-only experimental verification with official OpenCV Zoo ONNX models.
   YuNet tensor/output convention and SFace landmark template follow OpenCV 4.13.
   Images and embeddings are held in RAM only, not uploaded. */
(function(root){
"use strict";
const size=640, target=[[38.2946,51.6963],[73.5318,51.5014],[56.0252,71.7366],[41.5493,92.3655],[70.7299,92.2041]];
const dot=(a,b)=>a.reduce((sum,v,i)=>sum+v*b[i],0);
function normalize(a){let n=Math.sqrt(dot(a,a));if(!Number.isFinite(n)||n<=0)throw Error("Đặc trưng AI không hợp lệ");return Float32Array.from(a,v=>v/n)}
const clamp=v=>Math.max(0,Math.min(1,v));
function iou(a,b){let x=Math.max(a.x,b.x),y=Math.max(a.y,b.y),w=Math.max(0,Math.min(a.x+a.w,b.x+b.w)-x),h=Math.max(0,Math.min(a.y+a.h,b.y+b.h)-y),i=w*h;return i/(a.w*a.h+b.w*b.h-i||1)}
function decode(outputs){let boxes=[];
for(const s of [8,16,32]){const cls=outputs["cls_"+s].data,obj=outputs["obj_"+s].data,b=outputs["bbox_"+s].data,k=outputs["kps_"+s].data,cols=size/s;
for(let i=0;i<cls.length;i++){let score=Math.sqrt(clamp(cls[i])*clamp(obj[i]));if(!Number.isFinite(score)||score<0.85)continue;let x=i%cols,y=Math.floor(i/cols),w=Math.exp(b[i*4+2])*s,h=Math.exp(b[i*4+3])*s;if(!Number.isFinite(w+h)||w<=0||h<=0)continue;let cx=(x+b[i*4])*s,cy=(y+b[i*4+1])*s;let pts=Array.from({length:5},(_,n)=>[(k[i*10+n*2]+x)*s,(k[i*10+n*2+1]+y)*s]);boxes.push({x:cx-w/2,y:cy-h/2,w,h,pts,score})}}
boxes.sort((a,b)=>b.score-a.score);let keep=[];for(const b of boxes.slice(0,500)){if(keep.every(a=>iou(a,b)<=.3))keep.push(b)}return keep;}
function similarity(src,dst=target){const mx=src.reduce((a,p)=>a+p[0],0)/src.length,my=src.reduce((a,p)=>a+p[1],0)/src.length,ux=dst.reduce((a,p)=>a+p[0],0)/dst.length,uy=dst.reduce((a,p)=>a+p[1],0)/dst.length;let a=0,b=0,den=0;for(let i=0;i<src.length;i++){let x=src[i][0]-mx,y=src[i][1]-my,u=dst[i][0]-ux,v=dst[i][1]-uy;a+=x*u+y*v;b+=x*v-y*u;den+=x*x+y*y}if(!Number.isFinite(den)||den<1)throw Error("Không căn chỉnh được mặt");a/=den;b/=den;return[a,b,-b,a,ux-a*mx+b*my,uy-b*mx-a*my];}
function tensorData(rgba,w,h,bgr){const n=w*h,v=new Float32Array(n*3);for(let i=0;i<n;i++){const p=i*4;v[i]=rgba[p+(bgr?2:0)];v[n+i]=rgba[p+1];v[2*n+i]=rgba[p+(bgr?0:2)]}return v}
function makeCanvas(w,h){let c=document.createElement("canvas");c.width=w;c.height=h;return c}
function loadImage(base64){return new Promise((res,rej)=>{const i=new Image();i.onload=()=>res(i);i.onerror=()=>rej(Error("Không đọc được khung ảnh"));i.src="data:image/jpeg;base64,"+base64})}
let loading=null;
function initialize(){if(!loading){loading=(async()=>{if(!root.ort)throw Error("Runtime AI chưa tải");root.ort.env.logLevel="error";root.ort.env.wasm.numThreads=1;root.ort.env.wasm.proxy=false;root.ort.env.wasm.wasmPaths=new URL("./assets/",location.href).href;const opts={executionProviders:["wasm"],logSeverityLevel:3};const detector=await root.ort.InferenceSession.create("./assets/yunet.onnx",opts);const recognizer=await root.ort.InferenceSession.create("./assets/sface-int8.onnx",opts);return {detector,recognizer}})().catch(e=>{loading=null;throw e})}return loading}
async function features(encoded){const {detector,recognizer}=await initialize(),img=await loadImage(encoded),c=makeCanvas(size,size),ctx=c.getContext("2d",{willReadFrequently:true}),scale=Math.min(size/img.naturalWidth,size/img.naturalHeight),w=Math.round(img.naturalWidth*scale),h=Math.round(img.naturalHeight*scale);ctx.fillStyle="#000";ctx.fillRect(0,0,size,size);ctx.drawImage(img,0,0,w,h);
const input=new root.ort.Tensor("float32",tensorData(ctx.getImageData(0,0,size,size).data,size,size,true),[1,3,size,size]);const result=await detector.run({[detector.inputNames[0]]:input});const faces=decode(result);if(faces.length!==1)throw Error("Cần đúng một khuôn mặt rõ trong khung");const f=faces[0];if(Math.min(f.w,f.h)<90||f.x<0||f.y<0||f.x+f.w>w||f.y+f.h>h)throw Error("Đưa mặt gần hơn và giữ trọn khuôn mặt trong khung");
const aligned=makeCanvas(112,112),ac=aligned.getContext("2d",{willReadFrequently:true});ac.fillStyle="#000";ac.fillRect(0,0,112,112);ac.setTransform(...similarity(f.pts));ac.drawImage(c,0,0);ac.setTransform(1,0,0,1,0,0);
const aiInput=new root.ort.Tensor("float32",tensorData(ac.getImageData(0,0,112,112).data,112,112,false),[1,3,112,112]);const output=await recognizer.run({[recognizer.inputNames[0]]:aiInput});return normalize(output[recognizer.outputNames[0]].data)}
const api={dot,normalize,decode,similarity,tensorData,initialize,features};root.FaceAI=api;if(typeof module!=="undefined")module.exports=api;
})(typeof window!=="undefined"?window:globalThis);
