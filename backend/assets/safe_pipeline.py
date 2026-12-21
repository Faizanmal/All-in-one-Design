"""
Safe asset processing pipeline.

Validates uploads before persistence: size/quota, path traversal, magic bytes,
malicious SVG, polyglots, zip bombs, and oversized images. Raster images are
re-encoded via Pillow so embedded polyglot tails cannot survive.

Honest limits:
- SVG is allowed only after structural deny-list checks (not a full browser sandbox).
- Video/audio are size+magic checked only in this slice (no transcoding).
- Re-encoding rasters may slightly change pixels — never replaces canvas design_data.
"""
from __future__ import annotations

import io
import re
import uuid
import zipfile
from dataclasses import dataclass
from typing import BinaryIO, Optional

from django.conf import settings
from django.core.files.uploadedfile import InMemoryUploadedFile, UploadedFile


class AssetSafetyError(Exception):
    def __init__(self, message: str, code: str):
        super().__init__(message)
        self.message = message
        self.code = code


@dataclass
class SafeAssetResult:
    content: bytes
    filename: str
    mime_type: str
    asset_type: str
    width: Optional[int]
    height: Optional[int]
    file_size: int
    sanitized: bool
    notes: str


# --- magic / sniff -----------------------------------------------------------

_MAGIC = {
    "png": b"\x89PNG\r\n\x1a\n",
    "jpeg": b"\xff\xd8\xff",
    "gif": b"GIF8",
    "webp": b"RIFF",  # need WEBP at 8
    "zip": b"PK\x03\x04",
    "zip_empty": b"PK\x05\x06",
    "pdf": b"%PDF",
}

_SVG_DANGEROUS = re.compile(
    r"(?is)(<script[\s>]|javascript:|on\w+\s*=|<foreignObject[\s>]|<iframe[\s>]|"
    r"<embed[\s>]|<object[\s>]|<use[^>]+href\s*=\s*[\"']\s*https?:|"
    r"data:text/html|xlink:href\s*=\s*[\"']\s*javascript:)"
)

_TRAVERSAL = re.compile(r"(\.\.|[\\/]|\x00)")


def safe_upload_enabled() -> bool:
    return getattr(settings, "ASSET_SAFE_UPLOAD", True) is not False


def max_file_bytes() -> int:
    return int(getattr(settings, "ASSET_MAX_FILE_BYTES", 10 * 1024 * 1024))


def max_user_bytes() -> int:
    return int(getattr(settings, "ASSET_MAX_USER_BYTES", 200 * 1024 * 1024))


def max_user_count() -> int:
    return int(getattr(settings, "ASSET_MAX_COUNT_PER_USER", 500))


def max_image_pixels() -> int:
    return int(getattr(settings, "ASSET_MAX_IMAGE_PIXELS", 4096 * 4096))


def max_image_edge() -> int:
    return int(getattr(settings, "ASSET_MAX_IMAGE_EDGE", 8192))


def max_zip_entries() -> int:
    return int(getattr(settings, "ASSET_MAX_ZIP_ENTRIES", 64))


def max_zip_uncompressed_ratio() -> float:
    return float(getattr(settings, "ASSET_MAX_ZIP_RATIO", 100.0))


def sanitize_filename(name: str) -> str:
    if not name or not str(name).strip():
        raise AssetSafetyError("Filename missing", "filename_missing")
    base = str(name).replace("\\", "/").split("/")[-1]
    if _TRAVERSAL.search(base) or base in (".", "..") or "\x00" in base:
        raise AssetSafetyError("Path traversal in filename blocked", "path_traversal")
    # Keep a conservative charset
    cleaned = re.sub(r"[^A-Za-z0-9._\- ]+", "_", base).strip(" .")
    if not cleaned or cleaned in (".", ".."):
        raise AssetSafetyError("Invalid filename", "filename_invalid")
    if len(cleaned) > 180:
        cleaned = cleaned[:180]
    return cleaned


def _read_all(file_obj: BinaryIO | UploadedFile, limit: int) -> bytes:
    if hasattr(file_obj, "seek"):
        try:
            file_obj.seek(0)
        except Exception:
            pass
    chunks = []
    total = 0
    chunk_iter = file_obj.chunks() if hasattr(file_obj, "chunks") else None
    if chunk_iter:
        for chunk in chunk_iter:
            total += len(chunk)
            if total > limit:
                raise AssetSafetyError(
                    f"File exceeds max size ({limit} bytes)",
                    "file_too_large",
                )
            chunks.append(chunk)
    else:
        data = file_obj.read(limit + 1)
        if len(data) > limit:
            raise AssetSafetyError(
                f"File exceeds max size ({limit} bytes)",
                "file_too_large",
            )
        return data
    return b"".join(chunks)


