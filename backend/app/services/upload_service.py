import os
import asyncio
import uuid
from fastapi import HTTPException, UploadFile

ALLOWED_EXTENSIONS = {'.pdf', '.doc', '.docx', '.xlsx', '.jpg', '.jpeg', '.png', '.webp', '.webm', '.ogg', '.m4a', '.mp3'}
MAX_FILE_SIZE = 10 * 1024 * 1024  # 10 MB

# Nén ảnh Chat (chuẩn go-live): cạnh dài tối đa 1920, WebP q82 giữ alpha.
# Frontend đã nén trước upload; server nén lại làm lưới an toàn cho client cũ.
IMAGE_EXTENSIONS = {'.jpg', '.jpeg', '.png', '.webp'}
CHAT_IMAGE_MAX_EDGE = 1920
CHAT_IMAGE_COMPRESS_BYTES = 600 * 1024

_BACKEND_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(__file__)))

UPLOAD_BASE = os.path.join(_BACKEND_ROOT, 'uploads', 'todos')
CHAT_UPLOAD_BASE = os.path.join(_BACKEND_ROOT, 'uploads', 'chat')
FORUM_UPLOAD_BASE = os.path.join(_BACKEND_ROOT, 'uploads', 'forum')


def _ensure_dir(base_dir: str):
    os.makedirs(base_dir, exist_ok=True)


def _validate(file: UploadFile):
    if not file.filename:
        raise HTTPException(status_code=400, detail="Tên file không hợp lệ")

    ext = os.path.splitext(file.filename)[1].lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Định dạng '{ext}' không được hỗ trợ. "
                   f"Chỉ chấp nhận: {', '.join(ALLOWED_EXTENSIONS)}"
        )


async def _store(file: UploadFile, base_dir: str, url_prefix: str) -> dict:
    _ensure_dir(base_dir)
    _validate(file)

    content = await file.read()
    if len(content) > MAX_FILE_SIZE:
        raise HTTPException(
            status_code=400,
            detail="Dung lượng file vượt quá giới hạn 10MB"
        )

    ext = os.path.splitext(file.filename)[1].lower()
    stored_name = f"{uuid.uuid4().hex}{ext}"
    file_path = os.path.join(base_dir, stored_name)

    with open(file_path, "wb") as f:
        f.write(content)

    return {
        "file_name": file.filename,
        "stored_name": stored_name,
        "file_type": ext.lstrip('.'),
        "file_size": len(content),
        "file_url": f"{url_prefix}/{stored_name}",
    }


def _load_pillow_image(path: str):
    """Mở ảnh bằng Pillow, tôn trọng EXIF orientation. None nếu không đọc được
    hoặc là ảnh động (giữ nguyên gốc, không nén hỏng)."""
    try:
        from PIL import Image, ImageOps
        img = Image.open(path)
        if getattr(img, 'n_frames', 1) > 1:
            img.close()
            return None
        img = ImageOps.exif_transpose(img)
        img.load()
        return img
    except Exception:
        return None


def _save_webp(img, path: str, quality: int) -> int:
    if img.mode not in ('RGB', 'RGBA'):
        img = img.convert('RGBA' if 'transparency' in img.info or img.mode in ('LA', 'PA') else 'RGB')
    tmp = f"{path}.tmp-{uuid.uuid4().hex[:8]}"
    try:
        img.save(tmp, 'WEBP', quality=quality, method=4)
        size = os.path.getsize(tmp)
        os.replace(tmp, path)
        return size
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def compress_chat_image_file(path: str, ext: str, size: int):
    """Nén ảnh Chat đã lưu. Trả (path_mới, ext_mới, size_mới) nếu nén được và
    nhẹ hơn gốc; ngược lại None (giữ nguyên file gốc)."""
    if ext not in IMAGE_EXTENSIONS:
        return None
    img = _load_pillow_image(path)
    if img is None:
        return None
    try:
        long_edge = max(img.size)
        if size <= CHAT_IMAGE_COMPRESS_BYTES and long_edge <= CHAT_IMAGE_MAX_EDGE:
            return None
        if long_edge > CHAT_IMAGE_MAX_EDGE:
            img.thumbnail((CHAT_IMAGE_MAX_EDGE, CHAT_IMAGE_MAX_EDGE))
        new_path = os.path.splitext(path)[0] + '.webp'
        new_size = _save_webp(img, new_path, quality=82)
        if new_size >= size:
            if new_path != path and os.path.exists(new_path):
                os.unlink(new_path)
            return None
        if new_path != path and os.path.exists(path):
            os.unlink(path)
        return new_path, '.webp', new_size
    except Exception:
        return None
    finally:
        img.close()


