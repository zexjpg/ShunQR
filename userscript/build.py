#!/usr/bin/env python3
"""把 ShunQR 扩展的各个模块拼装成两个自包含的油猴脚本单文件。

产物：
  dist/ShunQR-Full.user.js  - 内联 ZXing WASM，全码制
  dist/ShunQR-Lite.user.js  - 内联 jsQR，仅 QR Code，体积小

用法：python userscript/build.py
"""
import base64
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'userscript', 'src')
OUT = os.path.join(ROOT, 'userscript', 'dist')


def read(*parts):
    with open(os.path.join(*parts), 'r', encoding='utf-8') as f:
        return f.read()


def write(path, content):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8', newline='\n') as f:
        f.write(content)
    print(f'[ok] {path}  ({len(content.encode("utf-8")) / 1024:.0f} KB)')


META = '''// ==UserScript==
// @name         ShunQR 顺手码（油猴版{edition}）
// @namespace    https://github.com/zexjpg/ShunQR
// @version      1.2.1
// @description  框选/右键识别网页二维码，一键复制、连续扫、历史导出，还能本地生成二维码。全程不联网、不上传。{extra}
// @author       zexjpg
// @match        *://*/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_setClipboard
// @grant        GM_openInTab
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @run-at       document-end
// @noframes
// ==/UserScript==
'''


def build_zxing_bridge():
    """把 ZXing 的两个 ES module 合并成挂全局的 IIFE。"""
    share = read(ROOT, 'vendor', 'zxing', 'dist', 'es', 'share.js')
    index = read(ROOT, 'vendor', 'zxing', 'dist', 'es', 'reader', 'index.js')

    # share.js: 去掉 export 块
    share = re.sub(r'export\s*\{[^}]*\}\s*;', '', share, flags=re.S)

    # index.js: import 别名直接指向 share.js 的内部符号
    aliases = (
        'const ui = S, fi = v, li = Z, $i = N, Ti = H, Pi = O, Ci = M, '
        'Ri = y, Fi = F, Ai = j, Si = A, ki = b, Oi = L, ji = R;\n'
    )
    index = re.sub(r'import\s*\{[^}]*\}\s*from\s*"\.\./share\.js"\s*;', '', index, flags=re.S)
    index = re.sub(r'export\s*\{[^}]*\}\s*;', '', index, flags=re.S)

    expose = '''
globalThis.ZXingBridge = {
  prepareZXingModule: Ae,
  readBarcodes: Se,
  purgeZXingModule: pi,
  getZXingModule: hi,
  setZXingModuleOverrides: _i,
  readBarcodesFromImageData: yi,
  readBarcodesFromImageFile: gi,
  barcodeFormats: Pi,
  binarizers: Ci,
  characterSets: Ri,
  contentTypes: Fi,
  defaultReaderOptions: Ai,
  eanAddOnSymbols: Si,
  linearBarcodeFormats: ki,
  matrixBarcodeFormats: Oi,
  textModes: ji
};
'''

    return (
        '(function (global) {\n"use strict";\n'
        + share
        + '\n'
        + aliases
        + '\n'
        + index
        + '\n'
        + expose
        + '})(globalThis);\n'
    )


def build(edition):
    is_full = edition == 'Full'
    meta = META.format(
        edition='（全码制 WASM 版）' if is_full else '（轻量 QR 版）',
        extra=' 支持 QR/DataMatrix/PDF417/一维码。' if is_full else ' 仅识别 QR Code，体积更小。'
    )

    qrcode = read(ROOT, 'vendor', 'qrcode', 'qrcode.js')
    payload = read(ROOT, 'gen', 'payload.js')
    render = read(ROOT, 'gen', 'render.js')
    main = read(SRC, 'main.js')
    css = read(SRC, 'style.css')

    if is_full:
        decoder = read(SRC, 'decoder-zxing.js')
        wasm_bytes = open(os.path.join(ROOT, 'vendor', 'zxing', 'dist', 'reader', 'zxing_reader.wasm'), 'rb').read()
        wasm_b64 = base64.b64encode(wasm_bytes).decode('ascii')
        # 941KB 的 base64 单行会很长，切成 120 字符一段的模板字符串拼接
        chunks = [wasm_b64[i:i + 120] for i in range(0, len(wasm_b64), 120)]
        wasm_expr = ' + \n'.join("'" + c + "'" for c in chunks)
        decoder = decoder.replace('/*__WASM_B64__*/', wasm_expr)
        libs = build_zxing_bridge() + '\n' + decoder
    else:
        decoder = read(SRC, 'decoder-jsqr.js')
        jsqr = read(SRC, 'jsQR.js')
        libs = jsqr + '\n' + decoder

    # qrcode.js 是 UMD，浏览器环境不会自动暴露；显式挂到 window
    libs = qrcode + '\nif (typeof window !== "undefined") window.qrcode = window.qrcode || qrcode;\n' \
        + payload + '\n' + render + '\n' + libs

    main = main.replace('/*__CSS__*/', css)
    main = main.replace('/*__LIBS__*/', libs)
    main = main.replace('/*__EDITION__*/', edition)

    filename = f'ShunQR-{edition}.user.js'
    write(os.path.join(OUT, filename), meta + '\n' + main)


if __name__ == '__main__':
    build('Full')
    build('Lite')
