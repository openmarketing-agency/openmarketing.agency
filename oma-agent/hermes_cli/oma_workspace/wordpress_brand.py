"""Turn the workspace brand into the design the OMA-managed WordPress site can apply.

The host accepts only data from here: a strict set of tokens (text, links, eight colors, two fonts)
and the font and image files they name. It never takes theme code; the catalog ships that.
"""

from base64 import b64encode
from colorsys import rgb_to_hls
from contextlib import ExitStack
from io import BytesIO
import http.client
import json
import re
from errno import ELOOP

from .errors import WorkspaceError
from .paths import open_directory, read_file
from . import integration_bindings as bindings

FONT_LIMIT = 1536 * 1024
IMAGE_LIMIT = 2048 * 1024
BUNDLE_LIMIT = 3 * 1024 * 1024
FONT_TYPES = {b"wOF2": "woff2", b"wOFF": "woff", b"\x00\x01\x00\x00": "ttf", b"true": "ttf", b"OTTO": "otf"}
WEIGHTS = {
    "thin": 100, "hairline": 100, "extralight": 200, "ultralight": 200, "light": 300, "regular": 400,
    "normal": 400, "book": 400, "roman": 400, "medium": 500, "semibold": 600, "demibold": 600,
    "bold": 700, "extrabold": 800, "ultrabold": 800, "black": 900, "heavy": 900,
}
PRIMARY_NAMES = ("primary", "brand", "main", "accent")
BASE_NAMES = ("background", "base", "bg", "paper", "canvas", "white")
TEXT_NAMES = ("text", "foreground", "ink", "body", "dark", "black")
LOGO_NAMES = ("primary", "logo", "default", "main", "full", "wordmark", "horizontal", "light")
ICON_NAMES = ("icon", "mark", "symbol", "favicon", "square", "logomark", "avatar")


# Colors

def _rgb(value):
    return tuple(int(value[i:i + 2], 16) / 255 for i in (1, 3, 5))


def _hex(rgb):
    return "#" + "".join(f"{round(max(0, min(1, c)) * 255):02X}" for c in rgb)


def _luminance(value):
    def channel(c):
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
    r, g, b = (channel(c) for c in _rgb(value))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def _contrast(a, b):
    la, lb = sorted((_luminance(a), _luminance(b)), reverse=True)
    return (la + 0.05) / (lb + 0.05)


def _mix(color, other, amount):
    """`amount` of `color` over `other`."""
    return _hex(tuple(c * amount + o * (1 - amount) for c, o in zip(_rgb(color), _rgb(other))))


def _saturation(value):
    _, lightness, saturation = rgb_to_hls(*_rgb(value))
    return saturation * (1 - abs(2 * lightness - 1))


def _readable(color, against, ratio, toward):
    """Move `color` toward `toward` until it reaches `ratio` against `against`."""
    for step in range(21):
        candidate = _mix(toward, color, step / 20)
        if _contrast(candidate, against) >= ratio:
            return candidate
    return toward


def _named(palette, names, used=()):
    for name in names:
        for key, value in palette.items():
            if value not in used and re.search(rf"(?:^|[-_ ]){name}(?:$|[-_ 0-9])", key.lower()):
                return value
    return None


def brand_colors(palette, warnings):
    """Map a brand palette onto the theme's eight color roles, keeping text readable."""
    palette = {str(key): value.upper() for key, value in palette.items()
               if isinstance(value, str) and re.fullmatch(r"#[0-9A-Fa-f]{6}", value)}
    if not palette:
        return None
    colors = list(dict.fromkeys(palette.values()))
    base = _named(palette, BASE_NAMES)
    if not base or _luminance(base) < 0.8:
        light = max(colors, key=_luminance)
        base = light if _luminance(light) >= 0.85 else "#FFFFFF"
    contrast = _named(palette, TEXT_NAMES, (base,))
    if not contrast or _contrast(contrast, base) < 7:
        dark = min(colors, key=_luminance)
        contrast = dark if _contrast(dark, base) >= 7 else _readable(dark, base, 7, "#000000")
    primary = _named(palette, PRIMARY_NAMES, (base, contrast))
    if not primary:
        vivid = [color for color in colors if color not in (base, contrast) and _saturation(color) > 0.15]
        primary = max(vivid, key=_saturation) if vivid else None
    if not primary:
        warnings.append("The brand palette has no accent color, so the site keeps its default accent.")
        primary = "#4F46E5"
    # Buttons put base-colored text on the primary color.
    readable = _readable(primary, base, 4.5, contrast)
    if readable != primary:
        warnings.append(f"{primary} is too light for button text, so the site uses the darker {readable}.")
    secondary = _named(palette, ("secondary", "highlight", "tertiary"), (base, contrast, primary))
    return {
        "base": base,
        "contrast": contrast,
        "highlight": _mix(secondary or primary, base, 0.16),
        "primary_tint": _mix(readable, base, 0.12),
        "primary": readable,
        "muted": _readable(_mix(contrast, base, 0.7), base, 4.5, contrast),
        "surface": _mix(contrast, base, 0.03),
        "border": _mix(contrast, base, 0.12),
    }


