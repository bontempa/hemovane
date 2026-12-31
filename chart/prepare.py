"""Build the pinned client and compact the single-executable dashboard."""

import argparse
import base64
import hashlib
import json
import os
import re
from pathlib import Path
import subprocess

root = Path(__file__).resolve().parent.parent
chart = root / 'chart'
MAGIC = b'\x00asm\x01\x00\x00\x00'


def lz4_block(source):
    """Emit a deterministic LZ4 block using bounded lookahead over prior matches."""
    block, last = bytearray(), {}
    anchor = pos = 0
    size = len(source)

    def lengths(n):
        if n >= 15:
            extra, rest = divmod(n - 15, 255)
            block.extend(b'\xff' * extra)
            block.append(rest)

    def remember(start, end):
        for i in range(start, min(end, size - 3)):
            key = source[i:i + 4]
            chain = last.setdefault(key, [])
            chain.append(i)
            if len(chain) > 1024:
                del chain[:len(chain) - 1024]

    def longest(at):
        best_len, best_offset = 0, 0
        for previous in reversed(last.get(source[at:at + 4], [])):
            offset = at - previous
            if offset > 65535:
                break
            if best_len and source[at + best_len:at + best_len + 1] != source[previous + best_len:previous + best_len + 1]:
                continue
            end = at + 4
            while end < size - 5 and source[end] == source[end - offset]:
                end += 1
            length = end - at
            if length > best_len:
                best_len, best_offset = length, offset
                if at + length >= size - 5:
                    break
        return best_len, best_offset

    # LZ4 keeps the last five bytes literal and starts the last match at
    # least twelve bytes from the end, even if more bytes could match.
    while pos + 12 <= size:
        length, offset = longest(pos)
        if length >= 4 and pos + 2 + 12 <= size:
            skip = False
            for ahead in range(1, 3):
                next_len, _ = longest(pos + ahead)
                if next_len > length:
                    skip = True
                    break
            if skip:
                remember(pos, pos + 1)
                pos += 1
                continue
        if length >= 4:
            literal, match = pos - anchor, length - 4
            block.append((min(literal, 15) << 4) | min(match, 15))
            lengths(literal)
            block.extend(source[anchor:pos])
            block.extend(offset.to_bytes(2, 'little'))
            lengths(match)
            remember(pos, pos + length)
            anchor = pos = pos + length
        else:
            remember(pos, pos + 1)
            pos += 1

    literal = size - anchor
    block.append(min(15, literal) << 4)
    lengths(literal)
    block.extend(source[anchor:])
    return block


def packed_wasm(binary):
    def leb(n):
        value = bytearray()
        while n >= 128:
            value.append((n & 127) | 128)
            n >>= 7
        value.append(n)
        return value

    # Keep the embed a valid WASM module. Its sole custom section contains
    # the uncompressed length (u32 LE) and a lossless block of the chart.
    name = b'hemovane.chart.lz4'
    section = leb(len(name)) + name + len(binary).to_bytes(4, 'little') + lz4_block(binary)
    return MAGIC + b'\x00' + leb(len(section)) + section


def esbuild_tool():
    manifest = json.loads((chart / 'package.json').read_text(encoding='utf-8'))
    version = manifest['devDependencies']['esbuild']
    esbuild = os.environ.get('ESBUILD') or str(chart / 'node_modules/.bin/esbuild')
    try:
        actual = subprocess.check_output([esbuild, '--version'], text=True).strip()
    except FileNotFoundError:
        raise SystemExit('missing esbuild: run npm ci --prefix chart --include=dev --ignore-scripts or set ESBUILD') from None
    if actual != version:
        raise SystemExit(f'expected esbuild {version}, got {actual}')
    return esbuild


def minify(esbuild, script):
    # A closed scope lets the minifier shorten app-wide bindings. Shared Hemo
    # and the VIEW_SETTINGS config binding are read, not bundled or renamed.
    packed = subprocess.check_output([
        esbuild, '--loader=js', '--charset=utf8', '--format=iife', '--minify',
    ], input=script.encode('utf-8')).decode('utf-8')
    if not packed.strip() or '"##' in packed or '</script' in packed.lower():
        raise SystemExit('minified script is not safe to embed in the dashboard literal')
    return packed


def compact_dashboard(esbuild):
    """Compact only the dashboard's own script and stylesheet."""
    source = (root / 'page.blood').read_text(encoding='utf-8')
    start = 'const DASHBOARD_SOURCE: str = r##"'
    if source.count(start) != 1:
        raise SystemExit('expected one dashboard source literal')
    template, delimiter, _ = source.split(start, 1)[1].partition('"##')
    head, opening, tail = template.rpartition('\n<script>\n')
    script, closing, rest = tail.partition('</script>')
    if not (delimiter and opening and closing and rest == '</body></html>\n'
            and head.count('@chart-wasm@') == 1):
        raise SystemExit('unexpected dashboard script boundaries')
    before, style_open, tail = head.partition('\n<style>\n')
    style, style_close, after = tail.partition('</style>')
    if not (style_open and style_close and style.strip() and after.startswith('</head>')
            and head.count('<style>') == head.count('</style>') == 1):
        raise SystemExit('unexpected dashboard stylesheet boundaries')
    compact_style = subprocess.check_output([
        esbuild, '--loader=css', '--charset=utf8', '--minify-whitespace',
    ], input=style.encode('utf-8')).decode('utf-8').strip()
    if not compact_style or '"##' in compact_style or '</style' in compact_style.lower():
        raise SystemExit('minified stylesheet is not safe to embed in the dashboard literal')
    head = before + style_open + compact_style + style_close + after
    return head + opening + minify(esbuild, script) + closing + rest


