(() => {
  // Tüm resim 1600x900 (16:9 yatay). Ortadan dikey bölünür: her oyuncu 800x900'lük bir yarı çizer.
  // STRIP: sol yarının sağ kenarından sağdaki oyuncuya gösterilen şeridin genişliği.
  const W = 800, H = 900, STRIP = 60;
  const COLORS = ["#1f1d2b", "#ffffff", "#ff5a36", "#ffb703", "#3fbf5f", "#2f6bff", "#9b5de5", "#ff8fab", "#8d5524", "#9aa0a6"];

  // Sitenin açıldığı klasör: kendi sunucumuzda "/", GitHub Pages'te "/depo-adi/"
  const BASE = location.pathname.replace(/[^/]*$/, "");
  // Adres çubuğunda kullanılan sayfa adresi. Dosya çift tıklanıp açıldığında (file://) klasör değil dosyanın kendisi.
  const PAGE = location.protocol === "file:" ? location.pathname : BASE;
  // Bazı tarayıcılar file:// sayfalarında adres değiştirmeye izin vermez; o zaman sessizce geç.
  const go = (method, url) => { try { history[method](null, "", url); } catch (_) { /* yoksay */ } };
  const OFFLINE = "Sunucuya ulaşılamadı. Bu sürüm sadece arayüz önizlemesi: çizebilirsin ama kaydetme, eşleşme ve galeri için sunucu gerekiyor.";
  const LOCAL_THEMES = ["uzaylı aşçı", "dans eden ağaç", "süper kahraman kedi", "robot dinozor", "korkak ejderha",
    "tatildeki hayalet", "uçan balık", "büyücü penguen", "dedektif köpek", "gitar çalan ahtapot", "korsan tavuk"];
  const localTheme = () => ({ theme: LOCAL_THEMES[Math.floor(Math.random() * LOCAL_THEMES.length)] });

  const $ = (id) => document.getElementById(id);
  const views = ["home", "draw", "wait", "reveal", "error"];

  // Oyuncu kimliği (hesap yok, sadece tarayıcıda saklanır)
  let player = localStorage.getItem("yy_player");
  if (!player) {
    player = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => (b % 36).toString(36)).join("");
    localStorage.setItem("yy_player", player);
  }
  const myRooms = new Set(JSON.parse(localStorage.getItem("yy_rooms") || "[]"));
  const rememberRoom = (id) => { myRooms.add(id); localStorage.setItem("yy_rooms", JSON.stringify([...myRooms].slice(-50))); };

  let pollTimer = null;
  let current = null; // { mode: 'top'|'bottom', roomId, theme }

  function show(name) {
    views.forEach((v) => ($("view-" + v).hidden = v !== name));
    clearTimeout(pollTimer);
    window.scrollTo(0, 0);
  }

  function toast(msg) {
    const t = $("toast");
    t.textContent = msg; t.hidden = false;
    clearTimeout(t._h); t._h = setTimeout(() => (t.hidden = true), 2200);
  }

  async function api(path, body) {
    let res;
    try {
      res = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
    } catch (_) { throw new Error(OFFLINE); }
    const data = await res.json().catch(() => null);
    if (!data) throw new Error(OFFLINE); // JSON gelmediyse arkada sunucu yok (ör. GitHub Pages)
    if (!res.ok) throw new Error(data.error || "Bir şeyler ters gitti.");
    return data;
  }

  function loadImage(src) {
    return new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = fail; i.src = src; });
  }

  // ---------------- Çizim tuvali ----------------
  const canvas = $("canvas");
  const ctx = canvas.getContext("2d");
  const paper = $("paper"), cursorEl = $("brush-cursor");
  let color = COLORS[0], size = 8, tool = "brush", dirty = false;
  let drawing = false, last = null, lastMid = null, lastWidth = size;
  const undoStack = [], redoStack = [];
  const MAX_HISTORY = 40;

  function resetCanvas() {
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H);
    undoStack.length = 0; redoStack.length = 0; dirty = false;
    updateHistoryButtons();
  }
  // Her yeni işlemden önce çağrılır: mevcut hali geri alma listesine koyar
  function commit() {
    undoStack.push(ctx.getImageData(0, 0, W, H));
    if (undoStack.length > MAX_HISTORY) undoStack.shift();
    redoStack.length = 0;
    dirty = true;
    updateHistoryButtons();
  }
  function undo() {
    const s = undoStack.pop(); if (!s) return;
    redoStack.push(ctx.getImageData(0, 0, W, H));
    ctx.putImageData(s, 0, 0); updateHistoryButtons();
  }
  function redo() {
    const s = redoStack.pop(); if (!s) return;
    undoStack.push(ctx.getImageData(0, 0, W, H));
    ctx.putImageData(s, 0, 0); updateHistoryButtons();
  }
  function updateHistoryButtons() {
    $("tool-undo").disabled = !undoStack.length;
    $("tool-redo").disabled = !redoStack.length;
  }

  function point(e) {
    const r = canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (W / r.width), y: (e.clientY - r.top) * (H / r.height) };
  }
  // Kalem basıncını destekle (fare/parmakta pressure sabit 0.5 gelir)
  function widthFor(e) {
    const base = tool === "eraser" ? size * 2 : size;
    if (e.pointerType !== "pen" || !e.pressure) return base;
    return Math.max(1, base * (0.35 + e.pressure * 1.1));
  }
  function setStrokeStyle() {
    ctx.strokeStyle = ctx.fillStyle = tool === "eraser" ? "#fff" : color;
    ctx.lineCap = "round"; ctx.lineJoin = "round";
  }
  function dot(p, w) { ctx.beginPath(); ctx.arc(p.x, p.y, w / 2, 0, Math.PI * 2); ctx.fill(); }

  // Noktaların orta noktaları arasında eğri çizerek köşeli çizgileri yumuşatır
  function curveTo(p, w) {
    const mid = { x: (last.x + p.x) / 2, y: (last.y + p.y) / 2 };
    ctx.lineWidth = (lastWidth + w) / 2;
    ctx.beginPath();
    ctx.moveTo(lastMid.x, lastMid.y);
    ctx.quadraticCurveTo(last.x, last.y, mid.x, mid.y);
    ctx.stroke();
    lastMid = mid; last = p; lastWidth = w;
  }

  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const p = point(e);
    if (tool === "fill") { commit(); floodFill(Math.floor(p.x), Math.floor(p.y), color); return; }
    canvas.setPointerCapture(e.pointerId);
    commit(); setStrokeStyle();
    drawing = true; last = lastMid = p; lastWidth = widthFor(e);
    dot(p, lastWidth);
  });
  canvas.addEventListener("pointermove", (e) => {
    moveCursor(e);
    if (!drawing) return;
    const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of events) {
      const p = point(ev);
      if (Math.hypot(p.x - last.x, p.y - last.y) < 1.5) continue; // titremeyi yok say
      curveTo(p, widthFor(ev));
    }
  });
  const end = () => {
    if (drawing && last) { // son parçayı tamamla
      ctx.lineWidth = lastWidth;
      ctx.beginPath(); ctx.moveTo(lastMid.x, lastMid.y); ctx.lineTo(last.x, last.y); ctx.stroke();
    }
    drawing = false; last = lastMid = null;
  };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);

  // Fırça boyutunu gösteren imleç
  function moveCursor(e) {
    if (e.pointerType === "touch" || tool === "fill") { cursorEl.hidden = true; return; }
    const pr = paper.getBoundingClientRect(), cr = canvas.getBoundingClientRect();
    const d = (tool === "eraser" ? size * 2 : size) * (cr.width / W);
    cursorEl.hidden = false;
    cursorEl.style.width = cursorEl.style.height = d + "px";
    cursorEl.style.transform = `translate(${e.clientX - pr.left - d / 2}px, ${e.clientY - pr.top - d / 2}px)`;
  }
  canvas.addEventListener("pointerleave", () => (cursorEl.hidden = true));

  // Kova: tıklanan bölgeyi aynı renkteki komşu piksellerle birlikte boyar
  function floodFill(x0, y0, hex) {
    if (x0 < 0 || y0 < 0 || x0 >= W || y0 >= H) return;
    const img = ctx.getImageData(0, 0, W, H), d = img.data;
    const fr = parseInt(hex.slice(1, 3), 16), fg = parseInt(hex.slice(3, 5), 16), fb = parseInt(hex.slice(5, 7), 16);
    const i0 = (y0 * W + x0) * 4;
    const tr = d[i0], tg = d[i0 + 1], tb = d[i0 + 2];
    if (Math.abs(tr - fr) + Math.abs(tg - fg) + Math.abs(tb - fb) < 6) { undoStack.pop(); return; }
    const TOL = 60; // kenar yumuşatmasından kalan açık pikselleri de yakala
    const match = (i) => Math.abs(d[i] - tr) + Math.abs(d[i + 1] - tg) + Math.abs(d[i + 2] - tb) <= TOL;
    const filled = new Uint8Array(W * H);
    const stack = [[x0, y0]];
    while (stack.length) {
      let [x, y] = stack.pop();
      while (x >= 0 && !filled[y * W + x] && match((y * W + x) * 4)) x--;
      x++;
      let up = false, down = false;
      while (x < W && !filled[y * W + x] && match((y * W + x) * 4)) {
        filled[y * W + x] = 1;
        if (y > 0) {
          const m = !filled[(y - 1) * W + x] && match(((y - 1) * W + x) * 4);
          if (m && !up) stack.push([x, y - 1]); up = m;
        }
        if (y < H - 1) {
          const m = !filled[(y + 1) * W + x] && match(((y + 1) * W + x) * 4);
          if (m && !down) stack.push([x, y + 1]); down = m;
        }
        x++;
      }
    }
    // Bir piksel genişlet: çizgi kenarlarında beyaz hale kalmasın
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const k = y * W + x;
      const paint = filled[k] || (x > 0 && filled[k - 1] === 1) || (x < W - 1 && filled[k + 1] === 1) ||
        (y > 0 && filled[k - W] === 1) || (y < H - 1 && filled[k + W] === 1);
      if (paint) { const i = k * 4; d[i] = fr; d[i + 1] = fg; d[i + 2] = fb; d[i + 3] = 255; }
    }
    ctx.putImageData(img, 0, 0);
  }

  // ---------------- Araç çubuğu ----------------
  function setTool(t) {
    tool = t;
    document.querySelectorAll("[data-tool]").forEach((b) => b.classList.toggle("active", b.dataset.tool === t));
    canvas.style.cursor = t === "fill" ? "cell" : "none";
    if (t === "fill") cursorEl.hidden = true;
  }
  document.querySelectorAll("[data-tool]").forEach((b) => (b.onclick = () => setTool(b.dataset.tool)));

  function setColor(c, el) {
    color = c;
    if (tool === "eraser") setTool("brush");
    document.querySelectorAll(".swatch").forEach((s) => s.classList.toggle("active", s === el));
    $("size-preview").firstElementChild.style.background = c;
  }
  COLORS.forEach((c, i) => {
    const b = document.createElement("button");
    b.className = "swatch" + (i === 0 ? " active" : "");
    b.style.background = c; b.title = c;
    b.onclick = () => setColor(c, b);
    $("colors").appendChild(b);
  });
  const custom = $("color-custom"), customWrap = custom.parentElement;
  $("colors").appendChild(customWrap);
  custom.addEventListener("input", () => {
    customWrap.style.background = custom.value;
    customWrap.classList.add("picked");
    setColor(custom.value, customWrap);
  });

  function setSize(s) {
    size = Math.max(2, Math.min(60, s));
    $("size").value = size; $("size-label").textContent = size;
    const p = $("size-preview").firstElementChild;
    p.style.width = p.style.height = Math.max(3, Math.min(30, size * 0.6)) + "px";
  }
  $("size").addEventListener("input", (e) => setSize(+e.target.value));
  setSize(size);
  setTool("brush");

  $("tool-undo").onclick = undo;
  $("tool-redo").onclick = redo;
  $("tool-clear").onclick = () => { commit(); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H); };

  document.addEventListener("keydown", (e) => {
    if ($("view-draw").hidden || e.target.matches("input:not([type=range])")) return;
    const k = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (k === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (k === "y" || (k === "z" && e.shiftKey)) { e.preventDefault(); redo(); }
      return;
    }
    if (k === "b") setTool("brush");
    else if (k === "g") setTool("fill");
    else if (k === "e") setTool("eraser");
    else if (k === "[") setSize(size - (size > 10 ? 4 : 1));
    else if (k === "]") setSize(size + (size >= 10 ? 4 : 1));
  });

  // ---------------- Akışlar ----------------
  async function startTop() {
    const { theme } = await api(BASE + "api/theme").catch(localTheme);
    current = { mode: "top", theme };
    $("draw-role").textContent = "Sol yarı"; $("draw-role").className = "role";
    $("draw-theme").textContent = theme;
    $("draw-hint").textContent = "Resmin sol yarısını çiz. Sağdaki mavi kesikli alana taşan çizgiler diğer oyuncuya gösterilir, o da oradan devam eder.";
    $("strip-above").hidden = true; $("edge-guide").hidden = false; $("paper").classList.remove("with-strip");
    $("btn-reroll").hidden = false; $("public-wrap").hidden = false;
    $("draw-error").textContent = "";
    resetCanvas();
    show("draw");
    go("replaceState", PAGE);
  }

  async function startBottom(room) {
    current = { mode: "bottom", roomId: room.id, theme: room.theme };
    $("draw-role").textContent = "Sağ yarı"; $("draw-role").className = "role bottom";
    $("draw-theme").textContent = room.theme;
    $("draw-hint").textContent = "Biri bu resmin sol yarısını çizdi. Sadece en sağ kenarını görüyorsun. Çizgileri oradan devam ettir ve sağ yarıyı tamamla.";
    $("strip-above").src = room.strip; $("strip-above").hidden = false; $("edge-guide").hidden = true; $("paper").classList.add("with-strip");
    $("btn-reroll").hidden = true; $("public-wrap").hidden = true;
    $("draw-error").textContent = "";
    resetCanvas();
    show("draw");
  }

  $("btn-reroll").onclick = async () => {
    const { theme } = await api(BASE + "api/theme").catch(localTheme);
    current.theme = theme; $("draw-theme").textContent = theme;
  };

  $("btn-submit").onclick = async () => {
    if (!dirty) { $("draw-error").textContent = "Önce bir şeyler çiz!"; return; }
    const btn = $("btn-submit"); btn.disabled = true; $("draw-error").textContent = "";
    try {
      const image = canvas.toDataURL("image/png");
      if (current.mode === "top") {
        // Sol yarının en sağdaki STRIP piksellik dikey şeridi
        const s = document.createElement("canvas"); s.width = STRIP; s.height = H;
        s.getContext("2d").drawImage(canvas, W - STRIP, 0, STRIP, H, 0, 0, STRIP, H);
        const { id } = await api(BASE + "api/rooms", { top: image, strip: s.toDataURL("image/png"), theme: current.theme, player, public: $("chk-public").checked });
        rememberRoom(id);
        go("pushState", PAGE + "?r=" + id);
        showWait(id, $("chk-public").checked);
      } else {
        const room = await api(`/api/rooms/${current.roomId}/bottom`, { bottom: image, player });
        go("replaceState", PAGE + "?r=" + room.id);
        showReveal(room, true);
      }
    } catch (err) {
      $("draw-error").textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  };

  function showWait(id, isPublic) {
    const link = location.origin + PAGE + "?r=" + id;
    $("share-link").value = link;
    $("wait-public").textContent = isPublic === false ? "" : "Arkadaşın gelmezse ana sayfadaki “Birinin resmini tamamla” butonuna basan rastgele biri de tamamlayabilir.";
    $("btn-share").hidden = !navigator.share;
    show("wait");
    const poll = async () => {
      try {
        const room = await api(BASE + "api/rooms/" + id);
        if (room.status === "done") return showReveal(room, true);
      } catch (_) { /* geçici hata, tekrar dene */ }
      pollTimer = setTimeout(poll, 3000);
    };
    pollTimer = setTimeout(poll, 3000);
  }
  $("btn-copy").onclick = async () => {
    const input = $("share-link");
    try { await navigator.clipboard.writeText(input.value); } catch (_) { input.select(); document.execCommand("copy"); }
    toast("Link kopyalandı");
  };
  $("btn-share").onclick = () => navigator.share({ title: "Yarım Yarım", text: "Bu resmin diğer yarısını sen çiz!", url: $("share-link").value }).catch(() => {});

  let revealRoom = null;
  function showReveal(room, animate) {
    revealRoom = room;
    $("reveal-theme").textContent = room.theme;
    $("reveal-top").src = room.top; $("reveal-bottom").src = room.bottom;
    $("reveal-msg").textContent = "";
    const box = $("reveal");
    box.className = "reveal " + (room.layout === "v" ? "v" : "h");
    void box.offsetWidth;
    if (animate) box.classList.add("animate");
    show("reveal");
  }
  async function composite(room) {
    const [a, b] = await Promise.all([loadImage(room.top), loadImage(room.bottom)]);
    const c = document.createElement("canvas");
    const g = c.getContext("2d");
    if (room.layout === "v") { // yan yana: sol + sağ
      c.width = a.naturalWidth + b.naturalWidth; c.height = a.naturalHeight;
      g.drawImage(a, 0, 0); g.drawImage(b, a.naturalWidth, 0);
    } else {                   // eski düzen: üst + alt
      c.width = a.naturalWidth; c.height = a.naturalHeight + b.naturalHeight;
      g.drawImage(a, 0, 0); g.drawImage(b, 0, a.naturalHeight);
    }
    return c;
  }
  $("btn-download").onclick = async () => {
    const c = await composite(revealRoom);
    const a = document.createElement("a");
    a.href = c.toDataURL("image/png"); a.download = `yarim-yarim-${revealRoom.id}.png`; a.click();
  };
  $("btn-share-result").onclick = async () => {
    const url = location.origin + PAGE + "?r=" + revealRoom.id;
    try {
      const c = await composite(revealRoom);
      const blob = await new Promise((r) => c.toBlob(r, "image/png"));
      const file = new File([blob], "yarim-yarim.png", { type: "image/png" });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        return await navigator.share({ files: [file], title: "Yarım Yarım", text: `Konu: ${revealRoom.theme}`, url });
      }
      if (navigator.share) return await navigator.share({ title: "Yarım Yarım", url });
    } catch (e) { if (e.name === "AbortError") return; }
    try { await navigator.clipboard.writeText(url); toast("Link kopyalandı"); } catch (_) { prompt("Link:", url); }
  };
  $("btn-again").onclick = () => startTop();
  $("btn-report").onclick = async () => {
    if (!confirm("Bu resmi uygunsuz olarak bildirmek istiyor musun?")) return;
    await api(`/api/rooms/${revealRoom.id}/report`, { player }).catch(() => {});
    $("reveal-msg").textContent = "Bildirimin için teşekkürler. İnceleyeceğiz.";
  };

  // Rastgele eşleşme
  $("btn-new").onclick = () => startTop();
  $("btn-random").onclick = async () => {
    $("random-msg").textContent = "";
    try {
      const { id } = await api(BASE + "api/random?player=" + player);
      if (!id) { $("random-msg").textContent = "Şu an bekleyen resim yok. Sen bir tane başlat, başkası tamamlasın!"; return; }
      go("pushState", PAGE + "?r=" + id);
      route();
    } catch (err) { $("random-msg").textContent = err.message; }
  };

  // Galeri
  async function loadGallery() {
    const el = $("gallery");
    try {
      const { items } = await api(BASE + "api/gallery");
      if (!items.length) { el.innerHTML = '<p class="hint">Henüz tamamlanan resim yok. İlk sen ol!</p>'; return; }
      el.innerHTML = "";
      for (const room of items) {
        const a = document.createElement("a");
        a.href = PAGE + "?r=" + room.id;
        a.onclick = (e) => { e.preventDefault(); go("pushState", a.href); showReveal(room, true); };
        const c = await composite(room).catch(() => null);
        if (!c) continue;
        // Tüm küçük resimler aynı 16:9 çerçeveye sığdırılır (eski dikey resimler ortalanır)
        const thumb = document.createElement("canvas"); thumb.width = 320; thumb.height = 180;
        const tg = thumb.getContext("2d");
        tg.fillStyle = "#fff"; tg.fillRect(0, 0, 320, 180);
        const k = Math.min(320 / c.width, 180 / c.height);
        tg.drawImage(c, (320 - c.width * k) / 2, (180 - c.height * k) / 2, c.width * k, c.height * k);
        a.appendChild(thumb);
        const label = document.createElement("span"); label.textContent = room.theme;
        a.appendChild(label);
        el.appendChild(a);
      }
    } catch (err) { el.innerHTML = ""; const p = document.createElement("p"); p.className = "hint"; p.textContent = err.message === OFFLINE ? "Galeri bu önizlemede kapalı." : "Galeri yüklenemedi."; el.appendChild(p); }
  }

  // Yönlendirme
  async function route() {
    const id = new URLSearchParams(location.search).get("r");
    if (!id) {
      show("home"); loadGallery();
      if (location.hash === "#galeri") setTimeout(() => $("galeri").scrollIntoView(), 50);
      return;
    }
    try {
      const room = await api(BASE + "api/rooms/" + encodeURIComponent(id));
      if (room.status === "done") return showReveal(room, false);
      if (myRooms.has(room.id)) return showWait(room.id);
      if (room.layout !== "v") throw new Error("Bu oyun sitenin eski sürümünde başlatılmış, artık tamamlanamıyor. Yeni bir resim başlatabilirsin.");
      return startBottom(room);
    } catch (err) {
      $("error-text").textContent = err.message;
      show("error");
    }
  }
  document.querySelectorAll("[data-nav]").forEach((el) => el.addEventListener("click", (e) => {
    e.preventDefault();
    go("pushState", el.dataset.nav === "gallery" ? PAGE + "#galeri" : PAGE);
    route();
  }));
  window.addEventListener("popstate", route);
  route();
})();
