from base64 import b64decode
from io import BytesIO
import json
from threading import Thread
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest
from PIL import Image
from hermes_yaml import safe_dump

from hermes_cli.oma_workspace import server, wordpress_brand
from hermes_cli.oma_workspace.errors import WorkspaceError

DEPLOYMENT = "0320f4fb-312a-4103-a736-1117e3c338e9"


def png(width, height, color=(15, 118, 110, 255)):
    output = BytesIO()
    Image.new("RGBA", (width, height), color).save(output, "PNG")
    return output.getvalue()


def ttf(family, style):
    """A real font file, so Pillow can read its family and style names."""
    from PIL import ImageFont
    base = ImageFont.load_default(size=12)
    path = getattr(base, "path", None)
    if not path:
        pytest.skip("Pillow has no bundled TrueType font")
    content = path.getvalue() if isinstance(path, BytesIO) else open(path, "rb").read()
    return content, ImageFont.truetype(BytesIO(content), 12).getname()


@pytest.fixture
def brand(tmp_path):
    root = tmp_path / "hermes" / "oma"
    record = root / "brand"
    (record / "logos").mkdir(parents=True)
    (record / "fonts").mkdir()
    (record / "logos" / "primary.png").write_bytes(png(640, 160))
    (record / "logos" / "icon.png").write_bytes(png(300, 300))
    (record / "logos" / "vector.svg").write_text("<svg/>")
    data = {
        "id": "acme", "name": "Acme Rockets",
        "description": "Rockets for small launch teams. Acme builds reusable rockets and the tools to fly them.",
        "logos": {"primary": "logos/primary.png", "icon": "logos/icon.png", "vector": "logos/vector.svg"},
        "palette": {"primary": "#14B8A6", "background": "#FFFCF7", "text": "#1F2937", "secondary": "#F97316"},
        "website": {"status": "verified", "url": "https://acme.example/"},
        "channels": {"newsletter": {"status": "verified", "url": "https://acme.example/news",
                                    "signup_url": "https://acme.example/subscribe"}},
    }
    (record / "config.yaml").write_text(safe_dump(data))
    return root, record, data


def test_builds_tokens_and_files_from_the_saved_brand(brand):
    root, _, _ = brand
    tokens, files, warnings = wordpress_brand.build(root)
    assert tokens["name"] == "Acme Rockets"
    assert tokens["tagline"] == "Rockets for small launch teams"
    assert tokens["summary"] == "Acme builds reusable rockets and the tools to fly them."
    assert tokens["website_url"] == "https://acme.example/"
    assert tokens["newsletter_url"] == "https://acme.example/subscribe"
    colors = tokens["colors"]
    assert set(colors) == {"base", "contrast", "highlight", "primary_tint", "primary", "muted", "surface", "border"}
    assert colors["base"] == "#FFFCF7" and colors["contrast"] == "#1F2937"
    # The teal is too light for white button text, so it is darkened until it reads.
    assert wordpress_brand._contrast(colors["primary"], colors["base"]) >= 4.5
    assert wordpress_brand._contrast(colors["muted"], colors["base"]) >= 4.5
    assert any("too light for button text" in warning for warning in warnings)
    assert tokens["logo"] == "logo.png" and tokens["icon"] == "icon.png"
    assert Image.open(BytesIO(files["logo.png"])).size == (640, 160)
    assert Image.open(BytesIO(files["icon.png"])).size == (300, 300)
    assert any("no font files" in warning for warning in warnings)
    assert "fonts" not in tokens


def test_reads_font_families_and_shares_one_family_for_headings(brand):
    root, record, data = brand
    content, (family, _) = ttf("x", "Regular")
    (record / "fonts" / "brand.ttf").write_bytes(content)
    (record / "fonts" / "notes.txt").write_text("not a font")
    data["fonts"] = ["fonts/brand.ttf", "fonts/notes.txt"]
    (record / "config.yaml").write_text(safe_dump(data))
    tokens, files, warnings = wordpress_brand.build(root)
    assert tokens["fonts"]["body"]["name"] == tokens["fonts"]["heading"]["name"] == family
    face = tokens["fonts"]["body"]["faces"][0]
    assert face["file"] == "body-1.ttf" and tokens["fonts"]["heading"]["faces"][0]["file"] == "body-1.ttf"
    assert files["fonts/body-1.ttf"] == content
    assert any("notes.txt is not a font" in warning for warning in warnings)


def test_palette_roles_fall_back_to_luminance_and_saturation():
    warnings = []
    colors = wordpress_brand.brand_colors({"a": "#0B1F3A", "b": "#FAFAFA", "c": "#E11D48", "d": "#94A3B8"}, warnings)
    assert colors["base"] == "#FAFAFA" and colors["contrast"] == "#0B1F3A" and colors["primary"] == "#E11D48"
    assert warnings == []
    assert wordpress_brand.brand_colors({}, []) is None
    dark = wordpress_brand.brand_colors({"bg": "#111111", "fg": "#EEEEEE"}, warnings)
    assert dark["base"] == "#EEEEEE" and any("no accent color" in warning for warning in warnings)


def test_brand_text_is_bounded_and_links_are_http():
    assert wordpress_brand._text("a\x00b  c", 80) == "a b c"
    assert len(wordpress_brand._text("word " * 100, 160)) <= 160
    assert wordpress_brand._url("javascript:alert(1)") == ""
    assert wordpress_brand._url('https://acme.example/"x') == ""


