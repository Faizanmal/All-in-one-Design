"""
Malicious fixture + safe upload pipeline behavior tests.
"""
from __future__ import annotations

import io
import zipfile

import pytest
from django.contrib.auth.models import User
from django.core.files.uploadedfile import SimpleUploadedFile
from PIL import Image
from rest_framework import status
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from assets.models import Asset
from assets.safe_pipeline import AssetSafetyError, process_upload, sanitize_filename
from projects.models import Project


def _client(user) -> APIClient:
    c = APIClient()
    tok = RefreshToken.for_user(user)
    c.credentials(HTTP_AUTHORIZATION=f"Bearer {str(tok.access_token)}")
    return c


def _png_bytes(w=32, h=32, color=(0, 128, 255)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (w, h), color).save(buf, format="PNG")
    return buf.getvalue()


def _malicious_svg() -> bytes:
    return b"""<?xml version="1.0"?>
<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">
  <script>alert('xss')</script>
  <rect width="10" height="10"/>
</svg>
"""


def _safe_svg() -> bytes:
    return b"""<?xml version="1.0"?>
<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">
  <rect width="10" height="10" fill="#00aa88"/>
</svg>
"""


def _polyglot_jpeg_zip() -> bytes:
    """Minimal JPEG SOI + embedded ZIP local header (polyglot)."""
    # JPEG SOI + APP0-ish filler then PK zip
    jpeg_head = b"\xff\xd8\xff\xe0" + b"\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
    jpeg_head += b"\xff\xd9"  # EOI early
    zip_payload = b"PK\x03\x04" + b"\x00" * 26 + b"evil.txt"
    return jpeg_head + zip_payload


