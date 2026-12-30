#!/usr/bin/env python3
"""Build the standalone qr-repair-tool.html from src/."""
from pathlib import Path
import json

ROOT = Path(__file__).resolve().parent
CORE_DIR = ROOT / "src" / "core"
APP_FILE = ROOT / "src" / "app.js"
WORKER_FILE = ROOT / "src" / "worker.js"
TEMPLATE_FILE = ROOT / "src" / "qr-tool.template.html"
OUT_FILE = ROOT / "qr-repair-tool.html"

CORE_FILES = [
    "gf256.js",
    "spec.js",
    "format.js",
    "layout.js",
    "payload.js",
    "rs.js",
    "matrix.js",
    "repair.js",
    "estimate.js",
    "index.js",
]
EXTRA_MODULES = {
    "image.js": ROOT / "src" / "image.js",
    "filters.js": ROOT / "src" / "filters.js",
}


def build_core_bundle() -> str:
    """Bundle the small CommonJS core into one browser IIFE."""
    definitions = []
    for name in CORE_FILES:
        source = (CORE_DIR / name).read_text(encoding="utf-8")
        definitions.append(
            json.dumps(name)
            + ": function (module, exports, require) {\n"
            + source
            + "\n}"
        )
    for name, path in EXTRA_MODULES.items():
        source = path.read_text(encoding="utf-8")
        definitions.append(
            json.dumps(name)
            + ": function (module, exports, require) {\n"
            + source
            + "\n}"
        )

    return f"""// Generated from src/core/*.js by build.py. Do not edit this block by hand.
(function () {{
  'use strict';
  var definitions = {{
{','.join(definitions)}
  }};
  var cache = {{}};

  function resolve(spec) {{
    return String(spec).replace(/^\\.\\//, '');
  }}

  function load(spec) {{
    var id = resolve(spec);
    if (cache[id]) return cache[id].exports;
    if (!Object.prototype.hasOwnProperty.call(definitions, id)) {{
      throw new Error('Unknown core module: ' + id);
    }}
    var module = {{ exports: {{}} }};
    cache[id] = module;
    definitions[id].call(module.exports, module, module.exports, load);
    return module.exports;
  }}

  globalThis.QRCore = load('index.js');
  globalThis.QRImage = load('image.js');
  globalThis.QRFilters = load('filters.js');
}})();"""


def main() -> None:
    template = TEMPLATE_FILE.read_text(encoding="utf-8")
    app = APP_FILE.read_text(encoding="utf-8")

    core = build_core_bundle()
    worker = core + "\n" + WORKER_FILE.read_text(encoding="utf-8")

    html = template.replace("//__CORE__", core)
    html = html.replace("//__APP__", app)
    html = html.replace("//__WORKER__", worker)

    for marker in ("//__CORE__", "//__APP__", "//__WORKER__"):
        if marker in html:
            raise SystemExit("unresolved build marker: " + marker)

    OUT_FILE.write_text(html, encoding="utf-8", newline="\n")
    print("built", OUT_FILE, "(%d bytes)" % len(html.encode("utf-8")))


if __name__ == "__main__":
    main()