def test_missing_brand_and_unverified_links(tmp_path, brand):
    with pytest.raises(WorkspaceError) as missing:
        wordpress_brand.build(tmp_path / "empty")
    assert missing.value.status == 404
    root, record, data = brand
    data["website"] = {"status": "not_checked"}
    data["logos"] = {"vector": "logos/vector.svg"}
    (record / "config.yaml").write_text(safe_dump(data))
    tokens, files, warnings = wordpress_brand.build(root)
    assert "website_url" not in tokens and "logo" not in tokens and not files
    assert any("SVG is not supported" in warning for warning in warnings)


def test_apply_sends_the_bundle_to_the_deployment_the_owner_saw(brand, monkeypatch):
    root, _, _ = brand
    row = {"instance_id": "inst", "app_id": "wordpress", "deployment_id": DEPLOYMENT, "state": "running",
           "url": "http://wordpress.localhost:3000"}
    monkeypatch.setattr(wordpress_brand, "_wordpress", lambda: dict(row))
    sent = []

    def bridge(method, route, key_env, **options):
        sent.append((method, route, key_env, options))
        return {"status": "applied"}

    monkeypatch.setattr(wordpress_brand.bindings, "_bridge_json", bridge)
    assert wordpress_brand.apply(root, {"deploymentId": DEPLOYMENT}) == {"status": "applied", "url": row["url"]}
    method, route, key_env, options = sent[0]
    assert (method, route, key_env, options["provision"]) == ("POST", "/apps/wordpress/brand", "OMA_APP_MANAGER_PROVISION_KEY_FILE", True)
    body = json.loads(options["body"])
    assert body["deployment_id"] == DEPLOYMENT and body["brand"]["name"] == "Acme Rockets"
    assert set(body["files"]) == {"logo.png", "icon.png"}
    assert b64decode(body["files"]["logo.png"]).startswith(b"\x89PNG")

    with pytest.raises(WorkspaceError) as replaced:
        wordpress_brand.apply(root, {"deploymentId": "104db258-95a5-4fef-abc0-3c16cb83a380"})
    assert replaced.value.status == 409
    with pytest.raises(WorkspaceError):
        wordpress_brand.apply(root, {"deploymentId": DEPLOYMENT, "brand": {}})
    monkeypatch.setattr(wordpress_brand.bindings, "_bridge_json", lambda *_, **__: {"error": "Update the WordPress app to apply a brand design."})
    with pytest.raises(WorkspaceError, match="Update the WordPress app"):
        wordpress_brand.apply(root, {"deploymentId": DEPLOYMENT})
    row["state"] = "stopped"
    with pytest.raises(WorkspaceError, match="Start WordPress"):
        wordpress_brand.apply(root, {"deploymentId": DEPLOYMENT})
    assert len(sent) == 1


def test_brand_preview_is_served_over_http(brand, monkeypatch):
    root, _, _ = brand
    monkeypatch.setattr(wordpress_brand, "_wordpress", lambda: (_ for _ in ()).throw(ConnectionError()))
    token = "d" * 64
    with server.WorkspaceHTTPServer(("127.0.0.1", 0), root, token) as http:
        thread = Thread(target=http.serve_forever, daemon=True)
        thread.start()
        try:
            base = f"http://127.0.0.1:{http.server_port}/workspace/apps/wordpress/brand"
            headers = {"Authorization": f"Bearer {token}"}
            with urlopen(Request(base, headers=headers), timeout=5) as response:
                body = json.load(response)
            with pytest.raises(HTTPError) as unavailable:
                urlopen(Request(base, data=json.dumps({"deploymentId": DEPLOYMENT}).encode(),
                                headers={**headers, "Content-Type": "application/json"}), timeout=5)
        finally:
            http.shutdown()
            thread.join()
    assert body["brand"]["name"] == "Acme Rockets" and body["deployment"] is None
    assert body["logo"].startswith("data:image/png;base64,") and body["icon"] is True
    assert unavailable.value.code == 503


def test_variable_fonts_are_named_by_family_and_roles_follow_the_design_guide(monkeypatch):
    # Pillow names a variable font by its default instance, such as "Archivo SemiBold".
    names = {b"wOF2a": ("Archivo SemiBold", "Regular"), b"wOF2p": ("Public Sans Thin", "Regular"),
             b"wOF2r": ("Roboto Black", "Italic")}
    axes = [{"name": b"Weight", "minimum": 100, "default": 600, "maximum": 900}]
    monkeypatch.setattr(wordpress_brand, "_font_name",
                        lambda content: (*names[content[:5]], [] if content[:5] == b"wOF2r" else axes))
    files = [("fonts/archivo-latin.woff2", b"wOF2a"), ("fonts/public-sans-latin.woff2", b"wOF2p")]
    guide = "- Display / headline — **Archivo** (500 / 700 / 800).\n- Body — **Public Sans** (400 / 500 / 600)."
    chosen = wordpress_brand.brand_fonts(files, guide, [])
    assert chosen["heading"]["name"] == "Archivo" and chosen["body"]["name"] == "Public Sans"
    assert chosen["heading"]["faces"][0]["weight"] == "100 900"
    static = wordpress_brand._face("fonts/roboto.woff2", b"wOF2r")
    assert (static["family"], static["weight"], static["style"]) == ("Roboto", "900", "italic")


def test_tagline_is_the_first_clause_and_the_rest_is_the_summary(brand):
    root, record, data = brand
    data["description"] = ("AI prior-authorization copilot for independent medical practices; it checks payer rules "
                           "and leaves every submission for a clinician to sign.")
    (record / "config.yaml").write_text(safe_dump(data))
    tokens, _, _ = wordpress_brand.build(root)
    assert tokens["tagline"] == "AI prior-authorization copilot for independent medical practices"
    assert tokens["summary"] == "It checks payer rules and leaves every submission for a clinician to sign."
