"""Behavioral export format corpus: outputs must remain readable and match fixture geometry."""
from io import BytesIO
import json
import re
import zlib
import base64
from pathlib import Path
import xml.etree.ElementTree as ET

import pytest
from PIL import Image
from django.contrib.auth.models import User
from django.utils import timezone
from datetime import timedelta
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from projects.export_service import ExportService
from projects.models import ExportJob, Project


@pytest.fixture
def artwork():
    fixture_path = Path(__file__).parent / "fixtures" / "export_golden_minimal.json"
    return json.loads(fixture_path.read_text(encoding="utf-8"))


def test_png_and_svg_match_golden_geometry_and_keep_text_editable(artwork):
    png = ExportService.export_to_png(artwork, 64, 48)
    image = Image.open(BytesIO(png))
    assert image.format == "PNG" and image.size == (64, 48)
    assert image.getpixel((8, 8))[:3] == (255, 0, 0)
    assert image.getpixel((30, 8))[:3] == (255, 255, 255)

    svg = ExportService.export_to_svg(artwork)
    root = ET.fromstring(svg)
    ns = {"svg": "http://www.w3.org/2000/svg"}
    assert root.attrib["width"] == "64" and root.attrib["height"] == "48"
    rect = root.find("svg:rect", ns)
    assert rect is not None and rect.attrib["x"] == "4" and rect.attrib["fill"] == "#ff0000"
    assert root.find("svg:text", ns).text == "Golden label"


def test_pdf_is_a_complete_viewer_document_with_expected_page(artwork):
    pdf = ExportService.export_to_pdf(artwork, 64, 48)
    assert pdf.startswith(b"%PDF-") and pdf.rstrip().endswith(b"%%EOF")
    assert b"/MediaBox [ 0 0 64 48 ]" in pdf
    streams = re.findall(rb"stream\r?\n(.*?)endstream", pdf, re.S)
    decoded_streams = []
    for stream in streams:
        try:
            decoded_streams.append(zlib.decompress(stream))
        except zlib.error:
            try:
                decoded_streams.append(zlib.decompress(base64.a85decode(stream.strip().rstrip(b"~>"))))
            except (ValueError, zlib.error):
                decoded_streams.append(stream)
    assert any(b"Golden label" in stream for stream in decoded_streams)


@pytest.mark.django_db
def test_png_download_is_authenticated_owner_scoped_and_scale_bounded(artwork):
    owner = User.objects.create_user("export_owner", password="Pass1234!")
    other = User.objects.create_user("export_other", password="Pass1234!")
    project = Project.objects.create(user=owner, name="Golden", project_type="graphic", canvas_width=64, canvas_height=48, design_data=artwork)

    def client(user):
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {str(RefreshToken.for_user(user).access_token)}")
        return api

    assert client(other).post(f"/api/v1/projects/{project.id}/export_png/", {"scale": 1}, format="json").status_code == 404
    too_large = client(owner).post(f"/api/v1/projects/{project.id}/export_png/", {"scale": 5}, format="json")
    assert too_large.status_code == 400
    invalid = client(owner).post(f"/api/v1/projects/{project.id}/export_png/", {"scale": "huge"}, format="json")
    assert invalid.status_code == 400
    response = client(owner).post(f"/api/v1/projects/{project.id}/export_png/", {"scale": 2}, format="json")
    assert response.status_code == 200 and response["Content-Type"] == "image/png"
    assert Image.open(BytesIO(response.content)).size == (128, 96)
    repeated = client(owner).post(f"/api/v1/projects/{project.id}/export_png/", {"scale": 2}, format="json")
    assert repeated.status_code == 200
    assert Image.open(BytesIO(repeated.content)).size == (128, 96)

    oversized = Project.objects.create(user=owner, name="Oversized", project_type="graphic", canvas_width=10001, canvas_height=5000, design_data=artwork)
    rejected = client(owner).post(f"/api/v1/projects/{oversized.id}/export_png/", {"scale": 1}, format="json")
    assert rejected.status_code == 413 and rejected.data["code"] == "pixel_quota_exceeded"


@pytest.mark.django_db
def test_expired_export_job_download_returns_no_artifact():
    owner = User.objects.create_user("expired_export_owner", password="Pass1234!")
    job = ExportJob.objects.create(user=owner, format="svg", status="completed")
    ExportJob.objects.filter(pk=job.pk).update(created_at=timezone.now() - timedelta(days=2))
    token = str(RefreshToken.for_user(owner).access_token)
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
    response = client.get(f"/api/v1/projects/export-jobs/{job.pk}/download/")
    assert response.status_code == 410
    assert response.data["code"] == "export_expired"
    assert b"%PDF" not in response.content and b"<svg" not in response.content