def compact_shared_dashboard_script(esbuild):
    """Derive the Vane dashboard asset from the verified upstream snapshot."""
    snapshot = root / 'hemocore'
    ui = (snapshot / 'ui.blood').read_bytes()
    lines = (snapshot / 'SHA256SUMS').read_text(encoding='ascii').splitlines()
    hashes = [fields[0] for fields in map(str.split, lines) if fields[1:] == ['ui.blood']]
    if hashes != [hashlib.sha256(ui).hexdigest()]:
        raise SystemExit('hemocore/ui.blood does not match the snapshot checksum')
    marker = 'pub const SCRIPT: str = r##"<script>\n'
    source = ui.decode('utf-8')
    if source.count(marker) != 1:
        raise SystemExit('expected one shared classic script')
    script, end, _ = source.split(marker, 1)[1].partition('</script>\n"##')
    if not end or '</script' in script.lower():
        raise SystemExit('unexpected shared script boundaries')
    embedded = re.compile(r"const bytes = Uint8Array\.from\(atob\('([A-Za-z0-9+/=]+)'\), char => char\.charCodeAt\(0\)\);")
    matches = embedded.findall(script)
    if len(matches) != 1:
        raise SystemExit('expected one embedded shared WASM literal')
    wasm = base64.b64decode(matches[0], validate=True)
    if wasm[:8] != MAGIC:
        raise SystemExit('expected an embedded shared WebAssembly module')
    packed = len(wasm).to_bytes(4, 'little') + lz4_block(wasm)
    encoded = base64.b64encode(packed).decode('ascii')
    decoder = ("function sharedBytes(text){"
               "const p=Uint8Array.from(atob(text),c=>c.charCodeAt(0));"
               "if(p.length<5)throw Error('Invalid shared script block');"
               "const n=new DataView(p.buffer,p.byteOffset,p.byteLength).getUint32(0,true);"
               "if(n<8||n>65536)throw Error('Invalid shared script size');"
               "const o=new Uint8Array(n);"
               "let i=4,a=0;const bad=()=>{throw Error('Invalid shared script block')};"
               "const ext=f=>{if(f===15){let x;do{if(i>=p.length)bad();x=p[i++];f+=x}while(x===255)}return f};"
               "while(i<p.length){const t=p[i++],l=ext(t>>4);"
               "(i+l>p.length||a+l>n)&&bad();o.set(p.subarray(i,i+l),a);i+=l;a+=l;"
               "if(i===p.length)break;i+2>p.length&&bad();"
               "const d=p[i]|p[i+1]<<8;i+=2;const m=ext(t&15)+4;"
               "(!d||d>a||a+m>n)&&bad();for(let e=a+m;a<e;a++)o[a]=o[a-d]}"
               "a!==n&&bad();return o}")
    script = embedded.sub(lambda _: f"const bytes = sharedBytes('{encoded}');", script)
    anchor = 'function bootBrowserPolicy() {'
    if script.count(anchor) != 1:
        raise SystemExit('expected one shared browser policy boot')
    script = script.replace(anchor, decoder + '\n' + anchor, 1)
    return '<script>\n' + minify(esbuild, script) + '</script>\n'


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('wasm', type=Path, help='path for the compiled WASM')
parser.add_argument('--embed', action='store_true', help='generate the compact dashboard and WASM native input')
args = parser.parse_args()
if args.embed:
    esbuild = esbuild_tool()
    dashboard = compact_dashboard(esbuild)
    shared_script = compact_shared_dashboard_script(esbuild)
wasm = args.wasm.resolve()
wasm.parent.mkdir(parents=True, exist_ok=True)
subprocess.run([
    'blood', 'build', 'hemovane_chart.chart_duration', '--emit', 'cdylib',
    '--target', 'wasm32-unknown-unknown', '--opt', 'z', '--lto', 'full', '-o', str(wasm),
], cwd=chart, check=True)
if args.embed:
    binary = wasm.read_bytes()
    if not binary.startswith(MAGIC):
        raise SystemExit('expected a compiled WebAssembly module')
    generated = root / 'chart_asset.generated.blood'
    temporary = generated.with_suffix('.tmp')
    encoded = base64.b64encode(packed_wasm(binary)).decode('ascii')
    temporary.write_text(f'namespace hemovane\n\nconst CHART_WASM: str = "{encoded}"\n'
                         f'const SHARED_DASHBOARD_SCRIPT: str = r##"{shared_script}"##\n'
                         f'const PAGE: str = r##"{dashboard}"##\n', encoding='utf-8')
    temporary.replace(generated)