def _sniff(data: bytes) -> set[str]:
    kinds = set()
    if data.startswith(_MAGIC["png"]):
        kinds.add("png")
    if data.startswith(_MAGIC["jpeg"]):
        kinds.add("jpeg")
    if data.startswith(_MAGIC["gif"]):
        kinds.add("gif")
    if data.startswith(_MAGIC["webp"]) and len(data) >= 12 and data[8:12] == b"WEBP":
        kinds.add("webp")
    if data.startswith(_MAGIC["zip"]) or data.startswith(_MAGIC["zip_empty"]):
        kinds.add("zip")
    if data.startswith(_MAGIC["pdf"]):
        kinds.add("pdf")
    head = data[:256].lstrip().lower()
    if head.startswith(b"<svg") or b"<svg" in data[:2048].lower():
        kinds.add("svg")
    if head.startswith(b"<!doctype html") or head.startswith(b"<html"):
        kinds.add("html")
    return kinds


def _reject_polyglot(kinds: set[str], asset_type: str, data: bytes) -> None:
    # Image claim must not also be zip/pdf/html
    if asset_type in ("image", "icon"):
        bad = kinds & {"zip", "pdf", "html"}
        if bad and (kinds & {"png", "jpeg", "gif", "webp"}):
            raise AssetSafetyError(
                f"Polyglot file blocked ({','.join(sorted(bad))})",
                "polyglot_blocked",
            )
        if "html" in kinds:
            raise AssetSafetyError("HTML disguised as image blocked", "polyglot_blocked")
        # Embedded archive / HTML after a valid image header (classic polyglot)
        window = data[:65536]
        if b"PK\x03\x04" in window[8:] or b"%PDF" in window[8:]:
            raise AssetSafetyError(
                "Embedded archive/PDF polyglot blocked",
                "polyglot_blocked",
            )
        if b"<html" in window.lower() or b"<script" in window.lower():
            raise AssetSafetyError(
                "Embedded HTML/script polyglot blocked",
                "polyglot_blocked",
            )
    if asset_type == "svg" and (kinds & {"zip", "pdf"}):
        raise AssetSafetyError("Polyglot SVG blocked", "polyglot_blocked")


def _check_zip_bomb(data: bytes) -> None:
    if not (data.startswith(_MAGIC["zip"]) or data.startswith(_MAGIC["zip_empty"])):
        return
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            infos = zf.infolist()
            if len(infos) > max_zip_entries():
                raise AssetSafetyError(
                    "Zip entry count exceeds limit",
                    "zip_bomb_blocked",
                )
            compressed = sum(i.compress_size for i in infos) or 1
            uncompressed = sum(i.file_size for i in infos)
            if uncompressed > max_file_bytes() * 2:
                raise AssetSafetyError(
                    "Zip uncompressed size too large",
                    "zip_bomb_blocked",
                )
            ratio = uncompressed / float(compressed)
            if ratio > max_zip_zip_ratio_safe():
                raise AssetSafetyError(
                    "Zip compression ratio too high (bomb heuristic)",
                    "zip_bomb_blocked",
                )
    except AssetSafetyError:
        raise
    except zipfile.BadZipFile:
        raise AssetSafetyError("Corrupt zip archive", "zip_corrupt")
    except Exception as exc:
        raise AssetSafetyError(f"Zip inspection failed: {exc}", "zip_inspect_failed")


def max_zip_zip_ratio_safe() -> float:
    return max_zip_uncompressed_ratio()


def _validate_svg(data: bytes) -> bytes:
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        try:
            text = data.decode("latin-1")
        except Exception as exc:
            raise AssetSafetyError(f"SVG decode failed: {exc}", "svg_invalid") from exc

    if "<svg" not in text.lower():
        raise AssetSafetyError("Not a valid SVG root", "svg_invalid")
    if _SVG_DANGEROUS.search(text):
        raise AssetSafetyError(
            "Malicious SVG constructs blocked (script/handlers/foreignObject)",
            "svg_malicious",
        )
    # Bound size of expanded entities-ish: reject huge ENTITY abuse
    if "<!ENTITY" in text.upper() and text.upper().count("<!ENTITY") > 5:
        raise AssetSafetyError("SVG entity expansion risk blocked", "svg_xxe_risk")
    return text.encode("utf-8")


