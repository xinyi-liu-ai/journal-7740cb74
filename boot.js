/* ============ 线上加密版的开门程序 ============
   手账的文字（journal.js）、照片、视频都加密放在 data/ 里，输对密码才能解开；GitHub 上只看得到乱码。
   tools/deploy.cjs 会把它复制到 dist/boot.js，并在页面里写好 window.BOOT = { salt, iter, len, hint }。 */
(function () {
  const B = window.BOOT;
  const te = new TextDecoder();
  const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  let key = null;

  async function deriveKey(pw) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", salt: b64(B.salt), iterations: B.iter, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  }
  async function dec(buf) {
    const u = new Uint8Array(buf);
    return crypto.subtle.decrypt({ name: "AES-GCM", iv: u.slice(0, 12) }, key, u.slice(12));
  }
  // 每次更新盐都会换；GitHub Pages 让浏览器缓存 10 分钟，所以一律先跟服务器核对，别拿到上一版的旧文件
  const get = (id) => fetch("data/" + id + ".bin", { cache: "no-cache" }).then((r) => { if (!r.ok) throw new Error("net " + id); return r.arrayBuffer(); });
  // 页面本身也可能是缓存里的旧版（盐对不上），这时去服务器拿最新的 BOOT 参数
  async function freshBoot() {
    try {
      const html = await (await fetch(location.pathname + "?b=" + Date.now(), { cache: "no-store" })).text();
      const m = html.match(/window\.BOOT = (\{.*?\});/); if (!m) return false;
      const nb = JSON.parse(m[1]); if (nb.salt === B.salt) return false;
      Object.assign(B, nb); return true;
    } catch (e) { return false; }
  }
  function runScript(text) {
    return new Promise((res, rej) => { const s = document.createElement("script"); s.src = URL.createObjectURL(new Blob([text], { type: "text/javascript" })); s.onload = res; s.onerror = rej; document.body.append(s); });
  }
  const typeOf = (p) => /\.mp4$/i.test(p) ? "video/mp4" : /\.png$/i.test(p) ? "image/png" : "image/jpeg";

  /* ---------- 锁屏 ---------- */
  const css = document.createElement("style");
  css.textContent = `
  .jl-lock { position: fixed; inset: 0; z-index: 9999; display: grid; place-items: center; background: #f3ebdd; transition: opacity .8s; }
  .jl-lock.gone { opacity: 0; pointer-events: none; }
  .jl-in { width: min(320px, 86vw); text-align: center; color: #5b4636; font-family: "Body", serif; }
  .jl-en { font-family: "En", cursive; font-size: 22px; color: #7a9a7e; }
  .jl-in h1 { font-family: "Cute", sans-serif; font-weight: 400; font-size: 32px; margin: 4px 0 6px; color: #4f6b55; }
  .jl-in p { margin: 0 0 18px; font-size: 14px; color: #8a7461; }
  .jl-slots { display: flex; gap: 14px; justify-content: center; margin-bottom: 22px; }
  .jl-slots i { width: 22px; height: 4px; border-radius: 2px; background: #d9ccb8; transition: background .2s; }
  .jl-slots i.on { background: #6f9476; }
  .jl-pad { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
  .jl-pad button { height: 56px; border-radius: 16px; border: 1px solid #e2d6c3; background: #fffaf1; font: 22px "Body", serif; color: #5b4636; box-shadow: 0 2px 0 #e2d6c3; }
  .jl-pad button:active { transform: translateY(2px); box-shadow: none; }
  .jl-pad button.ghost { background: transparent; border-color: transparent; box-shadow: none; font-size: 20px; }
  .jl-msg { min-height: 20px; margin-top: 16px !important; font-size: 13px !important; }
  .jl-shake { animation: jlshake .4s; }
  @keyframes jlshake { 20%, 60% { transform: translateX(-8px); } 40%, 80% { transform: translateX(8px); } }`;
  document.head.append(css);
  const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "⌫"];
  const lock = document.createElement("div");
  lock.className = "jl-lock";
  lock.innerHTML = `<div class="jl-in"><div class="jl-en">our little journal</div><h1>我们的小手账</h1><p>${B.hint}</p>
    <div class="jl-slots">${"<i></i>".repeat(B.len)}</div>
    <div class="jl-pad">${keys.map((k) => k === "" ? "<span></span>" : `<button type="button" class="${k === "⌫" ? "ghost" : ""}" data-k="${k}">${k}</button>`).join("")}</div>
    <p class="jl-msg"></p></div>`;
  document.body.append(lock);
  const slots = [...lock.querySelectorAll(".jl-slots i")], inner = lock.querySelector(".jl-in"), msg = lock.querySelector(".jl-msg");
  let val = "", busy = false;
  const paint = () => slots.forEach((d, i) => d.classList.toggle("on", i < val.length));
  function press(k) {
    if (busy) return;
    if (k === "⌫") val = val.slice(0, -1); else if (val.length < B.len) val += k;
    paint();
    if (val.length === B.len) { busy = true; tryOpen(val); }
  }
  lock.querySelector(".jl-pad").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) press(b.dataset.k); });
  addEventListener("keydown", (e) => { if (!lock.isConnected) return; if (/^\d$/.test(e.key)) press(e.key); else if (e.key === "Backspace") press("⌫"); });

  async function tryOpen(pw) {
    msg.textContent = "正在打开…";
    try {
      key = await deriveKey(pw);
      let manifest;
      try { manifest = JSON.parse(te.decode(await dec(await get("manifest")))); }
      catch (e) { if (!(await freshBoot())) throw e; key = await deriveKey(pw); manifest = JSON.parse(te.decode(await dec(await get("manifest")))); }
      const F = manifest.files;
      const media = (window.XMEDIA = {});
      const toBlob = async (p) => { media[p] = URL.createObjectURL(new Blob([await dec(await get(F[p]))], { type: typeOf(p) })); };
      const pics = Object.keys(F).filter((p) => /^media\/.*\.(jpg|png)$/i.test(p));
      const vids = Object.keys(F).filter((p) => /\.mp4$/i.test(p));
      const jsP = get(F["journal.js"]).then(dec);
      let n = 0;
      // 照片并发取，6 个一组，别把手机网络挤爆
      for (let i = 0; i < pics.length; i += 6) {
        await Promise.all(pics.slice(i, i + 6).map((p) => toBlob(p).catch(() => {}).then(() => { msg.textContent = `正在取照片… ${++n} / ${pics.length}`; })));
      }
      await runScript(te.decode(await jsP));
      try { sessionStorage.setItem("jl-pw", pw); } catch (e) {}
      lock.classList.add("gone"); setTimeout(() => lock.remove(), 900);
      // 视频比较大，进去以后在后台慢慢解开；解开一个就换上去
      for (const p of vids) {
        await toBlob(p).catch(() => {});
        document.querySelectorAll(`video[data-p="${p}"]`).forEach((v) => { v.src = media[p]; if (v.closest(".playing")) v.play().catch(() => {}); });
      }
    } catch (err) {
      key = null; msg.textContent = "";
      if (/^Error: net/.test(String(err))) msg.textContent = "网络不太好，再输一次试试";
      inner.classList.remove("jl-shake"); void inner.offsetWidth; inner.classList.add("jl-shake");
      if (navigator.vibrate) navigator.vibrate(120);
      setTimeout(() => { val = ""; paint(); busy = false; }, 420);
    }
  }
  // 同一个标签页里刷新不用再输
  try { const saved = sessionStorage.getItem("jl-pw"); if (saved && saved.length === B.len) { val = saved; paint(); busy = true; tryOpen(saved); } } catch (e) {}
})();
