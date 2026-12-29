import io

import fitz
from PIL import Image
from PyPDF2 import PdfWriter

from app.routers.scan_documents import _add_scan_jpeg


def test_scan_pdf_edge_to_edge():
    writer = PdfWriter()
    sizes = [(1240, 1754), (1754, 1240), (800, 600), (500, 500)]
    for width, height in sizes:
        jpeg = io.BytesIO()
        Image.new("RGB", (width, height), "navy").save(jpeg, "JPEG")
        _add_scan_jpeg(writer, jpeg.getvalue(), width, height)
    pdf = io.BytesIO()
    writer.write(pdf)
    with fitz.open(stream=pdf.getvalue(), filetype="pdf") as doc:
        assert len(doc) == len(sizes)
        for page, (width, height) in zip(doc, sizes):
            w, h = page.rect.width, page.rect.height
            if max(width, height) == 1754:
                assert abs(max(w, h) * 25.4 / 72 - 297) < 0.01
                assert abs(min(w, h) * 25.4 / 72 - 210) < 0.01
            else:
                assert abs(w / h - width / height) < 0.0001
            box = page.get_image_info()[0]["bbox"]
            assert all(abs(a-b) < 0.001 for a, b in zip(box, page.rect))
            pixels = page.get_pixmap()
            for x in (0, pixels.width - 1):
                for y in (0, pixels.height - 1):
                    assert pixels.pixel(x, y)[0] < 10
