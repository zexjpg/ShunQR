/* ZXing WASM 解码适配器：wasm 以 base64 内联，通过 wasmBinary 覆盖参数直接编译，
   不产生任何网络请求，也不需要 offscreen 文档。 */
(function (global) {
  'use strict';

  var WASM_B64 = /*__WASM_B64__*/;

  var MAX_PIXELS = 6000000;
  var MAX_SYMBOLS = 8;
  var PASSES = [
    { name: 'normal', scale: 1, binarizer: 'LocalAverage' },
    { name: 'histogram', scale: 1, binarizer: 'GlobalHistogram' },
    { name: 'upscale2', scale: 2, binarizer: 'LocalAverage' },
    { name: 'fixed', scale: 1, binarizer: 'FixedThreshold' },
    { name: 'upscale3', scale: 3, binarizer: 'LocalAverage' }
  ];

  var ready = null;
  function ensureReady() {
    if (!ready) {
      var binary = base64ToBytes(WASM_B64);
      ready = global.ZXingBridge.prepareZXingModule({
        overrides: { wasmBinary: binary },
        fireImmediately: true
      });
    }
    return ready;
  }

  function base64ToBytes(base64) {
    var binary = atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  async function decodeImageData(imageData) {
    await ensureReady();
    var errors = [];
    for (var i = 0; i < PASSES.length; i++) {
      var pass = PASSES[i];
      var total = imageData.width * imageData.height * pass.scale * pass.scale;
      if (total > MAX_PIXELS) continue;

      var passData = pass.scale === 1 ? imageData : scaleImageData(imageData, pass.scale);
      try {
        var hits = await global.ZXingBridge.readBarcodes(passData, {
          formats: ['Any'],
          tryHarder: true,
          tryRotate: true,
          tryInvert: true,
          maxNumberOfSymbols: MAX_SYMBOLS,
          binarizer: pass.binarizer
        });
        var clean = (hits || []).filter(function (hit) {
          return hit && hit.text && hit.isValid !== false;
        });
        if (clean.length > 0) {
          return clean.map(simplify);
        }
      } catch (err) {
        errors.push(String((err && err.message) || err));
      }
    }
    if (errors.length > 0 && /wasm|WebAssembly|abort/i.test(errors.join(' '))) {
      throw new Error('wasm-init-failed: ' + errors[0]);
    }
    return [];
  }

  function scaleImageData(src, scale) {
    var w = src.width * scale;
    var h = src.height * scale;
    var canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    var ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    var tmp = document.createElement('canvas');
    tmp.width = src.width;
    tmp.height = src.height;
    tmp.getContext('2d').putImageData(src, 0, 0);
    ctx.drawImage(tmp, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h);
  }

  function simplify(hit) {
    var pos = hit.position || null;
    return {
      text: String(hit.text || ''),
      format: String(hit.format || 'QRCode'),
      position: pos ? {
        topLeft: pos.topLeft,
        topRight: pos.topRight,
        bottomRight: pos.bottomRight,
        bottomLeft: pos.bottomLeft
      } : null
    };
  }

  global.ShunQRDecoder = {
    name: 'ZXing WASM',
    formats: '全码制',
    decode: decodeImageData,
    preload: ensureReady
  };
})(typeof window !== 'undefined' ? window : globalThis);
