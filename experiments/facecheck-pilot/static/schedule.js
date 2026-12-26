/* Lab-only shift rule; no direction inference and no production writes. */
(function(root){"use strict";
const defaultWindows={inStart:"06:30",inEnd:"09:00",outStart:"16:30",outEnd:"19:00"};
function minutes(s){if(typeof s!=="string"||!/^\d{2}:\d{2}$/.test(s))throw Error("Giờ không hợp lệ");let [h,m]=s.split(":").map(Number);if(h>23||m>59)throw Error("Giờ không hợp lệ");return h*60+m}
function validate(w){const a=minutes(w.inStart),b=minutes(w.inEnd),c=minutes(w.outStart),d=minutes(w.outEnd);if(!(a<=b&&b<c&&c<=d))throw Error("Hai khung giờ phải theo thứ tự sáng → chiều, không chồng lấn");return [a,b,c,d]}
function dayKey(t){return [t.getFullYear(),String(t.getMonth()+1).padStart(2,"0"),String(t.getDate()).padStart(2,"0")].join("-")}
function classify(t,w){if(!(t instanceof Date)||isNaN(t))throw Error("Giờ quan sát không hợp lệ");let [a,b,c,d]=validate(w),m=t.getHours()*60+t.getMinutes();return m>=a&&m<=b?"in":m>=c&&m<=d?"out":null}
function observe(records,{code,at,score},w=defaultWindows){
const t=new Date(at);if(!/^[a-zA-Z0-9_-]{1,24}$/.test(code)||!Number.isFinite(score)||score<.55||score>1.001)return{changed:false,reason:"Không đủ điểm xác minh"};
const type=classify(t,w);if(!type)return{changed:false,reason:"Ngoài khung giờ ca"};
const day=dayKey(t),id=code+"|"+day,old=records.get(id)||{code,day,inAt:null,outAt:null,observations:0,exceptions:[]},iso=t.toISOString(),prev=type==="in"?old.inAt:old.outAt;
let change=!prev||(type==="in"?t<new Date(prev):t>new Date(prev));
const next={...old,observations:old.observations+1,[type+"At"]:change?iso:prev};next.exceptions=next.outAt&&!next.inAt?["Thiếu Check-in; cần đối chiếu"]:[];records.set(id,next);
return{changed:change,type,record:next,reason:type==="in"?(change?"Giữ giờ vào sớm nhất":"Đã có giờ vào"):(change?"Cập nhật giờ ra gần nhất; chưa chốt":"Không thay đổi giờ ra")}}
const api={defaultWindows,validate,classify,observe,dayKey};root.FaceSchedule=api;if(typeof module!=="undefined")module.exports=api})(typeof window!=="undefined"?window:globalThis);
