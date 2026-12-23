"""Browser acceptance smoke for Document Quick Capture (synthetic data only).

Run against the local production server on port 3173. Supabase and AI replies
are mocked; this does not verify physical cameras, DeepSeek, or hosted RLS.
"""
from playwright.sync_api import sync_playwright
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse
import base64, datetime, io, json, os, threading, time, uuid, zipfile
from PIL import Image, ImageDraw, ImageFont
from zoneinfo import ZoneInfo

BASE = os.environ.get("AIASK_SMOKE_BASE", "http://127.0.0.1:3173")
API = os.environ.get("AIASK_SMOKE_API", "http://127.0.0.1:3161")
OWNER = "123e4567-e89b-42d3-a456-426614174003"
USER = {"id": OWNER, "email": "synthetic@example.invalid", "role": "authenticated", "aud": "authenticated", "user_metadata": {}, "app_metadata": {}}
RECORDS = []
OBJECTS = {}
FAIL_NEXT_INSERT = False
FAIL_NEXT_UPLOAD = False
NOW = datetime.datetime(2026, 12, 20, 12, tzinfo=datetime.timezone.utc).isoformat()

def png_fixture():
    image = Image.new("RGB", (640, 360), "#e8e6ed")
    draw = ImageDraw.Draw(image)
    font = ImageFont.load_default()
    draw.rounded_rectangle((62, 18, 578, 342), radius=8, fill="white", outline="#d9d4e4", width=2)
    draw.text((96, 52), "SAMPLE LETTER", fill="#373047", font=font)
    draw.text((96, 84), "Synthetic document fixture · 20 Dec 2026", fill="#6b6574", font=font)
    for y, right in [(130, 536), (158, 512), (186, 545), (214, 528), (242, 478), (286, 522)]:
        draw.rounded_rectangle((96, y, right, y + 5), radius=2, fill="#bdb8c8")
    data = io.BytesIO()
    image.save(data, format="PNG")
    return data.getvalue()

PNG = png_fixture()

def office_fixture(entry):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(entry, "<document>synthetic fixture</document>")
    return buf.getvalue()

class Mock(BaseHTTPRequestHandler):
    def respond(self, status, value=None, content_type="application/json"):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.end_headers()
        if value is not None:
            self.wfile.write(value if isinstance(value, bytes) else json.dumps(value).encode())

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/auth/v1/user": return self.respond(200, USER)
        if path == "/rest/v1/documents": return self.respond(200, RECORDS)
        if path.startswith("/storage/v1/object/sign/"):
            file_path = path.split("/storage/v1/object/sign/", 1)[1].split("/", 1)[1]
            return self.respond(200, {"signedURL": f"{API}/storage/v1/object/signed/{file_path}?token=synthetic"})
        if path.startswith("/storage/v1/object/signed/"):
            file_path = path.split("/storage/v1/object/signed/", 1)[1]
            content = OBJECTS.get(file_path)
            return self.respond(200, content or PNG, "image/png")
        return self.respond(200, [])

    def do_POST(self):
        global FAIL_NEXT_INSERT, FAIL_NEXT_UPLOAD
        path = urlparse(self.path).path
        length = int(self.headers.get("Content-Length", 0))
        body = self.rfile.read(length)
        if path.startswith("/storage/v1/object/") and not path.startswith("/storage/v1/object/sign/"):
            if FAIL_NEXT_UPLOAD:
                FAIL_NEXT_UPLOAD = False
                return self.respond(503, {"message": "Synthetic upload failure"})
            file_path = path.split("/storage/v1/object/", 1)[1].split("/", 1)[1]
            OBJECTS[file_path] = body
            return self.respond(200, {"Key": file_path})
        if path == "/rest/v1/documents":
            if FAIL_NEXT_INSERT:
                FAIL_NEXT_INSERT = False
                return self.respond(503, {"message": "Synthetic database failure"})
            record = json.loads(body)
            row = {**record, "created_at": NOW}
            RECORDS[:] = [item for item in RECORDS if item["id"] != row["id"]]
            RECORDS.insert(0, row)
            return self.respond(201, row)
        if path == "/storage/v1/object/sign/":
            return self.respond(404, {"message": "Not found"})
        return self.respond(200, {})

    def do_DELETE(self):
        path = urlparse(self.path).path
        if path.startswith("/storage/v1/object/"):
            file_path = path.split("/storage/v1/object/", 1)[1].split("/", 1)[1]
            OBJECTS.pop(file_path, None)
        elif path == "/rest/v1/documents":
            RECORDS.clear()
        return self.respond(200, {})

    def log_message(self, *_): pass

