let stream = null;
let photos = [];
let photoCount = 0;
let facingMode = 'user';
let activeFilter = 'Classic';
let thumbInterval = null;
let isShooting = false;  // 연속 촬영 진행 중 여부
let cameraOn = true;

const video = document.getElementById('video');
const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');
const stripCanvas = document.getElementById('stripCanvas');
const stripCtx = stripCanvas.getContext('2d');

// ── 빈티지 흑백 필름 필터 5종 ─────────────────────────────────────
const FILTERS = [
  {
    name: 'Classic',
    // 표준 흑백 변환 — luminance 기반 (ITU-R BT.601)
    apply: (c) => {
      const d = c.data;
      for (let i = 0; i < d.length; i += 4) {
        const g = clamp(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
        d[i] = d[i + 1] = d[i + 2] = g;
      }
    },
    getCSSSFilter: () => 'grayscale(1)'
  },
  {
    name: 'Ilford',
    // 고대비 흑백 + 미세한 grain (Ilford HP5 필름 느낌)
    apply: (c) => {
      const d = c.data;
      for (let i = 0; i < d.length; i += 4) {
        const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        // contrast 1.4 적용
        let v = clamp(contrast(g, 1.4));
        // subtle grain: ±8 랜덤 노이즈
        const grain = (Math.random() - 0.5) * 16;
        v = clamp(v + grain);
        d[i] = d[i + 1] = d[i + 2] = v;
      }
    },
    getCSSSFilter: () => 'grayscale(1) contrast(1.4)'
  },
  {
    name: 'Kodak',
    // 부드러운 흑백 + warm tone (Kodak Tri-X 느낌)
    // 약간 낮은 contrast, 따뜻한 은회색 (R 채널을 살짝 높게 유지)
    apply: (c) => {
      const d = c.data;
      for (let i = 0; i < d.length; i += 4) {
        const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        // contrast 0.9 — 살짝 낮은 대비
        const v = clamp(contrast(g, 0.9) + 6);
        // warm silver: R 채널에 살짝 warm 틴트
        d[i]     = clamp(v + 8);   // R — 따뜻한 느낌
        d[i + 1] = clamp(v + 2);   // G
        d[i + 2] = clamp(v - 4);   // B — 약간 낮춤
      }
    },
    getCSSSFilter: () => 'grayscale(1) contrast(0.9) brightness(1.05) sepia(0.12)'
  },
  {
    name: 'Expired',
    // 빛바랜 흑백 — 낮은 대비, 밝은 중간톤, 오래된 사진 느낌
    // 블랙이 진하지 않고 회색으로 뜨는 효과
    apply: (c) => {
      const d = c.data;
      for (let i = 0; i < d.length; i += 4) {
        const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        // 블랙을 40 위로 끌어올리고 contrast 압축
        const v = clamp(contrast(g, 0.7) + 40);
        d[i] = d[i + 1] = d[i + 2] = v;
      }
    },
    getCSSSFilter: () => 'grayscale(1) contrast(0.7) brightness(1.25)'
  },
  {
    name: 'Noir',
    // 깊은 그림자 대비 — film noir 느낌, 높은 contrast, crushed blacks
    apply: (c) => {
      const d = c.data;
      for (let i = 0; i < d.length; i += 4) {
        const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        // contrast 1.75 — 매우 강한 대비, 하이라이트 약간 낮춤
        const v = clamp(contrast(g, 1.75) * 0.92);
        d[i] = d[i + 1] = d[i + 2] = v;
      }
    },
    getCSSSFilter: () => 'grayscale(1) contrast(1.75) brightness(0.92)'
  },
];

function clamp(v) { return Math.max(0, Math.min(255, v)); }
function contrast(v, factor) { return (v - 128) * factor + 128; }

function applyFilter(imageData, filterName) {
  const f = FILTERS.find(f => f.name === filterName);
  if (f) f.apply(imageData);
}

function getCSSSFilter(name) {
  const f = FILTERS.find(f => f.name === name);
  return f ? f.getCSSSFilter() : '';
}

// Clock
setInterval(() => {
  const now = new Date();
  document.getElementById('hudTime').textContent = now.toTimeString().slice(0, 8);
}, 1000);

// ── 필터 썸네일 스트립 구성 ─────────────────────────────────────
function buildFilterStrip() {
  const strip = document.getElementById('filterStrip');
  strip.innerHTML = '';
  FILTERS.forEach(f => {
    const chip = document.createElement('div');
    chip.className = 'filter-chip' + (f.name === activeFilter ? ' active' : '');
    chip.dataset.filter = f.name;
    chip.onclick = () => selectFilter(f.name);

    const thumb = document.createElement('div');
    thumb.className = 'filter-thumb';

    const tc = document.createElement('canvas');
    tc.width = 40; tc.height = 56;
    tc.id = 'thumb_' + f.name;
    thumb.appendChild(tc);

    const label = document.createElement('div');
    label.className = 'filter-chip-name';
    label.textContent = f.name;

    chip.appendChild(thumb);
    chip.appendChild(label);
    strip.appendChild(chip);
  });
}

// 라이브 영상으로 썸네일 미리보기 업데이트 (3:4 비율)
function updateThumbs() {
  if (!stream || !video.videoWidth) return;
  const tw = 42, th = 56;
  const vw = video.videoWidth, vh = video.videoHeight;
  // 3:4 크롭
  const targetRatio = 3 / 4;
  const videoRatio = vw / vh;
  let sx, sy, sw, sh;
  if (videoRatio > targetRatio) {
    sh = vh; sw = Math.round(vh * targetRatio); sx = Math.round((vw - sw) / 2); sy = 0;
  } else {
    sw = vw; sh = Math.round(vw / targetRatio); sx = 0; sy = Math.round((vh - sh) / 2);
  }
  const src = document.createElement('canvas');
  src.width = tw; src.height = th;
  const sc = src.getContext('2d');
  sc.save(); sc.translate(tw, 0); sc.scale(-1, 1);
  sc.drawImage(video, sx, sy, sw, sh, 0, 0, tw, th);
  sc.restore();
  const srcData = sc.getImageData(0, 0, tw, th);

  FILTERS.forEach(f => {
    const tc = document.getElementById('thumb_' + f.name);
    if (!tc) return;
    const tctx = tc.getContext('2d');
    const id = new ImageData(new Uint8ClampedArray(srcData.data), tw, th);
    f.apply(id);
    tctx.putImageData(id, 0, 0);
  });
}

function selectFilter(name) {
  activeFilter = name;
  video.style.filter = getCSSSFilter(name);
  document.querySelectorAll('.filter-chip').forEach(c => {
    c.classList.toggle('active', c.dataset.filter === name);
  });
  document.getElementById('hudLabel').textContent = name.toUpperCase();
}

// ── 카메라 시작 ────────────────────────────────────────────────
async function startCamera() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode, width: { ideal: 720 }, height: { ideal: 960 } },
      audio: false
    });
    video.srcObject = stream;
    video.style.filter = getCSSSFilter(activeFilter);

    document.getElementById('startScreen').style.display = 'none';
    document.getElementById('shutterBtn').style.display = 'flex';
    document.getElementById('switchBtn').style.display = 'block';
    document.getElementById('camToggleBtn').style.display = 'flex';
    document.getElementById('filterStripWrap').style.display = 'block';
    document.getElementById('hudLabel').textContent = activeFilter.toUpperCase();
    document.getElementById('recDot').style.display = 'inline-block';

    buildFilterStrip();
    clearInterval(thumbInterval);
    thumbInterval = setInterval(updateThumbs, 800);
    setTimeout(updateThumbs, 400);
  } catch (e) {
    alert('카메라 접근 권한이 필요합니다.\n브라우저 설정에서 카메라 권한을 허용해 주세요.');
  }
}