# Fonts

def _font_name(content):
    try:
        from PIL import ImageFont
        font = ImageFont.truetype(BytesIO(content), 12)
        family, style = font.getname()
        try:
            axes = [axis for axis in font.get_variation_axes() if axis.get("name") in (b"Weight", "Weight")]
        except OSError:
            axes = []
        return family, style, axes
    except Exception:  # Pillow raises many types for unreadable fonts.
        return None


def _face(path, content):
    kind = FONT_TYPES.get(content[:4])
    if not kind:
        return None
    named = _font_name(content)
    stem = re.sub(r"\.[a-z0-9]+$", "", path.rsplit("/", 1)[-1], flags=re.IGNORECASE)
    if named:
        family, style, axes = named
    else:
        family, _, style = stem.partition("-")
        family, axes = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", family), []
    family = re.sub(r"[^A-Za-z0-9 -]", "", family or "").strip()
    # Variable fonts and legacy naming put the default weight in the family name ("Archivo SemiBold").
    suffix = re.fullmatch(r"(.*?[A-Za-z0-9])[ -]+((?:extra|ultra|semi|demi)?[ -]?(?:thin|hairline|light|regular|normal|book|"
                          r"medium|bold|black|heavy))(?:[ -]+(italic|oblique))?", family, re.IGNORECASE)
    if suffix:
        family = suffix.group(1)
        if re.sub(r"[^a-z]", "", (style or "").lower()) in ("", "regular", "normal", "italic", "oblique"):
            style = " ".join(part for part in (suffix.group(2), suffix.group(3), style) if part)
    family = family[:64]
    if not family or not re.match(r"[A-Za-z0-9]", family):
        return None
    words = re.sub(r"[^a-z]", "", (style or "").lower())
    italic = "italic" in words or "oblique" in words
    words = words.replace("italic", "").replace("oblique", "")
    if axes:
        weight = f"{int(axes[0]['minimum'])} {int(axes[0]['maximum'])}"
    else:
        weight = str(WEIGHTS.get(words, 400))
    if "variablefont" in stem.lower().replace("_", "") and not axes:
        weight = "100 900"
    if not re.fullmatch(r"[1-9]00(?: [1-9]00)?", weight):
        weight = "400"
    return {"family": family, "weight": weight, "style": "italic" if italic else "normal", "kind": kind,
            "content": content, "path": path}


def _covers(face, weight):
    low, _, high = face["weight"].partition(" ")
    return int(low) <= weight <= int(high or low)


def _generic(family, guidelines):
    name = family.lower()
    if re.search(r"\b(mono|code)\b", name):
        return "monospace"
    if re.search(r"serif|slab", name) and "sans" not in name:
        return "serif"
    if re.search(rf"{re.escape(name)}[^\n]{{0,80}}\bserif\b", guidelines) and "sans" not in name:
        return "serif"
    return "sans-serif"


def _pick(faces, weights):
    chosen = []
    for weight in weights:
        face = next((face for face in faces if face["style"] == "normal" and _covers(face, weight)), None)
        if face and face not in chosen:
            chosen.append(face)
    return chosen[:4] or faces[:1]


def brand_fonts(files, guidelines, warnings):
    """Group the brand's font files by family and choose one for headings and one for body text."""
    families = {}
    for path, content in files:
        face = _face(path, content)
        if not face:
            warnings.append(f"{path} is not a font the site can use.")
            continue
        if len(content) > FONT_LIMIT:
            warnings.append(f"{path} is larger than 1.5 MB, so the site does not use it.")
            continue
        families.setdefault(face["family"], []).append(face)
    if not families:
        return {}
    text = guidelines.lower()

    def role(family, words):
        return re.search(rf"(?:{words})[^\n]{{0,80}}{re.escape(family.lower())}|{re.escape(family.lower())}[^\n]{{0,80}}(?:{words})", text)

    names = list(families)
    heading = next((name for name in names if role(name, "heading|headline|display|title")), None)
    body = next((name for name in names if name != heading and role(name, "body|paragraph|text|copy")), None)
    body = body or next((name for name in names if name != heading), heading)
    heading = heading or body
    result = {}
    for kind, family, weights in (("body", body, (400, 600, 700, 500)), ("heading", heading, (700, 600, 800, 500))):
        result[kind] = {"name": family, "generic": _generic(family, text), "faces": _pick(families[family], weights)}
    return result


# Images

