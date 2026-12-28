// 没有 node 也能把 web/src 里的真界面跑起来：浏览器里一个很小的 require。
// 文件从本机的小服务（guide-frames.py）一份份取，TS / TSX / ES 模块用 node_modules 里的 typescript.js 当场转成 CommonJS。
// 只给生成教程画面用，慢一点没关系（同步取文件，第一次要几秒）。
(function () {
  const cache = new Map(), where = new Map();
  const grab = (url) => { const r = new XMLHttpRequest(); r.open('GET', url, false); r.send(); if (r.status !== 200) throw new Error(url + ' → ' + r.status); return r.responseText; };
  window.process = { env: { NODE_ENV: 'production' } };
  const file = (p) => '/__file?path=' + encodeURIComponent(p);
  function resolve(from, id) {
    const k = from + '\n' + id;
    if (!where.has(k)) where.set(k, grab('/__resolve?from=' + encodeURIComponent(from) + '&id=' + encodeURIComponent(id)));
    return where.get(k);
  }
  function load(path) {
    if (cache.has(path)) return cache.get(path).exports;
    const mod = { exports: {} };
    cache.set(path, mod);
    if (path.startsWith('stub:')) { mod.exports = window.__stubs[path.slice(5)](); return mod.exports; }
    if (/\.css$/.test(path)) {
      const st = document.createElement('style'); st.dataset.from = path.replace(/^.*\/web\//, ''); st.textContent = grab(file(path)); document.head.appendChild(st);
      return mod.exports;
    }
    if (/\.(png|jpe?g|svg|gif|webp|woff2?)$/.test(path)) { mod.exports = { __esModule: true, default: file(path) }; return mod.exports; }
    let src = grab(file(path));
    if (/\.json$/.test(path)) { mod.exports = JSON.parse(src); return mod.exports; }
    if (/\.(tsx?|jsx|mjs)$/.test(path) || /^\s*(import|export)\s/m.test(src)) {
      src = src.replace(/import\.meta\.env/g, '({DEV:false,PROD:true,MODE:"production",BASE_URL:"/"})').replace(/import\.meta\.url/g, 'location.href');
      src = ts.transpileModule(src, { fileName: path, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true, allowJs: true } }).outputText;
    }
    new Function('require', 'module', 'exports', src + '\n//# sourceURL=' + path)((id) => load(resolve(path, id)), mod, mod.exports);
    return mod.exports;
  }
  window.__load = load;
  window.__loaded = () => cache.size;
})();