// 카메라 ON / OFF 토글
function toggleCamera() {
  const btn = document.getElementById('camToggleBtn');
  const overlay = document.getElementById('camOffOverlay');
  const shutterBtn = document.getElementById('shutterBtn');
  const recDot = document.getElementById('recDot');

  if (cameraOn) {
    if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
    clearInterval(thumbInterval);
    video.srcObject = null;
    overlay.style.display = 'flex';
    btn.classList.remove('cam-on');
    btn.textContent = 'OFF';
    shutterBtn.disabled = true;
    document.getElementById('hudLabel').textContent = 'OFF';
    recDot.style.display = 'none';
    cameraOn = false;
  } else {
    overlay.style.display = 'none';
    shutterBtn.disabled = false;
    btn.classList.add('cam-on');
    btn.textContent = 'ON';
    cameraOn = true;
    startCamera();
  }
}

// 카메라 전환 (모바일 전/후면)
async function switchCamera() {
  facingMode = facingMode === 'user' ? 'environment' : 'user';
  if (stream) { stream.getTracks().forEach(t => t.stop()); }
  await startCamera();
}

// ── 단일 프레임 캡처 — 3:4 크롭 후 픽셀 필터 적용 ──────────
function captureSingleFrame() {
  const vw = video.videoWidth;
  const vh = video.videoHeight;

  // 3:4 비율로 중앙 크롭
  const targetRatio = 3 / 4;
  const videoRatio = vw / vh;
  let srcX, srcY, srcW, srcH;
  if (videoRatio > targetRatio) {
    // 영상이 더 넓음 — 좌우 크롭
    srcH = vh;
    srcW = Math.round(vh * targetRatio);
    srcX = Math.round((vw - srcW) / 2);
    srcY = 0;
  } else {
    // 영상이 더 좁음 — 상하 크롭
    srcW = vw;
    srcH = Math.round(vw / targetRatio);
    srcX = 0;
    srcY = Math.round((vh - srcH) / 2);
  }

  canvas.width = srcW;
  canvas.height = srcH;

  // 미러 반전 + 크롭 그리기
  ctx.save();
  ctx.translate(srcW, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, srcX, srcY, srcW, srcH, 0, 0, srcW, srcH);
  ctx.restore();

  // 픽셀 레벨 필터 적용
  const imageData = ctx.getImageData(0, 0, srcW, srcH);
  applyFilter(imageData, activeFilter);
  ctx.putImageData(imageData, 0, 0);

  return canvas.toDataURL('image/jpeg', 0.92);
}