def chat_image_thumbnail(path: str, width: int):
    """Thumbnail WebP cache trên đĩa cho ảnh Chat đã gửi (kể cả ảnh cũ nặng).
    Trả đường dẫn thumbnail, hoặc chính file gốc nếu thumbnail không nhẹ hơn,
    hoặc None nếu không phải ảnh đọc được."""
    ext = os.path.splitext(path)[1].lower()
    if ext not in IMAGE_EXTENSIONS or not os.path.exists(path):
        return None
    width = max(160, min(1080, int(width)))
    thumb_dir = os.path.join(CHAT_UPLOAD_BASE, 'thumbs')
    stem = os.path.splitext(os.path.basename(path))[0]
    thumb_path = os.path.join(thumb_dir, f"{stem}_{width}.webp")
    if os.path.exists(thumb_path):
        return thumb_path
    img = _load_pillow_image(path)
    if img is None:
        return None
    try:
        if max(img.size) <= width and os.path.getsize(path) <= 120 * 1024:
            return path
        img.thumbnail((width, width))
        os.makedirs(thumb_dir, exist_ok=True)
        size = _save_webp(img, thumb_path, quality=78)
        if size >= os.path.getsize(path):
            os.unlink(thumb_path)
            return path
        return thumb_path
    except Exception:
        return None
    finally:
        img.close()


async def save_upload(file: UploadFile) -> dict:
    return await _store(file, UPLOAD_BASE, "/api/uploads/todos")


async def save_chat_upload(file: UploadFile) -> dict:
    _ensure_dir(CHAT_UPLOAD_BASE)
    _validate(file)
    ext = os.path.splitext(file.filename)[1].lower()
    stored_name = f"{uuid.uuid4().hex}{ext}"
    path = os.path.join(CHAT_UPLOAD_BASE, stored_name)
    size = 0
    try:
        with open(path, "xb") as destination:
            while chunk := await file.read(256 * 1024):
                size += len(chunk)
                if size > MAX_FILE_SIZE:
                    raise HTTPException(status_code=413, detail="Dung lượng file vượt quá giới hạn 10MB")
                await asyncio.to_thread(destination.write, chunk)
        # Lưới an toàn phía server: client cũ chưa nén thì server nén.
        display_name = file.filename
        if ext in IMAGE_EXTENSIONS:
            compressed = await asyncio.to_thread(compress_chat_image_file, path, ext, size)
            if compressed:
                path, ext, size = compressed
                stored_name = os.path.basename(path)
                display_name = os.path.splitext(display_name)[0] + ext
        return {"file_name": display_name, "stored_name": stored_name,
                "file_type": ext.lstrip('.'), "file_size": size,
                "file_url": f"/api/chat/uploads/{stored_name}"}
    except BaseException:
        if os.path.exists(path):
            os.unlink(path)
        raise


async def save_forum_upload(file: UploadFile) -> dict:
    return await _store(file, FORUM_UPLOAD_BASE, "/api/forum/uploads")


def delete_stored_file(stored_name: str) -> bool:
    file_path = os.path.join(UPLOAD_BASE, stored_name)
    if os.path.exists(file_path):
        os.remove(file_path)
        return True
    return False


def delete_chat_stored_file(stored_name: str) -> bool:
    file_path = os.path.join(CHAT_UPLOAD_BASE, stored_name)
    stem = os.path.splitext(stored_name)[0]
    thumb_dir = os.path.join(CHAT_UPLOAD_BASE, 'thumbs')
    if os.path.isdir(thumb_dir):
        for name in os.listdir(thumb_dir):
            if name.startswith(stem + '_'):
                try:
                    os.remove(os.path.join(thumb_dir, name))
                except OSError:
                    pass
    if os.path.exists(file_path):
        os.remove(file_path)
        return True
    return False
