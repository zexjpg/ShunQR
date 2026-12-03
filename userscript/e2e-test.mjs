/* 端到端闭环测试：用项目自带编码器生成 QR 矩阵 → 展开为 RGBA ImageData → 喂给两个解码器 → 断言文本一致。
   这验证了内联 WASM/jsQR 真正可执行，而不只是接口注册。 */
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(ROOT, 'dist');
const TEXT = 'https://example.com/shunqr-e2e-测试';

function makeSandbox() {
  const sandbox = {
    console,
    atob: (b64) => Buffer.from(b64, 'base64').toString('binary'),
    btoa: (bin) => Buffer.from(bin, 'binary').toString('base64'),
    setTimeout, clearTimeout, TextEncoder, TextDecoder, URL, Blob,
    Uint8Array, Uint8ClampedArray, ArrayBuffer, WebAssembly, Promise, Math, Date, JSON,
    createImageBitmap: async () => ({ width: 1, height: 1, close() {} }),
    navigator: { clipboard: { writeText: async () => {} } },
    document: {
      readyState: 'loading',
      addEventListener() {},
      documentElement: { style: { setProperty() {} } },
      createElement() {
        // scaleImageData 兜底路径用不到（首次 pass  scale=1 即命中），这里给个最小 canvas mock
        return {
          width: 0, height: 0,
          getContext() { return { putImageData() {}, drawImage() {}, getImageData: (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }) }; }
        };
      }
    },
    location: { href: 'https://example.com/' }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  sandbox.GM_getValue = () => undefined;
  sandbox.GM_setValue = () => {};
  sandbox.GM_setClipboard = async () => {};
  sandbox.GM_openInTab = () => {};
  sandbox.GM_registerMenuCommand = () => {};
  sandbox.GM_xmlhttpRequest = () => {};
  vm.createContext(sandbox);
  return sandbox;
}

// 把 QR 模型渲染成 RGBA 像素（4 模块静默区，每模块 6px，白底黑码）
function modelToImageData(sandbox, model) {
  const QUIET = 4;
  const CELL = 6;
  const n = model.moduleCount;
  const total = (n + QUIET * 2) * CELL;
  const data = new sandbox.Uint8ClampedArray(total * total * 4);
  // 白底
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 255; data[i + 1] = 255; data[i + 2] = 255; data[i + 3] = 255;
  }
  // 黑码
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!model.grid[r * n + c]) continue;
      for (let dy = 0; dy < CELL; dy++) {
        for (let dx = 0; dx < CELL; dx++) {
          const px = (c + QUIET) * CELL + dx;
          const py = (r + QUIET) * CELL + dy;
          const idx = (py * total + px) * 4;
          data[idx] = 0; data[idx + 1] = 0; data[idx + 2] = 0; data[idx + 3] = 255;
        }
      }
    }
  }
  return { width: total, height: total, data };
}

async function test(file) {
  const code = fs.readFileSync(path.join(DIST, file), 'utf8');
  const sandbox = makeSandbox();
  vm.runInContext(code, sandbox, { filename: file });

  const built = sandbox.QRPayload.build('text', { text: TEXT });
  const model = sandbox.QRGen.build(built.text, sandbox.QRGen.DEFAULT_STYLE);
  if (!model.ok) throw new Error(`${file}: 生成模型失败`);

  const imageData = modelToImageData(sandbox, model);
  const results = await sandbox.ShunQRDecoder.decode(imageData);
  if (!Array.isArray(results) || results.length === 0) throw new Error(`${file}: 解码返回空结果`);
  const hit = results.find((r) => String(r.text).trim() === TEXT);
  if (!hit) throw new Error(`${file}: 解码文本不匹配，得到 ${JSON.stringify(results.map((r) => r.text))}`);

  console.log(`[ok] ${file}: 生成→解码闭环通过，引擎=${sandbox.ShunQRDecoder.name}，码制=${hit.format}`);
}

await test('ShunQR-Full.user.js');
await test('ShunQR-Lite.user.js');
console.log('[done] 端到端解码验证通过');