// ── 플래시 효과 ──────────────────────────────────────────────
function triggerFlash() {
  const flash = document.getElementById('flash');
  flash.classList.remove('active');
  void flash.offsetWidth;
  flash.classList.add('active');
}

// ── 카운트다운 오버레이 표시/숨기기 ──────────────────────────
function showCountdown(number, label) {
  const overlay = document.getElementById('countdownOverlay');
  const numEl = document.getElementById('countdownNumber');
  const labelEl = document.getElementById('countdownLabel');

  numEl.textContent = number;
  labelEl.textContent = label;
  overlay.classList.add('visible');

  // 숫자 펄스 애니메이션 재시작
  numEl.style.animation = 'none';
  void numEl.offsetWidth;
  numEl.style.animation = 'countPulse 0.5s ease-out';
}

function hideCountdown() {
  document.getElementById('countdownOverlay').classList.remove('visible');
}

// ── HUD 촬영 진행 표시 ────────────────────────────────────────
function setHudShot(text) {
  document.getElementById('hudShot').textContent = text;
}

// ── 연속 3장 촬영 + 스트립 합성 ──────────────────────────────
async function startBurstCapture() {
  if (!stream || !cameraOn || isShooting) return;

  isShooting = true;
  const shutterBtn = document.getElementById('shutterBtn');
  shutterBtn.disabled = true;

  const capturedFrames = [];
  const SHOT_COUNT = 3;
  const INTERVAL_MS = 1500; // 장 사이 대기 시간 (ms)

  for (let shot = 1; shot <= SHOT_COUNT; shot++) {
    // HUD에 현재 촬영 순서 표시
    setHudShot(`${shot} / ${SHOT_COUNT}`);
    document.getElementById('hudLabel').textContent = `SHOT ${shot}`;

    // 촬영 전 카운트다운 (1장 이후부터)
    if (shot > 1) {
      for (let count = Math.ceil(INTERVAL_MS / 1000); count >= 1; count--) {
        showCountdown(count, `NEXT SHOT IN ${count}...`);
        await sleep(1000);
      }
      hideCountdown();
    }

    // 플래시 + 촬영
    triggerFlash();
    await sleep(50); // 플래시가 시작된 직후 캡처
    const frameDataURL = captureSingleFrame();
    capturedFrames.push(frameDataURL);
  }

  hideCountdown();
  setHudShot('');
  document.getElementById('hudLabel').textContent = 'PROCESSING...';

  // 스트립 합성
  const stripDataURL = await buildStrip(capturedFrames);

  photoCount++;
  const now = new Date();
  const timestamp = now.toLocaleString('ko-KR', {
    year: '2-digit', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  photos.push({ dataURL: stripDataURL, timestamp, id: photoCount, filter: activeFilter });
  renderGallery();
  updateUI();

  document.getElementById('hudLabel').textContent = activeFilter.toUpperCase();
  shutterBtn.disabled = false;
  isShooting = false;
}

// ── 포토 스트립 합성 ──────────────────────────────────────────
// 레이아웃:
//   [상단 헤더: "LENS" 텍스트 — 검정 배경, 흰 텍스트]
//   [사진 1]
//   [gap]
//   [사진 2]
//   [gap]
//   [사진 3]
//   [하단 푸터: 날짜/시간 — 검정 배경, 흰 텍스트]
async function buildStrip(frameDataURLs) {
  // 각 프레임 이미지를 로드
  const images = await Promise.all(frameDataURLs.map(loadImage));

  // 스트립 레이아웃 치수 계산
  const photoW = images[0].naturalWidth || images[0].width;
  const photoH = images[0].naturalHeight || images[0].height;

  const GAP = Math.round(photoW * 0.025);       // 사진 간 간격 (사진 너비의 2.5%)
  const HEADER_H = Math.round(photoW * 0.18);   // 상단 "LENS" 헤더 높이
  const FOOTER_H = Math.round(photoW * 0.14);   // 하단 날짜/시간 푸터 높이

  const stripW = photoW;
  const stripH = HEADER_H + photoH * 3 + GAP * 2 + FOOTER_H;

  stripCanvas.width = stripW;
  stripCanvas.height = stripH;

  // 전체 배경: 검정
  stripCtx.fillStyle = '#000000';
  stripCtx.fillRect(0, 0, stripW, stripH);

  // 헤더 — "LENS" 로고
  stripCtx.fillStyle = '#000000';
  stripCtx.fillRect(0, 0, stripW, HEADER_H);

  const logoFontSize = Math.round(HEADER_H * 0.52);
  stripCtx.fillStyle = '#ffffff';
  stripCtx.font = `700 ${logoFontSize}px "Playfair Display", serif`;
  stripCtx.textAlign = 'center';
  stripCtx.textBaseline = 'middle';
  // 필터 이름을 부제목으로 함께 표시
  stripCtx.fillText('LENS', stripW / 2, HEADER_H * 0.45);

  const subFontSize = Math.round(HEADER_H * 0.2);
  stripCtx.font = `400 ${subFontSize}px "Space Mono", monospace`;
  stripCtx.fillStyle = 'rgba(255,255,255,0.55)';
  const filterLabel = activeFilter.toUpperCase();
  stripCtx.fillText(filterLabel, stripW / 2, HEADER_H * 0.78);

  // 사진 3장 세로 배치
  images.forEach((img, idx) => {
    const y = HEADER_H + idx * (photoH + GAP);
    stripCtx.drawImage(img, 0, y, photoW, photoH);
  });

  // 푸터 — 날짜/시간
  const footerY = HEADER_H + photoH * 3 + GAP * 2;
  stripCtx.fillStyle = '#000000';
  stripCtx.fillRect(0, footerY, stripW, FOOTER_H);

  const now = new Date();
  const dateStr = now.toLocaleDateString('ko-KR', {
    year: 'numeric', month: '2-digit', day: '2-digit'
  });
  const timeStr = now.toLocaleTimeString('ko-KR', {
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });

  const dateFontSize = Math.round(FOOTER_H * 0.3);
  stripCtx.font = `400 ${dateFontSize}px "Space Mono", monospace`;
  stripCtx.fillStyle = 'rgba(255,255,255,0.8)';
  stripCtx.textAlign = 'center';
  stripCtx.textBaseline = 'middle';
  stripCtx.fillText(dateStr, stripW / 2, footerY + FOOTER_H * 0.35);

  const timeFontSize = Math.round(FOOTER_H * 0.24);
  stripCtx.font = `400 ${timeFontSize}px "Space Mono", monospace`;
  stripCtx.fillStyle = 'rgba(255,255,255,0.5)';
  stripCtx.fillText(timeStr, stripW / 2, footerY + FOOTER_H * 0.7);

  return stripCanvas.toDataURL('image/jpeg', 0.92);
}

// 이미지 로드 헬퍼
function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

// 비동기 대기 헬퍼
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ── 갤러리 렌더링 ──────────────────────────────────────────────
function renderGallery() {
  const gallery = document.getElementById('gallery');
  document.getElementById('emptyMsg').style.display = 'none';
  gallery.querySelectorAll('.photo-card').forEach(c => c.remove());

  photos.forEach((p, i) => {
    const card = document.createElement('div');
    card.className = 'photo-card';
    card.dataset.id = p.id;
    card.innerHTML = `
      <span class="photo-index">#${String(i + 1).padStart(2, '0')}</span>
      <img src="${p.dataURL}" alt="strip ${i + 1}" />
      <div class="photo-card-overlay">
        <div class="photo-card-time">${p.filter} · ${p.timestamp}</div>
        <div class="photo-card-actions">
          <button class="card-btn card-btn-dl" onclick="downloadSingle(${p.id})">저장</button>
          <button class="card-btn card-btn-del" onclick="deletePhoto(${p.id})">삭제</button>
        </div>
      </div>
    `;
    gallery.appendChild(card);
  });
}

function updateUI() {
  const n = photos.length;
  document.getElementById('photoCount').textContent = `${n} STRIP${n !== 1 ? 'S' : ''}`;
  document.getElementById('counterBadge').textContent = n > 0 ? `${n}장 촬영됨` : '';
  document.getElementById('saveCount').textContent = n;
  document.getElementById('saveAllBtn').disabled = n === 0;
}

function downloadSingle(id) {
  const photo = photos.find(p => p.id === id);
  if (!photo) return;
  const a = document.createElement('a');
  a.href = photo.dataURL;
  a.download = `lens_strip_${String(id).padStart(2, '0')}.jpg`;
  a.click();
}

function deletePhoto(id) {
  photos = photos.filter(p => p.id !== id);
  renderGallery();
  updateUI();
  if (photos.length === 0) document.getElementById('emptyMsg').style.display = 'flex';
}

function saveAll() {
  photos.forEach((p, i) => {
    setTimeout(() => {
      const a = document.createElement('a');
      a.href = p.dataURL;
      a.download = `lens_strip_${String(i + 1).padStart(2, '0')}.jpg`;
      a.click();
    }, i * 400);
  });
}

// 스페이스바로 촬영
document.addEventListener('keydown', e => {
  if (e.code === 'Space' && stream && cameraOn && !isShooting) {
    e.preventDefault();
    startBurstCapture();
  }
});