def _reencode_raster(data: bytes) -> tuple[bytes, str, int, int]:
    try:
        from PIL import Image
    except ImportError as exc:
        raise AssetSafetyError("Pillow required for image safety", "pillow_missing") from exc

    try:
        img = Image.open(io.BytesIO(data))
        img.load()  # force decode — fails on truncated
    except Exception as exc:
        raise AssetSafetyError(f"Corrupt or unsupported image: {exc}", "image_corrupt") from exc

    w, h = img.size
    if w <= 0 or h <= 0:
        raise AssetSafetyError("Invalid image dimensions", "image_dimensions")
    if w > max_image_edge() or h > max_image_edge() or (w * h) > max_image_pixels():
        raise AssetSafetyError(
            f"Image dimensions too large ({w}x{h})",
            "image_too_large",
        )

    # Normalize to PNG (strips polyglot overlays / EXIF exploits payloads)
    if img.mode not in ("RGB", "RGBA", "L", "LA", "P"):
        img = img.convert("RGBA")
    elif img.mode == "P":
        img = img.convert("RGBA")

    out = io.BytesIO()
    img.save(out, format="PNG", optimize=True)
    return out.getvalue(), "image/png", w, h


def check_user_quota(user, incoming_size: int) -> None:
    from assets.models import Asset
    from django.db.models import Sum

    count = Asset.objects.filter(user=user).count()
    if count >= max_user_count():
        raise AssetSafetyError(
            f"Asset count quota exceeded ({max_user_count()})",
            "quota_count",
        )
    used = (
        Asset.objects.filter(user=user).aggregate(total=Sum("file_size")).get("total")
        or 0
    )
    if used + incoming_size > max_user_bytes():
        raise AssetSafetyError(
            f"Storage quota exceeded ({max_user_bytes()} bytes)",
            "quota_bytes",
        )


def process_upload(
    file_obj: UploadedFile,
    asset_type: str,
    *,
    user=None,
    original_name: Optional[str] = None,
) -> SafeAssetResult:
    """
    Run the full safety pipeline. Raises AssetSafetyError on reject.
    """
    if not file_obj:
        raise AssetSafetyError("Missing file", "file_missing")

    name = sanitize_filename(original_name or getattr(file_obj, "name", "") or "upload.bin")
    limit = max_file_bytes()
    declared = getattr(file_obj, "size", None)
    if declared is not None and declared > limit:
        raise AssetSafetyError(
            f"File exceeds max size ({limit} bytes)",
            "file_too_large",
        )

    data = _read_all(file_obj, limit)
    if not data:
        raise AssetSafetyError("Empty file", "file_empty")

    if user is not None:
        check_user_quota(user, len(data))

    kinds = _sniff(data)
    _reject_polyglot(kinds, asset_type, data)

    # Zip never allowed as image/svg/icon
    if asset_type in ("image", "icon", "svg") and "zip" in kinds:
        _check_zip_bomb(data)
        raise AssetSafetyError(
            "Archive/zip payload not allowed for this asset type",
            "zip_bomb_blocked",
        )

    # Always inspect zip bombs if zip magic present (e.g. font packaged)
    if "zip" in kinds:
        _check_zip_bomb(data)

    width = height = None
    mime = getattr(file_obj, "content_type", None) or "application/octet-stream"
    sanitized = False
    notes = "validated"

    if asset_type in ("image", "icon"):
        if not (kinds & {"png", "jpeg", "gif", "webp"}):
            raise AssetSafetyError(
                "Content is not a recognized raster image",
                "magic_mismatch",
            )
        data, mime, width, height = _reencode_raster(data)
        sanitized = True
        notes = "raster_reencoded_png"
        # force safe extension
        stem = name.rsplit(".", 1)[0] if "." in name else name
        name = f"{stem}.png"

    elif asset_type == "svg":
        if "svg" not in kinds and b"<svg" not in data[:4096].lower():
            raise AssetSafetyError("Content is not SVG", "magic_mismatch")
        data = _validate_svg(data)
        mime = "image/svg+xml"
        notes = "svg_deny_list_checked"
        if not name.lower().endswith(".svg"):
            name = f"{name}.svg"

    else:
        # font/video/audio — size+zip bomb already checked; still block HTML
        if "html" in kinds:
            raise AssetSafetyError("HTML payload blocked", "html_blocked")
        notes = "type_passthrough_size_checked"

    # Unique storage name (never trust client path)
    unique = f"{uuid.uuid4().hex}_{name}"
    return SafeAssetResult(
        content=data,
        filename=unique,
        mime_type=mime,
        asset_type=asset_type,
        width=width,
        height=height,
        file_size=len(data),
        sanitized=sanitized,
        notes=notes,
    )


def to_uploaded_file(result: SafeAssetResult) -> InMemoryUploadedFile:
    buf = io.BytesIO(result.content)
    return InMemoryUploadedFile(
        file=buf,
        field_name="file",
        name=result.filename,
        content_type=result.mime_type,
        size=result.file_size,
        charset=None,
    )