def _image(content, size, square):
    """A PNG or JPEG WordPress can import, no larger than it needs to be, or None."""
    try:
        from PIL import Image
        with Image.open(BytesIO(content)) as image:
            image.load()
            if square and not 0.8 <= image.width / image.height <= 1.25:
                return None
            image = image.convert("RGBA")
            if square:
                side = max(image.size)
                canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
                canvas.paste(image, ((side - image.width) // 2, (side - image.height) // 2))
                image = canvas
            image.thumbnail((size, size))
            for colors in (None, 256):
                output = BytesIO()
                (image if colors is None else image.quantize(colors)).save(output, "PNG", optimize=True)
                if output.tell() <= IMAGE_LIMIT:
                    return output.getvalue()
    except Exception:  # Pillow raises many types for unreadable images.
        return None
    return None


# The brand record

def _record(root):
    from .server import open_relative_file, parse_record, relative_path
    try:
        with ExitStack() as handles:
            workspace = handles.enter_context(open_directory(root))
            record = handles.enter_context(open_directory("brand", workspace))
            data = parse_record(read_file(record)[0])

            def read(path, limit):
                parts = relative_path(path)
                try:
                    with open_relative_file(record, parts) as (parent, name):
                        return read_file(parent, name, max_size=limit)[0]
                except (FileNotFoundError, NotADirectoryError, WorkspaceError):
                    return None
                except OSError as error:
                    if error.errno != ELOOP:
                        raise
                    return None

            guidelines = ""
            reference = (data.get("design_system") or {}).get("guidelines") if isinstance(data.get("design_system"), dict) else None
            if isinstance(reference, str) and reference.endswith(".md"):
                content = read(reference, 512 * 1024)
                guidelines = content.decode("utf-8", "replace") if content else ""
            fonts = [(path, read(path, 8 * 1024 * 1024)) for path in data.get("fonts") or [] if isinstance(path, str)]
            logos = {key: value for key, value in (data.get("logos") or {}).items()
                     if isinstance(key, str) and isinstance(value, str)}
            images = {key: read(path, 10 * 1024 * 1024) for key, path in logos.items()}
            return data, guidelines, [(path, content) for path, content in fonts if content], images
    except (FileNotFoundError, NotADirectoryError):
        raise WorkspaceError(404, "Save a brand in the Brand page before applying it to WordPress.") from None
    except UnicodeError:
        raise WorkspaceError(422, "The brand contains invalid text.") from None


def _text(value, limit):
    value = re.sub(r"[\x00-\x1f\x7f]+", " ", value if isinstance(value, str) else "")
    value = re.sub(r"\s+", " ", value).strip()
    if len(value) <= limit:
        return value
    cut = value[:limit - 1].rsplit(" ", 1)[0].rstrip(",;:-")
    return cut + "…"


def _url(value):
    from .server import http_url
    url = http_url(value)
    return url if url and not re.search(r"[\"'<>]", url) else ""


def _verified(data, *path):
    item = data
    for key in path:
        item = item.get(key) if isinstance(item, dict) else None
    return item if isinstance(item, dict) and item.get("status") == "verified" else {}


def _choose(images, names, square):
    order = sorted(images, key=lambda key: next((i for i, name in enumerate(names) if name in key.lower()), len(names)))
    for key in order:
        content = images[key]
        if content and (converted := _image(content, 512 if square else 1024, square)):
            return converted
    return None


def build(root):
    """The brand tokens, files and notes for WordPress, from the saved workspace brand."""
    data, guidelines, fonts, images = _record(root)
    warnings = []
    name = _text(data.get("name"), 80)
    if not name:
        raise WorkspaceError(422, "Give the brand a name before applying it to WordPress.")
    description = _text(data.get("description"), 2000)
    # The tagline is the description's first sentence or clause; the rest becomes the summary.
    split = re.search(r"\.\s|;\s|:\s|\s[—–]\s", description)
    first, rest = (description[:split.start()], description[split.end():]) if split else (description, "")
    rest = rest[:1].upper() + rest[1:]
    tagline = _text(first.rstrip("."), 160)
    brand = {"version": 1, "name": name}
    if tagline:
        brand["tagline"] = tagline
    if rest and (summary := _text(rest, 400)):
        brand["summary"] = summary
    if website := _url(_verified(data, "website").get("url")):
        brand["website_url"] = website
    newsletter = _verified(data, "channels", "newsletter")
    if link := _url(newsletter.get("signup_url")) or _url(newsletter.get("url")):
        brand["newsletter_url"] = link
    palette = data.get("palette") if isinstance(data.get("palette"), dict) else {}
    if colors := brand_colors(palette, warnings):
        brand["colors"] = colors
    else:
        warnings.append("The brand has no color palette, so the site keeps its default colors.")
    files = {}
    chosen = brand_fonts(fonts, guidelines, warnings)
    if not chosen:
        warnings.append("The brand has no font files the site can use, so it keeps its default fonts.")
    numbered = {}
    for role, font in chosen.items():
        faces = []
        for face in font["faces"]:
            if face["path"] not in numbered:
                if sum(len(content) for content in files.values()) + len(face["content"]) > BUNDLE_LIMIT - IMAGE_LIMIT:
                    warnings.append(f"{font['name']} has too many large files, so the site loads fewer of them.")
                    continue
                numbered[face["path"]] = f"{role}-{len(numbered) + 1}.{face['kind']}"
                files[f"fonts/{numbered[face['path']]}"] = face["content"]
            faces.append({"file": numbered[face["path"]], "weight": face["weight"], "style": face["style"]})
        if faces:
            brand.setdefault("fonts", {})[role] = {"name": font["name"], "generic": font["generic"], "faces": faces}
    logo = _choose({key: value for key, value in images.items() if not any(n in key.lower() for n in ICON_NAMES)} or images,
                   LOGO_NAMES, False)
    icon = _choose({key: value for key, value in images.items() if any(n in key.lower() for n in ICON_NAMES)}, ICON_NAMES, True)
    icon = icon or (_choose(images, LOGO_NAMES, True) if images else None)
    for kind, content in (("logo", logo), ("icon", icon)):
        if content and sum(len(item) for item in files.values()) + len(content) <= BUNDLE_LIMIT:
            brand[kind] = f"{kind}.png"
            files[f"{kind}.png"] = content
    if images and not logo:
        warnings.append("The brand logo is not a PNG, JPEG or WebP image WordPress can use (SVG is not supported).")
    elif not images:
        warnings.append("The brand has no logo, so the site shows its name instead.")
    return brand, files, warnings


def _wordpress():
    inventory = bindings.load_inventory()
    if not inventory["initialized"]:
        raise WorkspaceError(409, "Set up the host app manager first.")
    app = next((item for item in inventory["apps"] if item.get("app_id") == "wordpress"), None)
    row = bindings.deployment_row(inventory["instance_id"], app) if app else None
    if not row:
        raise WorkspaceError(404, "Install WordPress in Apps first.")
    return row


def preview(root):
    """What applying the brand would change, for the Console to show before it does."""
    brand, files, warnings = build(root)
    try:
        row = _wordpress()
        deployment = {"deploymentId": row["deployment_id"], "state": row["state"], "url": row["url"]}
    except ConnectionError:
        deployment = None
    logo = files.get(brand.get("logo", ""))
    return {
        "brand": {key: value for key, value in brand.items() if key not in ("version", "logo", "icon")},
        "logo": "data:image/png;base64," + b64encode(logo).decode("ascii") if logo else None,
        "icon": bool(brand.get("icon")),
        "warnings": warnings,
        "deployment": deployment,
    }


def apply(root, request):
    """Apply the saved brand to the WordPress deployment the Console showed the owner."""
    if not isinstance(request, dict) or set(request) != {"deploymentId"} or not isinstance(request["deploymentId"], str):
        raise WorkspaceError(422, "Choose the WordPress deployment to update.")
    brand, files, _ = build(root)
    try:
        row = _wordpress()
    except ConnectionError:
        raise WorkspaceError(503, "The host app manager is unavailable. Try again in a moment.") from None
    if row["deployment_id"] != request["deploymentId"]:
        raise WorkspaceError(409, "WordPress was reinstalled or replaced. Reopen Apps and try again.")
    if row["state"] != "running":
        raise WorkspaceError(409, "Start WordPress and wait until it is healthy, then try again.")
    body = json.dumps({
        "instance_id": row["instance_id"], "app_id": "wordpress", "deployment_id": row["deployment_id"], "brand": brand,
        "files": {name: b64encode(content).decode("ascii") for name, content in files.items()},
    }).encode()
    try:
        result = bindings._bridge_json("POST", "/apps/wordpress/brand", "OMA_APP_MANAGER_PROVISION_KEY_FILE",
                                       limit=64 * 1024, timeout=300, provision=True, body=body,
                                       accept=(200, 400, 404, 409, 413, 422, 429, 503))
    except (OSError, ValueError, http.client.HTTPException, RecursionError):
        raise WorkspaceError(503, "The host app manager could not apply the brand. Try again in a moment.") from None
    if not isinstance(result, dict):
        raise WorkspaceError(503, "The host app manager could not apply the brand. Try again in a moment.")
    if result.get("status") != "applied":
        message = result.get("error") if isinstance(result.get("error"), str) else "WordPress did not accept the brand design."
        raise WorkspaceError(409, message[:300])
    return {"status": "applied", "url": row["url"]}
