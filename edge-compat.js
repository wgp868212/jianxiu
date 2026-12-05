/* ============================================================
 * edge-compat.js —— 全站 Edge（Chromium 内核）兼容层
 * ------------------------------------------------------------
 * 目标：在 Edge 79 ~ 最新版（含 in-private、省电模式、触屏、
 * Windows 125%/150% 缩放）下都不炸、不白屏、不卡死。
 *
 * 设计原则：
 *   1. 只做"兜底"，不改变原有逻辑；所有补丁都是幂等的。
 *   2. 不覆盖已有实现，只在检测到缺失时挂上。
 *   3. 任何一处出错都 try/catch 吞掉，绝不影响主流程。
 *
 * 用法：在每个页面的 </head> 前引入
 *   <script src="edge-compat.js"></script>
 * （Downloads 子目录用 ../edge-compat.js）
 * ============================================================ */
(function () {
  'use strict';

  var W = window;
  var D = document;

  function safe(fn) {
    try { fn(); } catch (e) {
      if (W.console && console.warn) console.warn('[edge-compat]', e && e.message);
    }
  }

  // ------------------------------------------------------------
  // 1. 老 API 兜底
  // ------------------------------------------------------------
  safe(function () {
    // rAF / cAF 前缀
    if (!W.requestAnimationFrame) {
      W.requestAnimationFrame = W.webkitRequestAnimationFrame || function (cb) {
        return W.setTimeout(function () { cb(Date.now()); }, 16);
      };
    }
    if (!W.cancelAnimationFrame) {
      W.cancelAnimationFrame = W.webkitCancelAnimationFrame || function (id) {
        W.clearTimeout(id);
      };
    }

    // Math.imul（EdgeHTML 没有）
    if (!Math.imul) {
      Math.imul = function (a, b) {
        var ah = (a >>> 16) & 0xffff, al = a & 0xffff;
        var bh = (b >>> 16) & 0xffff, bl = b & 0xffff;
        return ((al * bl) + (((ah * bl + al * bh) << 16) >>> 0) | 0);
      };
    }

    // Element.matches / closest
    if (!Element.prototype.matches) {
      Element.prototype.matches = Element.prototype.msMatchesSelector
        || Element.prototype.webkitMatchesSelector
        || function (s) {
          var m = (this.document || this.ownerDocument).querySelectorAll(s);
          var i = m.length;
          while (--i >= 0 && m[i] !== this) {}
          return i > -1;
        };
    }
    if (!Element.prototype.closest) {
      Element.prototype.closest = function (s) {
        var el = this;
        while (el && el.nodeType === 1) {
          if (el.matches(s)) return el;
          el = el.parentElement || el.parentNode;
        }
        return null;
      };
    }

    // NodeList.forEach
    if (W.NodeList && !NodeList.prototype.forEach) {
      NodeList.prototype.forEach = Array.prototype.forEach;
    }

    // 数组 includes
    if (!Array.prototype.includes) {
      Array.prototype.includes = function (v) { return this.indexOf(v) !== -1; };
    }

    // String.padStart / padEnd（时间显示用）
    if (!String.prototype.padStart) {
      String.prototype.padStart = function (len, pad) {
        var s = String(this);
        pad = pad === undefined ? ' ' : String(pad);
        while (s.length < len) s = pad + s;
        return s;
      };
    }
    if (!String.prototype.padEnd) {
      String.prototype.padEnd = function (len, pad) {
        var s = String(this);
        pad = pad === undefined ? ' ' : String(pad);
        while (s.length < len) s = s + pad;
        return s;
      };
    }

    // Object.assign
    if (typeof Object.assign !== 'function') {
      Object.assign = function (target) {
        for (var i = 1; i < arguments.length; i++) {
          var src = arguments[i];
          if (!src) continue;
          for (var k in src) if (Object.prototype.hasOwnProperty.call(src, k)) target[k] = src[k];
        }
        return target;
      };
    }
  });

  // ------------------------------------------------------------
  // 2. 存储兜底：Edge 隐身模式 / 禁用 Cookie 时 localStorage 会抛异常
  // ------------------------------------------------------------
  safe(function () {
    var ok = true;
    try {
      W.localStorage.setItem('__ec_probe__', '1');
      W.localStorage.removeItem('__ec_probe__');
    } catch (e) { ok = false; }

    if (!ok) {
      // 用内存 Map 顶替，页面至少不报错（刷新后数据不保留）
      var mem = {};
      var shim = {
        getItem: function (k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null; },
        setItem: function (k, v) { mem[k] = String(v); },
        removeItem: function (k) { delete mem[k]; },
        clear: function () { mem = {}; },
        key: function (i) { return Object.keys(mem)[i] || null; },
        get length() { return Object.keys(mem).length; }
      };
      try { Object.defineProperty(W, 'localStorage', { value: shim, configurable: true }); } catch (e2) {}
      try { Object.defineProperty(W, 'sessionStorage', { value: shim, configurable: true }); } catch (e3) {}
      if (console.warn) console.warn('[edge-compat] localStorage 不可用，已切换为内存存储');
    }
  });

  // ------------------------------------------------------------
  // 3. 存储包装：统一兜住 SecurityError / QuotaExceededError
  // ------------------------------------------------------------
  W.EdgeCompat = W.EdgeCompat || {};
  W.EdgeCompat.storage = {
    get: function (k, fallback) {
      try {
        var v = W.localStorage.getItem(k);
        return v === null ? fallback : v;
      } catch (e) { return fallback; }
    },
    set: function (k, v) {
      try { W.localStorage.setItem(k, v); return true; } catch (e) { return false; }
    },
    remove: function (k) {
      try { W.localStorage.removeItem(k); return true; } catch (e) { return false; }
    }
  };

  // ------------------------------------------------------------
  // 4. fetch 超时兜底：Edge 在网络异常时可能长时间挂起
  //    （原代码多处 fetch 没有超时，弱网下会一直转圈）
  // ------------------------------------------------------------
  safe(function () {
    if (!W.fetch || W.__ecFetchWrapped) return;
    var raw = W.fetch.bind(W);
    W.fetch = function (input, init) {
      init = init || {};
      // 调用方自己传了 signal 就不干预
      if (init.signal || typeof AbortController === 'undefined') {
        return raw(input, init);
      }
      var ctrl = new AbortController();
      var ms = init.timeout || 15000;
      var timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, ms);
      init.signal = ctrl.signal;
      return raw(input, init).then(function (r) {
        clearTimeout(timer);
        return r;
      }, function (err) {
        clearTimeout(timer);
        throw err;
      });
    };
    W.__ecFetchWrapped = true;
  });

  // ------------------------------------------------------------
  // 5. Web Crypto 兜底：Edge 只在安全上下文（https / localhost）暴露
  //    crypto.subtle，本地 file:// 打开时是 undefined → 登录会直接崩
  // ------------------------------------------------------------
  safe(function () {
    W.EdgeCompat.hasSubtle = !!(W.crypto && W.crypto.subtle && W.crypto.subtle.deriveBits);
    if (!W.EdgeCompat.hasSubtle && W.console && console.warn) {
      console.warn('[edge-compat] 当前不是安全上下文，crypto.subtle 不可用；如登录失效请用 http://localhost 或 https 打开');
    }
  });

  // ------------------------------------------------------------
  // 6. 事件与滚动
  // ------------------------------------------------------------
  safe(function () {
    // Ctrl + 滚轮 在 Edge 里是"页面缩放"，会把 canvas / 布局搞变形
    D.addEventListener('wheel', function (e) {
      if (e.ctrlKey) e.preventDefault();
    }, { passive: false });

    // 双指捏合缩放（Edge 触摸板）
    D.addEventListener('gesturestart', function (e) { e.preventDefault(); }, false);

    // iOS/Edge 移动端双击缩放
    var lastTouch = 0;
    D.addEventListener('touchend', function (e) {
      var now = Date.now();
      if (now - lastTouch <= 300) e.preventDefault();
      lastTouch = now;
    }, { passive: false });
  });

  // ------------------------------------------------------------
  // 7. 100vh 修正：Edge 移动端地址栏收起/展开会让 100vh 跳动
  //    写入 --ec-vh 供 CSS 使用
  // ------------------------------------------------------------
  safe(function () {
    function setVH() {
      try {
        D.documentElement.style.setProperty('--ec-vh', (W.innerHeight * 0.01) + 'px');
      } catch (e) {}
    }
    setVH();
    W.addEventListener('resize', setVH);
    W.addEventListener('orientationchange', function () { setTimeout(setVH, 120); });
  });

  // ------------------------------------------------------------
  // 8. 图片解码兜底 + 加载失败占位
  // ------------------------------------------------------------
  safe(function () {
    // decoding="async" 在旧内核不认，不影响；这里只处理 onerror 兜底
    D.addEventListener('error', function (e) {
      var el = e.target;
      if (el && el.tagName === 'IMG' && !el.dataset.ecFallback) {
        el.dataset.ecFallback = '1';
        el.style.background = 'rgba(255,255,255,0.06)';
        el.style.opacity = '0.6';
      }
    }, true);
  });

  // ------------------------------------------------------------
  // 9. 页面级错误兜底：任何脚本抛错时，不要留下一个"半死"的遮罩
  // ------------------------------------------------------------
  safe(function () {
    W.addEventListener('error', function (e) {
      // 只处理脚本错误，不干扰资源加载
      if (!e || !e.message) return;
      // 开屏遮罩如果卡住（脚本异常导致没被移除），强制放行
      setTimeout(function () {
        var ov = D.getElementById('introOverlay');
        if (ov && ov.parentNode && getComputedStyle(ov).display !== 'none') {
          var stillDark = ov.classList.contains('hide') === false;
          if (stillDark) {
            ov.style.transition = 'opacity .3s';
            ov.style.opacity = '0';
            ov.style.pointerEvents = 'none';
            setTimeout(function () {
              if (ov.parentNode) ov.parentNode.removeChild(ov);
            }, 400);
          }
        }
      }, 2500);
    }, true);
  });

  // ------------------------------------------------------------
  // 10. 标记：CSS 可以据此做降级（html.ec-*）
  // ------------------------------------------------------------
  safe(function () {
    var el = D.documentElement;
    el.classList.add('ec-ready');

    // 是否支持 backdrop-filter
    var supportsBD = false;
    try {
      supportsBD = !!(W.CSS && CSS.supports && (CSS.supports('backdrop-filter', 'blur(4px)') || CSS.supports('-webkit-backdrop-filter', 'blur(4px)')));
    } catch (e) {}
    if (supportsBD) el.classList.add('ec-bdf'); else el.classList.add('ec-no-bdf');

    // 是否触屏
    if (W.matchMedia && W.matchMedia('(hover: none)').matches) el.classList.add('ec-touch');

    // 是否省电模式（Edge 的 efficiency mode 会触发 saveData）
    try {
      if (navigator.connection && navigator.connection.saveData) el.classList.add('ec-savedata');
    } catch (e) {}
  });

/* 无 GPU 渲染检测 —— 插入在 edge-compat.js 的 IIFE 内部末尾 */
  // ------------------------------------------------------------
  // 11. GPU 渲染能力检测（这个站点卡不卡，就取决于这一项）
  //     Chrome 默认开硬件加速，Edge 默认也可能被关掉：
  //       · 设置里关了「使用图形加速」
  //       · 显卡驱动被 Edge 列入黑名单
  //       · 远程桌面 / 虚拟机 / 虚拟显示器（如 Todesk 虚拟显卡）在场
  //       · 节能模式 / 电池模式
  //     一旦没有 GPU，backdrop-filter 会退化成 CPU 软件高斯模糊，
  //     每帧糊一次整屏，滚动直接掉到个位数帧。
  //     检测到就挂 html.ec-nogpu，由 CSS 统一降级为不透明背景。
  // ------------------------------------------------------------
  safe(function () {
    var el = D.documentElement;
    var noGPU = false;
    var reason = '';

    // a) WebGL 探测：能否拿到硬件加速的渲染器
    try {
      var c = D.createElement('canvas');
      var gl = c.getContext('webgl') || c.getContext('experimental-webgl');
      if (!gl) {
        noGPU = true;
        reason = 'no-webgl';
      } else {
        var dbg = gl.getExtension('WEBGL_debug_renderer_info');
        var renderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
        renderer = String(renderer || '').toLowerCase();
        // 软件渲染的典型标识
        if (/swiftshader|software|llvmpipe|microsoft basic render|basic render driver|mesa offscreen/.test(renderer)) {
          noGPU = true;
          reason = 'software-renderer:' + renderer.slice(0, 40);
        }
        // 已知会拖慢模糊的虚拟显示器
        if (/todesk|parsec|virtual display|virtualbox|vmware svga|hyper-v video|rdpdd|citrix/.test(renderer)) {
          noGPU = true;
          reason = 'virtual-display:' + renderer.slice(0, 40);
        }
        try { var lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext(); } catch (e) {}
      }
    } catch (e) {
      noGPU = true;
      reason = 'webgl-exception';
    }

    // b) 有的环境 WebGL 能建但实际走 CPU，用帧耗时二次确认
    if (!noGPU) {
      try {
        var t0 = performance.now();
        var frames = 0;
        var probeCanvas = D.createElement('canvas');
        probeCanvas.width = 640; probeCanvas.height = 360;
        var pctx = probeCanvas.getContext('2d');
        for (var i = 0; i < 3; i++) {
          pctx.filter = 'blur(8px)';
          pctx.drawImage(c, 0, 0, 640, 360);
          pctx.filter = 'none';
        }
        var t1 = performance.now();
        // 三次 640×360 的 8px 模糊超过 60ms，说明是软件合成
        if (t1 - t0 > 60) {
          noGPU = true;
          reason = 'slow-blur:' + Math.round(t1 - t0) + 'ms';
        }
      } catch (e) {}
    }

    // c) 让用户能手动切换：?gpu=1 强制当作有 GPU，?gpu=0 强制降级
    try {
      var m = String(location.search || '').match(/[?&]gpu=(\d)/);
      if (m) {
        noGPU = m[1] === '0';
        reason = 'url-override';
      }
    } catch (e) {}

    if (noGPU) {
      el.classList.add('ec-nogpu');
      W.EdgeCompat.noGPU = true;
      W.EdgeCompat.noGPUReason = reason;
      if (W.console && console.info) {
        console.info('[edge-compat] 检测到无 GPU / 软件渲染，已关闭毛玻璃特效。原因：' + reason +
          '。如需强制开启，在网址后加 ?gpu=1');
      }
    } else {
      el.classList.add('ec-gpu');
      W.EdgeCompat.noGPU = false;
    }
  });

})();
