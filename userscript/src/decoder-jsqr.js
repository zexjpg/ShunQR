/* jsQR 解码适配器：纯 JS，仅 QR Code，无 WASM/CSP 顾虑。 */
(function (global) {
  'use strict';

  // jsQR UMD 在浏览器里挂到 global.jsQR
  function getJsQR() {
    return (typeof module !== 'undefined' && module.exports) || global.jsQR;
  }

  async function decodeImageData(imageData) {
    var jsQR = getJsQR();
    if (typeof jsQR !== 'function') throw new Error('jsqr-not-loaded');

    var code = jsQR(imageData.data, imageData.width, imageData.height, {
      inversionAttempts: 'attemptBoth'
    });
    if (!code || !code.data) return [];
    return [{
      text: String(code.data),
      format: 'QRCode',
      position: code.location ? {
        topLeft: code.location.topLeftCorner,
        topRight: code.location.topRightCorner,
        bottomRight: code.location.bottomRightCorner,
        bottomLeft: code.location.bottomLeftCorner
      } : null
    }];
  }

  global.ShunQRDecoder = {
    name: 'jsQR',
    formats: 'QR Code',
    decode: decodeImageData,
    preload: async function () {}
  };
})(typeof window !== 'undefined' ? window : globalThis);
