"""Run inside built image. Prompts for secrets; generates shell-safe dotenv."""
from getpass import getpass
from secrets import token_urlsafe
from cryptography.fernet import Fernet
from werkzeug.security import generate_password_hash
import re, pathlib, os
path=pathlib.Path("/config/.env")
if path.exists():raise SystemExit(".env đã có, không ghi đè.")
host=input("Tên miền HTTPS (ví dụ facecheck.example.com): ").strip().lower()
if not re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?",host) or "." not in host:raise SystemExit("Tên miền không hợp lệ")
a=getpass("Mật khẩu quản trị >=16 ký tự: ");b=getpass("Mật khẩu trạm khác, >=16 ký tự: ")
if min(len(a),len(b))<16 or a==b:raise SystemExit("Yêu cầu mật khẩu dài và khác nhau")
vals={"FACE_SECRET_KEY":token_urlsafe(48),"FACE_TEMPLATE_KEY":Fernet.generate_key().decode(),"FACE_ADMIN_HASH":generate_password_hash(a),"FACE_KIOSK_HASH":generate_password_hash(b),"FACE_HOSTS":host,"FACE_WINDOWS":"06:30,09:00,16:30,19:00","FACE_DB":"/data/facecheck.sqlite3"}
# single quotes protect password hash dollar signs in Compose dotenv
fd=os.open(path,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
with os.fdopen(fd,"w") as f:
 for k,v in vals.items():f.write(f"{k}='{v}'\n")
print("Đã tạo .env; giữ khóa an toàn, không commit.")