def _zip_bomb_bytes() -> bytes:
    """Highly compressible zip — many zeros, high ratio."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        # ~2MB uncompressed of zeros in one entry
        zf.writestr("zeros.bin", b"\x00" * (2 * 1024 * 1024))
    return buf.getvalue()


def _traversal_name_file() -> SimpleUploadedFile:
    data = _png_bytes()
    return SimpleUploadedFile(
        name="../../etc/passwd.png",
        content=data,
        content_type="image/png",
    )


@pytest.fixture
def owner(db):
    return User.objects.create_user("asset_own", "aown@example.com", "Pass1234!")


@pytest.fixture
def other(db):
    return User.objects.create_user("asset_oth", "aoth@example.com", "Pass1234!")


@pytest.mark.django_db
class TestPipelineUnit:
    def test_sanitize_blocks_traversal(self):
        # Path prefixes are stripped to basename (cannot escape storage root)
        assert sanitize_filename("../secret.png") == "secret.png"
        assert sanitize_filename("foo/../../x.png") == "x.png"
        with pytest.raises(AssetSafetyError) as ei:
            sanitize_filename("..\x00evil.png")
        assert ei.value.code == "path_traversal"
        with pytest.raises(AssetSafetyError):
            sanitize_filename("")
        assert sanitize_filename("ok-image_01.PNG") == "ok-image_01.PNG"

    def test_malicious_svg_blocked(self):
        f = SimpleUploadedFile("x.svg", _malicious_svg(), "image/svg+xml")
        with pytest.raises(AssetSafetyError) as ei:
            process_upload(f, "svg")
        assert ei.value.code == "svg_malicious"

    def test_safe_svg_ok(self):
        f = SimpleUploadedFile("ok.svg", _safe_svg(), "image/svg+xml")
        result = process_upload(f, "svg")
        assert result.mime_type == "image/svg+xml"
        assert b"<script" not in result.content.lower()

    def test_polyglot_blocked(self):
        f = SimpleUploadedFile("p.jpg", _polyglot_jpeg_zip(), "image/jpeg")
        with pytest.raises(AssetSafetyError) as ei:
            process_upload(f, "image")
        assert ei.value.code == "polyglot_blocked"

    def test_oversized_image_dimensions(self, settings):
        settings.ASSET_MAX_IMAGE_EDGE = 64
        settings.ASSET_MAX_IMAGE_PIXELS = 64 * 64
        f = SimpleUploadedFile("big.png", _png_bytes(128, 128), "image/png")
        with pytest.raises(AssetSafetyError) as ei:
            process_upload(f, "image")
        assert ei.value.code == "image_too_large"

    def test_oversized_file_bytes(self, settings):
        settings.ASSET_MAX_FILE_BYTES = 100
        f = SimpleUploadedFile("big.png", _png_bytes(64, 64), "image/png")
        with pytest.raises(AssetSafetyError) as ei:
            process_upload(f, "image")
        assert ei.value.code == "file_too_large"

    def test_zip_bomb_blocked_as_image(self):
        f = SimpleUploadedFile("bomb.zip", _zip_bomb_bytes(), "application/zip")
        with pytest.raises(AssetSafetyError) as ei:
            process_upload(f, "image")
        assert ei.value.code in ("zip_bomb_blocked", "magic_mismatch", "polyglot_blocked")

    def test_zip_bomb_ratio(self, settings):
        settings.ASSET_MAX_ZIP_RATIO = 10.0
        data = _zip_bomb_bytes()
        f = SimpleUploadedFile("bomb.zip", data, "application/zip")
        with pytest.raises(AssetSafetyError) as ei:
            process_upload(f, "font")  # zip allowed type path still inspects bomb
        assert ei.value.code == "zip_bomb_blocked"

    def test_ordinary_png_ok(self):
        f = SimpleUploadedFile("photo.png", _png_bytes(), "image/png")
        result = process_upload(f, "image")
        assert result.sanitized is True
        assert result.mime_type == "image/png"
        assert result.width == 32
        assert result.file_size > 0

    def test_corrupt_image(self):
        f = SimpleUploadedFile("bad.png", b"\x89PNG\r\n\x1a\nNOTANIMAGE", "image/png")
        with pytest.raises(AssetSafetyError) as ei:
            process_upload(f, "image")
        assert ei.value.code == "image_corrupt"

    def test_missing_empty(self):
        f = SimpleUploadedFile("empty.png", b"", "image/png")
        with pytest.raises(AssetSafetyError) as ei:
            process_upload(f, "image")
        assert ei.value.code == "file_empty"


@pytest.mark.django_db
class TestUploadAPI:
    def test_ordinary_image_import_works(self, owner):
        c = _client(owner)
        r = c.post(
            "/api/v1/assets/upload/",
            {
                "file": SimpleUploadedFile("ok.png", _png_bytes(), "image/png"),
                "asset_type": "image",
                "name": "Hero",
            },
            format="multipart",
        )
        assert r.status_code == status.HTTP_201_CREATED, r.data
        assert r.data["asset_type"] == "image"
        assert r.data["width"] == 32
        assert "trace_id" in r.data
        assert r.data["safety"]["pipeline"] == "enabled"
        assert Asset.objects.filter(user=owner).count() == 1

    def test_malicious_svg_api_blocked(self, owner):
        c = _client(owner)
        r = c.post(
            "/api/v1/assets/upload/",
            {
                "file": SimpleUploadedFile("x.svg", _malicious_svg(), "image/svg+xml"),
                "asset_type": "svg",
            },
            format="multipart",
        )
        assert r.status_code == status.HTTP_400_BAD_REQUEST
        assert r.data.get("code") == "svg_malicious"
        assert "trace_id" in r.data
        assert Asset.objects.filter(user=owner).count() == 0

    def test_polyglot_api_blocked(self, owner):
        r = _client(owner).post(
            "/api/v1/assets/upload/",
            {
                "file": SimpleUploadedFile("p.jpg", _polyglot_jpeg_zip(), "image/jpeg"),
                "asset_type": "image",
            },
            format="multipart",
        )
        assert r.status_code == 400
        assert r.data.get("code") == "polyglot_blocked"

    def test_traversal_filename_sanitized_or_stored_safely(self, owner):
        r = _client(owner).post(
            "/api/v1/assets/upload/",
            {
                "file": _traversal_name_file(),
                "asset_type": "image",
            },
            format="multipart",
        )
        # Either rejected as traversal or stored under safe basename — never escapes media
        if r.status_code == 201:
            assert ".." not in r.data["file_url"]
            assert "/etc/" not in r.data["file_url"]
        else:
            assert r.status_code == 400
            assert r.data.get("code") in ("path_traversal", "filename_invalid")

    def test_zip_bomb_api_blocked(self, owner, settings):
        settings.ASSET_MAX_ZIP_RATIO = 10.0
        r = _client(owner).post(
            "/api/v1/assets/upload/",
            {
                "file": SimpleUploadedFile("z.zip", _zip_bomb_bytes(), "application/zip"),
                "asset_type": "image",
            },
            format="multipart",
        )
        assert r.status_code == 400
        assert r.data.get("code") in (
            "zip_bomb_blocked",
            "magic_mismatch",
            "polyglot_blocked",
        )

    def test_oversized_rejected(self, owner, settings):
        settings.ASSET_MAX_FILE_BYTES = 200
        r = _client(owner).post(
            "/api/v1/assets/upload/",
            {
                "file": SimpleUploadedFile("big.png", _png_bytes(80, 80), "image/png"),
                "asset_type": "image",
            },
            format="multipart",
        )
        assert r.status_code == 400
        assert r.data.get("code") == "file_too_large"

    def test_missing_file(self, owner):
        r = _client(owner).post(
            "/api/v1/assets/upload/",
            {"asset_type": "image"},
            format="multipart",
        )
        assert r.status_code == 400
        assert r.data.get("code") == "upload_validation"

    def test_repeated_uploads_respect_count_quota(self, owner, settings):
        settings.ASSET_MAX_COUNT_PER_USER = 2
        c = _client(owner)
        for i in range(2):
            r = c.post(
                "/api/v1/assets/upload/",
                {
                    "file": SimpleUploadedFile(f"n{i}.png", _png_bytes(), "image/png"),
                    "asset_type": "image",
                },
                format="multipart",
            )
            assert r.status_code == 201, r.data
        r = c.post(
            "/api/v1/assets/upload/",
            {
                "file": SimpleUploadedFile("n3.png", _png_bytes(), "image/png"),
                "asset_type": "image",
            },
            format="multipart",
        )
        assert r.status_code == 400
        assert r.data.get("code") == "quota_count"


@pytest.mark.django_db
class TestAssetAuthz:
    def test_other_account_cannot_list_or_fetch_content(self, owner, other):
        asset = Asset.objects.create(
            user=owner,
            name="secret.png",
            asset_type="image",
            file_url="/media/assets/image/secret.png",
            file_size=10,
            mime_type="image/png",
        )
        # ensure file exists for path check
        from django.conf import settings
        import os
        path = os.path.join(settings.MEDIA_ROOT, "assets", "image", "secret.png")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as fh:
            fh.write(_png_bytes())

        other_c = _client(other)
        listed = other_c.get("/api/v1/assets/assets/")
        assert listed.status_code == 200
        results = listed.data if isinstance(listed.data, list) else listed.data.get("results", [])
        ids = [a["id"] for a in results] if results else []
        assert asset.id not in ids

        content = other_c.get(f"/api/v1/assets/assets/{asset.id}/content/")
        assert content.status_code == status.HTTP_404_NOT_FOUND
        assert b"PNG" not in content.content
        assert content.data.get("code") == "asset_not_found"

    def test_owner_can_fetch_content(self, owner):
        c = _client(owner)
        up = c.post(
            "/api/v1/assets/upload/",
            {
                "file": SimpleUploadedFile("mine.png", _png_bytes(), "image/png"),
                "asset_type": "image",
            },
            format="multipart",
        )
        assert up.status_code == 201
        aid = up.data["id"]
        content = c.get(f"/api/v1/assets/assets/{aid}/content/")
        assert content.status_code == 200
        body = b"".join(content.streaming_content)
        assert body[:8] == b"\x89PNG\r\n\x1a\n"

    def test_other_cannot_attach_to_private_project(self, owner, other):
        project = Project.objects.create(
            user=owner, name="Priv", project_type="graphic", is_public=False
        )
        r = _client(other).post(
            "/api/v1/assets/upload/",
            {
                "file": SimpleUploadedFile("x.png", _png_bytes(), "image/png"),
                "asset_type": "image",
                "project_id": project.id,
            },
            format="multipart",
        )
        assert r.status_code == status.HTTP_404_NOT_FOUND
        assert Asset.objects.filter(user=other).count() == 0