server = ThreadingHTTPServer(("127.0.0.1", urlparse(API).port or 3161), Mock)
threading.Thread(target=server.serve_forever, daemon=True).start()

def encode(value): return base64.urlsafe_b64encode(json.dumps(value).encode()).decode().rstrip("=")
expiry = int(time.time()) + 3600
session = {"access_token": encode({"alg": "HS256", "typ": "JWT"}) + "." + encode({"exp": expiry, "sub": OWNER, "role": "authenticated"}) + ".dGVzdA", "refresh_token": "fixture", "expires_at": expiry, "user": USER, "token_type": "bearer"}

def handle_route(route):
    global FAIL_NEXT_INSERT, FAIL_NEXT_UPLOAD
    request = route.request
    path = urlparse(request.url).path
    if path == "/api/documents/explain":
        route.fulfill(json={"explanation": {"perspective": "Synthetic document summary.", "fields": {"document type": "Synthetic payment receipt"}, "questions": [], "risks": [], "hasSuggestion": False, "nextStep": ""}})
    elif path == "/api/ai/run":
        body = request.post_data_json
        if "罗马帝国" in body.get("userMessage", ""):
            answer = """| 序号 | 原因 | 简要说明 |
| --- | --- | --- |
| 1 | 政治动荡与内乱 | 皇帝更替频繁，中央权威不稳 |
| 2 | 军队失控 | 军队拥立皇帝，忠诚度下降 |
| 3 | 经济衰退 | 长期战争与赋税沉重 |
| 4 | 财政危机 | 军费与官僚开支庞大 |
| 5 | 蛮族入侵与迁徙 | 边境防线持续承压 |
| 6 | 帝国分裂 | 东西分治后联系减弱 |
| 7 | 瘟疫与人口减少 | 劳动力与人口下降 |
| 8 | 社会与制度僵化 | 治理效率降低 |"""
            route.fulfill(json={"partnerRole": body["partnerRole"], "role": body["partnerRole"],
                "response": {"summary": answer, "content": answer}, "answer": answer,
                "usage": {"inputTokens": 0, "outputTokens": 0, "totalTokens": 0}, "model": "mock-model",
                "conversationId": "123e4567-e89b-42d3-a456-426614174044", "userMessageId": body["requestId"], "saved": True})
            return
        if "excel" in body.get("userMessage", "").lower() or "表格" in body.get("userMessage", "") or "tabelle" in body.get("userMessage", "").lower():
            table_request = "罗列" in body.get("userMessage", "")
            file_name = "AIASK-table-20261220.xlsx" if table_request else "AIASK-invoice-summary-20261220.xlsx"
            preview = {"kind": "table", "totalRows": 8, "fileName": file_name,
                "columns": ["序号", "原因", "简要说明"],
                "rows": [["1", "政治动荡与内乱", "皇帝更替频繁，中央权威不稳"], ["2", "军队失控", "军队拥立皇帝，忠诚度下降"],
                    ["3", "经济衰退", "长期战争与赋税沉重"], ["4", "财政危机", "军费与官僚开支庞大"],
                    ["5", "蛮族入侵与迁徙", "边境防线持续承压"]],
                "warnings": ["MOCK DATA: converted from a synthetic previous reply."]} if table_request else {
                "fileName": "AIASK-invoice-summary-20261220.xlsx", "requestMessageId": body["requestId"],
                "columns": ["Document", "Invoice number", "Invoice date", "Issuer", "Gross amount", "Currency"],
                "rows": [["Synthetic transit invoice", "S-2026-17", "2026-12-19", "Example GmbH", "23.80", "EUR"]],
                "warnings": ["MOCK DATA: verify extracted values against the original."]}
            preview["requestMessageId"] = body["requestId"]
            reply = "我已将上一条回复整理为 Excel 表格预览。可先检查内容，再下载 .xlsx 文件。" if table_request else "I prepared a spreadsheet preview from the saved document analysis. Review the extracted values and warnings before downloading the .xlsx file."
            route.fulfill(json={
                "partnerRole": body["partnerRole"], "role": body["partnerRole"],
                "response": {"summary": reply, "content": reply},
                "answer": reply,
                "spreadsheetPreview": preview,
                "usage": {"inputTokens": 0, "outputTokens": 0, "totalTokens": 0}, "model": "mock-structured-export",
                "conversationId": "123e4567-e89b-42d3-a456-426614174044", "userMessageId": body["requestId"], "saved": True,
            })
            return
        route.fulfill(json={
            "partnerRole": body["partnerRole"], "role": body["partnerRole"],
            "response": {"summary": "Synthetic letter review.", "content": "Synthetic letter review."},
            "result": {"perspective": "This synthetic letter asks you to review a payment date.", "questions": [], "risks": [], "opportunities": [], "nextStep": "Review the suggested date.", "uncertainty": []},
            "usage": {"inputTokens": 0, "outputTokens": 0, "totalTokens": 0}, "model": "mock-model",
            "conversationId": "123e4567-e89b-42d3-a456-426614174044", "userMessageId": body["requestId"], "saved": True,
            "proposal": {"kind": "event", "title": "Review payment date", "description": "Review the date in the original letter.",
                "date": "2099-12-22", "time": "09:00", "basis": "source", "issue": "2026-12-20", "receipt": "",
                "deadline": "2099-12-22", "relative": ""}
        })
    elif path == "/api/ai/access": route.fulfill(json={"enabled": True})
    elif path == "/api/workspace/tasks": route.fulfill(json={"tasks": []})
    elif path == "/api/workspace/ideas": route.fulfill(json={"userId": OWNER, "accountEmail": "synthetic@example.invalid", "notes": [], "complete": True, "totalCount": 0})
    elif path == "/api/workspace/calendar":
        if request.method == "POST":
            event = request.post_data_json["event"]
            route.fulfill(json={"event": {
                **event, "workspaceId": "synthetic-workspace", "createdAt": NOW, "updatedAt": NOW,
                "startsAt": "2099-12-22T08:00:00.000Z", "sourceLocalDate": event["scheduledDate"],
                "sourceLocalTime": event["scheduledTime"], "scheduleResolutionStatus": "resolved", "version": 1
            }})
        else: route.fulfill(json={"events": []})
    elif path == "/api/ai/conversations": route.fulfill(json={"conversations": []})
    elif path.startswith("/api/ai/conversations/") and path.endswith("/spreadsheet"):
        route.fulfill(body=b"PK\x03\x04synthetic-xlsx-download", content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    elif path == "/auth/v1/user": route.fulfill(json=USER)
    elif path == "/rest/v1/documents":
        if request.method == "POST":
            if FAIL_NEXT_INSERT:
                FAIL_NEXT_INSERT = False
                route.fulfill(status=503, json={"message": "Synthetic database failure"})
            else:
                row = {**request.post_data_json, "created_at": NOW}
                RECORDS[:] = [record for record in RECORDS if record["id"] != row["id"]]
                RECORDS.insert(0, row)
                route.fulfill(status=201, json=row)
        else:
            query = parse_qs(urlparse(request.url).query)
            result = RECORDS
            for key in ["id", "user_id"]:
                value = query.get(key, [""])[0]
                if value.startswith("eq."):
                    expected = unquote(value[3:])
                    result = [record for record in result if record.get(key) == expected]
            route.fulfill(json=result)
    elif path.startswith("/storage/v1/object/list/"):
        route.fulfill(json=[])
    elif path.startswith("/storage/v1/object/sign/"):
        file_path = path.split("/storage/v1/object/sign/", 1)[1].split("/", 1)[1]
        route.fulfill(json={"signedURL": f"{API}/storage/v1/object/signed/{file_path}?token=synthetic"})
    elif path.startswith("/storage/v1/object/signed/"):
        file_path = path.split("/storage/v1/object/signed/", 1)[1]
        route.fulfill(body=OBJECTS.get(file_path, PNG), content_type="image/png")
    elif path.startswith("/storage/v1/object/"):
        parts = path.split("/storage/v1/object/", 1)[1].split("/", 1)
        if len(parts) < 2:
            route.fulfill(json=[])
            return
        file_path = parts[1]
        if request.method == "POST":
            if FAIL_NEXT_UPLOAD:
                FAIL_NEXT_UPLOAD = False
                route.fulfill(status=503, json={"message": "Synthetic upload failure"})
            else:
                OBJECTS[file_path] = request.post_data_buffer
                route.fulfill(status=200, json={"Key": file_path})
        elif request.method == "DELETE":
            OBJECTS.pop(file_path, None)
            route.fulfill(json={})
        else: route.fulfill(body=OBJECTS.get(file_path, PNG), content_type="image/png")
    else: route.continue_()

def mark_synthetic(page):
    page.evaluate("""() => {
      const style = document.createElement('style');
      style.textContent = '.synthetic-ribbon{position:fixed;right:10px;bottom:10px;z-index:99999;background:#3e337c;color:#fff;border-radius:999px;padding:7px 11px;font:600 10px/1.2 Arial,sans-serif;letter-spacing:.04em;box-shadow:0 2px 8px #0003}';
      document.head.append(style);
      const label = document.createElement('div'); label.className = 'synthetic-ribbon'; label.textContent = 'MOCK DATA · SYNTHETIC ACCOUNT'; document.body.append(label);
    }""")

with sync_playwright() as pw:
    os.makedirs("mock-screenshots", exist_ok=True)
    browser = pw.chromium.launch(executable_path="/usr/bin/chromium", args=["--no-sandbox"])
    sizes = [(1440, 1000)] if os.environ.get("SMOKE_ONLY_1440") else [(390, 844), (820, 1080), (1440, 1000)]
    for width, height in sizes:
        RECORDS.clear()
        OBJECTS.clear()
        context = browser.new_context(viewport={"width": width, "height": height}, locale="en-US", timezone_id="Europe/Berlin")
        context.add_cookies([{"name": "sb-127-auth-token", "value": "base64-" + encode(session), "url": BASE}])
        page = context.new_page()
        page.set_default_timeout(12000)
        page.route("**/*", lambda route: handle_route(route) if route.request.url.startswith(API) or any(path in route.request.url for path in [
            "/api/documents/explain", "/api/ai/run", "/api/ai/access", "/api/workspace/tasks", "/api/workspace/ideas", "/api/workspace/calendar", "/api/ai/conversations"
        ]) else route.continue_())
        page.goto(BASE + "/home")
        if page.locator(".ch-box").count() == 0:
            print("Browser route:", page.url, page.locator("body").inner_text()[:700], flush=True)
        page.locator(".ch-box").wait_for()
        mark_synthetic(page)
        page.screenshot(path=f"mock-screenshots/home-{width}.png", animations="disabled")
        page.get_by_role("textbox", name="Message").fill("用表格的形式总结罗马帝国灭亡的八大原因")
        page.get_by_role("button", name="Send").click()
        page.get_by_text("政治动荡与内乱").wait_for()
        page.get_by_role("textbox", name="Message").fill("请用EXCEL表格方式罗列")
        page.get_by_role("button", name="Send").click()
        page.get_by_role("region", name="Spreadsheet table preview").wait_for()
        assert page.get_by_text("8 rows").is_visible()
        mark_synthetic(page)
        page.screenshot(path=f"mock-screenshots/conversation-table-preview-{width}.png", animations="disabled")
        with page.expect_download() as download_info:
            page.get_by_role("button", name="Download Excel (.xlsx)").click()
        assert download_info.value.suggested_filename == "AIASK-table-20261220.xlsx"
        page.goto(BASE + "/home")
        page.get_by_role("textbox", name="Message").fill("Please turn this invoice into Excel")
        page.get_by_role("button", name="Send").click()
        page.get_by_role("region", name="Invoice spreadsheet preview").wait_for()
        mark_synthetic(page)
        page.screenshot(path=f"mock-screenshots/spreadsheet-preview-{width}.png", animations="disabled")
        with page.expect_download() as download_info:
            page.get_by_role("button", name="Download Excel (.xlsx)").click()
        assert download_info.value.suggested_filename == "AIASK-invoice-summary-20261220.xlsx"
        page.goto(BASE + "/?view=documents&captureDocument=1")
        modal = page.get_by_role("dialog", name="Save it for when you need it.")
        modal.wait_for()
        assert [modal.get_by_role("button", name=name, exact=True).count() for name in ["Camera", "Gallery", "Upload file"]] == [1, 1, 1]
        camera = modal.locator("#document-camera")
        assert camera.get_attribute("capture") == "environment"
        assert not modal.locator("#document-classification").is_visible(), "classification must stay optional and collapsed"
        mark_synthetic(page)
        page.screenshot(path=f"mock-screenshots/document-capture-dialog-{width}.png", animations="disabled")

        # Camera selection and cancellation retain the current image.
        camera.set_input_files({"name": "synthetic-letter.png", "mimeType": "image/png", "buffer": PNG})
        modal.get_by_role("img", name="Preview of synthetic-letter.png").wait_for()
        assert modal.locator("#document-title").input_value() == "Photo · " + datetime.datetime.now(ZoneInfo("Europe/Berlin")).date().isoformat()
        modal.locator("#document-camera").evaluate("input => input.dispatchEvent(new Event('change', {bubbles:true}))")
        assert modal.get_by_role("img", name="Preview of synthetic-letter.png").count() == 1
        # Gallery replaces the image; retake and remove controls are available.
        modal.get_by_role("button", name="Retake").wait_for()
        modal.get_by_role("button", name="Replace", exact=True).click()
        page.locator("#document-gallery").set_input_files({"name": "synthetic-receipt.png", "mimeType": "image/png", "buffer": PNG})
        modal.get_by_role("img", name="Preview of synthetic-receipt.png").wait_for()
        assert modal.locator("#document-title").input_value() == "synthetic-receipt"
        mark_synthetic(page)
        page.screenshot(path=f"mock-screenshots/document-capture-preview-{width}.png", animations="disabled")
        modal.locator("#document-title").fill("Manual title")
        modal.get_by_role("button", name="Replace", exact=True).click()
        page.locator("#document-gallery").set_input_files({"name": "replacement-image.png", "mimeType": "image/png", "buffer": PNG})
        assert modal.locator("#document-title").input_value() == "Manual title", "a user title must survive image replacement"
        modal.locator("#document-title").fill("")
        modal.get_by_role("button", name="Replace", exact=True).click()
        page.locator("#document-gallery").set_input_files({"name": "synthetic-receipt.png", "mimeType": "image/png", "buffer": PNG})
        assert modal.locator("#document-title").input_value() == "synthetic-receipt"
        modal.get_by_role("button", name="Remove", exact=True).click()
        assert modal.get_by_role("button", name="Camera", exact=True).is_visible()
        page.locator("#document-gallery").set_input_files({"name": "synthetic-receipt.png", "mimeType": "image/png", "buffer": PNG})
        modal.get_by_role("img", name="Preview of synthetic-receipt.png").wait_for()
        modal.locator("#document-title").fill("")
        modal.locator("#document-note").fill("")
        modal.get_by_role("button", name="Save capture").click()
        page.get_by_text("Saved to your private Letters & Documents library.").wait_for()
        modal.wait_for(state="hidden")
        assert RECORDS[0]["title"] == "synthetic-receipt"
        assert RECORDS[0]["classification"] == "Document"
        card = page.locator("article.document-item").filter(has_text="synthetic-receipt").first
        card.wait_for()
        assert card.get_by_role("button", name="View original").count() == 1
        card.get_by_role("button", name="View original").click()
        page.get_by_role("dialog", name="Preview synthetic-receipt").get_by_role("img", name="synthetic-receipt").wait_for()
        page.get_by_role("button", name="Close preview").click()
        card.get_by_role("button", name="Explain with AI").click()
        card.get_by_text("Synthetic document summary.").wait_for()
        card.get_by_text("Synthetic payment receipt").first.wait_for()
        card.get_by_role("button", name="Copy title").wait_for()
        mark_synthetic(page)
        page.screenshot(path=f"mock-screenshots/document-capture-saved-{width}.png", animations="disabled")

        if width == 1440:
            # Verify file-type support and defaults across PDF, Word and Excel.
            files = [
                ("letter.pdf", "application/pdf", b"%PDF-1.7 synthetic"),
                ("letter.doc", "application/msword", bytes.fromhex("d0cf11e0a1b11ae1") + b"synthetic"),
                ("letter.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", office_fixture("word/document.xml")),
                ("sheet.xls", "application/vnd.ms-excel", bytes.fromhex("d0cf11e0a1b11ae1") + b"synthetic"),
                ("sheet.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", office_fixture("xl/workbook.xml")),
            ]
            for name, mime, data in files:
                page.get_by_role("button", name="Quick Capture").click()
                modal = page.get_by_role("dialog", name="Save it for when you need it.")
                page.locator("#document-file").set_input_files({"name": name, "mimeType": mime, "buffer": data})
                modal.get_by_role("button", name="Save capture").click()
                modal.wait_for(state="hidden")
                page.locator("article.document-item").filter(has_text=name.rsplit(".", 1)[0]).first.wait_for()
            assert len(RECORDS) == 6, len(RECORDS)
            page.locator("article.document-item").filter(has_text="synthetic-receipt").first.get_by_role("button", name="Discuss in AI Partner").click()
            page.wait_for_url("**/home")
            page.locator(".ch-file").get_by_text("synthetic-receipt").wait_for()
            assert page.get_by_role("textbox", name="Message").input_value() == "Explain this document and help me identify practical next steps."
            page.get_by_role("button", name="Send").click()
            page.get_by_role("dialog", name="Share with DeepSeek?").wait_for()
            page.get_by_role("button", name="Share and send").click()
            page.get_by_text("Suggested Calendar event").wait_for()
            page.get_by_role("button", name="Confirm & Save").click()
            page.get_by_role("status").filter(has_text="Calendar event saved").wait_for()
            mark_synthetic(page)
            page.screenshot(path=f"mock-screenshots/document-action-confirmed-{width}.png", animations="disabled")
            source_id = RECORDS[0]["id"]
            page.evaluate("""({owner, id, title}) => sessionStorage.setItem("aiask-document-team-context",
              JSON.stringify({ownerId: owner, id, title, readOriginal: true, office: false}))""",
              {"owner": OWNER, "id": source_id, "title": RECORDS[0]["title"]})
            page.goto(f"{BASE}/partners?documentContext=1&documentId={source_id}")
            try:
                page.get_by_text(f"Selected source: {RECORDS[0]['title']}").wait_for()
            except Exception:
                print("Partner handoff page text:", page.locator("body").inner_text()[:1600], flush=True)
                raise
            page.get_by_role("button", name="Ask AI Partner").click()
            page.get_by_text("Suggested Calendar event").wait_for()
            page.get_by_role("button", name="Confirm & Save").click()
            page.get_by_role("status").filter(has_text="Calendar event saved").wait_for()
            mark_synthetic(page)
            page.screenshot(path=f"mock-screenshots/partner-action-card-{width}.png", animations="disabled")
        context.close()
        print(f"{width}px document capture PASS (mock account)", flush=True)
    browser.close()
