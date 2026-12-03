/* 运行时自检：在最小 DOM mock 下加载两个脚本，验证解码引擎初始化与接口注册。 */
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(ROOT, 'dist');

function makeSandbox() {
  const sandbox = {
    console,
    atob: (b64) => Buffer.from(b64, 'base64').toString('binary'),
    btoa: (bin) => Buffer.from(bin, 'binary').toString('base64'),
    setTimeout,
    clearTimeout,
    TextEncoder,
    TextDecoder,
    URL,
    Blob,
    Uint8Array,
    Uint8ClampedArray,
    ArrayBuffer,
    Promise,
    Math,
    Date,
    JSON,
    navigator: { clipboard: { writeText: async () => {} } },
    document: {
      readyState: 'loading',
      addEventListener() {},
      createElement() { throw new Error('DOM not mocked'); },
      documentElement: { style: { setProperty() {} } }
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

async function verify(file, expectEngine) {
  const code = fs.readFileSync(path.join(DIST, file), 'utf8');
  const sandbox = makeSandbox();
  vm.runInContext(code, sandbox, { filename: file });

  // 等待微任务（WASM 预编译是异步的）
  await new Promise((r) => setTimeout(r, 1200));

  const decoder = sandbox.ShunQRDecoder;
  if (!decoder) throw new Error(`${file}: ShunQRDecoder 未注册`);
  if (decoder.name !== expectEngine) throw new Error(`${file}: 引擎名 ${decoder.name}，预期 ${expectEngine}`);
  if (typeof decoder.decode !== 'function') throw new Error(`${file}: decode 不是函数`);

  const qr = sandbox.qrcode;
  if (!qr) throw new Error(`${file}: qrcode 编码器未加载`);
  const qgen = sandbox.QRGen;
  if (!qgen || typeof qgen.build !== 'function') throw new Error(`${file}: QRGen 未加载`);
  const payload = sandbox.QRPayload;
  if (!payload || typeof payload.build !== 'function') throw new Error(`${file}: QRPayload 未加载`);

  const built = payload.build('text', { text: 'hello-shunqr' });
  if (!built.ok || built.text !== 'hello-shunqr') throw new Error(`${file}: payload 构建失败`);
  const model = qgen.build('hello-shunqr', qgen.DEFAULT_STYLE);
  if (!model.ok) throw new Error(`${file}: QR 矩阵构建失败`);

  console.log(`[ok] ${file}: 引擎=${decoder.name} / ${decoder.formats}, 编码器=${model.version}, 全局接口齐全`);
}

await verify('ShunQR-Full.user.js', 'ZXing WASM');
await verify('ShunQR-Lite.user.js', 'jsQR');
console.log('[done] 两个脚本运行时自检通过');
