// The Digital Confessional Booth — Client Logic v2

// ==========================================
// Sound Synthesis Engine (Web Audio API)
// ==========================================
class SoundEngine {
  constructor() {
    this.ctx = null;
    this.drone = null;
    this.droneGain = null;
    this._initialized = false;
  }

  init() {
    if (this._initialized) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this._startDrone();
    this._initialized = true;
  }

  _startDrone() {
    if (!this.ctx) return;
    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    this.droneGain = this.ctx.createGain();

    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(55, this.ctx.currentTime);
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(55.5, this.ctx.currentTime);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(100, this.ctx.currentTime);
    this.droneGain.gain.setValueAtTime(0.07, this.ctx.currentTime);

    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(this.droneGain);
    this.droneGain.connect(this.ctx.destination);

    osc1.start();
    osc2.start();
    this.drone = { osc1, osc2, filter };
  }

  setDroneIntensity(active) {
    if (!this.droneGain || !this.ctx) return;
    const target = active ? 0.12 : 0.06;
    this.droneGain.gain.setTargetAtTime(target, this.ctx.currentTime, 1.5);
  }

  _shortTone(freq, endFreq, dur, vol) {
    if (!this.ctx) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, this.ctx.currentTime);
    if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, this.ctx.currentTime + dur);
    gain.gain.setValueAtTime(vol, this.ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + dur);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start();
    osc.stop(this.ctx.currentTime + dur + 0.01);
  }

  playClick()         { this._shortTone(600, 100, 0.04, 0.04); }
  playTypewriterKey() { this._shortTone(900 + (Math.random() * 400 - 200), 150, 0.02, 0.02); }

  playUnlock() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    [[440, 0], [554.37, 0.08]].forEach(([f, d]) => {
      const osc = this.ctx.createOscillator();
      const g   = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, now + d);
      g.gain.setValueAtTime(0.03, now + d);
      g.gain.exponentialRampToValueAtTime(0.001, now + d + 0.25);
      osc.connect(g); g.connect(this.ctx.destination);
      osc.start(now + d); osc.stop(now + d + 0.3);
    });
  }

  playThud() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const flt = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(120, now);
    osc.frequency.exponentialRampToValueAtTime(25, now + 1.4);
    flt.type = 'lowpass';
    flt.frequency.setValueAtTime(130, now);
    gain.gain.setValueAtTime(0.5, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 1.8);
    osc.connect(flt); flt.connect(gain); gain.connect(this.ctx.destination);
    osc.start(now); osc.stop(now + 1.9);

    // noise burst
    const bufSize = this.ctx.sampleRate * 0.5;
    const buf = this.ctx.createBuffer(1, bufSize, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < bufSize; i++) data[i] = Math.random() * 2 - 1;
    const ns = this.ctx.createBufferSource();
    ns.buffer = buf;
    const nf = this.ctx.createBiquadFilter();
    nf.type = 'bandpass';
    nf.frequency.setValueAtTime(150, now);
    nf.frequency.exponentialRampToValueAtTime(600, now + 0.5);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.06, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.5);
    ns.connect(nf); nf.connect(ng); ng.connect(this.ctx.destination);
    ns.start(now); ns.stop(now + 0.6);
  }
}

const sound = new SoundEngine();

// ==========================================
// Canvas Animations
// ==========================================
const waveCanvas = document.getElementById('canvas-waveform');
const partCanvas = document.getElementById('canvas-particles');
const wCtx = waveCanvas.getContext('2d');
const pCtx = partCanvas.getContext('2d');

let particles = [];
let waveTime  = 0;
let isWriting = false;

function resizeCanvases() {
  waveCanvas.width  = window.innerWidth;
  waveCanvas.height = window.innerHeight;
  partCanvas.width  = window.innerWidth;
  partCanvas.height = window.innerHeight;
}
window.addEventListener('resize', resizeCanvases);
resizeCanvases();

function triggerDissolve(element) {
  const rect = element.getBoundingClientRect();
  for (let i = 0; i < 100; i++) {
    particles.push({
      x:     rect.left + Math.random() * rect.width,
      y:     rect.top  + Math.random() * rect.height,
      vx:    (Math.random() - 0.5) * 1.5,
      vy:    -0.5 - Math.random() * 2,
      alpha: 0.8 + Math.random() * 0.2,
      decay: 0.01 + Math.random() * 0.015,
      size:  1 + Math.random() * 2
    });
  }
}

function animate() {
  // Waveform
  wCtx.clearRect(0, 0, waveCanvas.width, waveCanvas.height);
  waveTime += isWriting ? 0.02 : 0.008;
  const amp  = isWriting ? 40 : 15;
  const freq = isWriting ? 0.008 : 0.004;
  wCtx.strokeStyle = 'rgba(150,150,150,0.08)';
  wCtx.lineWidth = 1;
  for (let j = 0; j < 3; j++) {
    wCtx.beginPath();
    const offset = j * Math.PI * 0.3;
    for (let x = 0; x < waveCanvas.width; x += 5) {
      const y = waveCanvas.height - 120
        + Math.sin(x * freq + waveTime + offset) * amp * (1 - j * 0.2)
        + Math.cos(x * 0.001 - waveTime * 0.5) * 10;
      x === 0 ? wCtx.moveTo(x, y) : wCtx.lineTo(x, y);
    }
    wCtx.stroke();
  }

  // Particles
  pCtx.clearRect(0, 0, partCanvas.width, partCanvas.height);
  particles = particles.filter(p => {
    p.x += p.vx; p.y += p.vy; p.alpha -= p.decay;
    if (p.alpha <= 0) return false;
    pCtx.fillStyle = `rgba(200,200,200,${p.alpha})`;
    pCtx.fillRect(p.x, p.y, p.size, p.size);
    return true;
  });

  requestAnimationFrame(animate);
}
requestAnimationFrame(animate);

// ==========================================
// App State & UI
// ==========================================
const API = '/api';

const state = {
  progress: 0,
  currentConfession: null
};

const screens = {
  landing: document.getElementById('screen-landing'),
  reader:  document.getElementById('screen-reader'),
  writer:  document.getElementById('screen-writer'),
  success: document.getElementById('screen-success')
};

const el = {
  btnEnter:   document.getElementById('btn-enter'),
  btnAbsorb:  document.getElementById('btn-absorb'),
  btnSubmit:  document.getElementById('btn-submit'),
  btnDepart:  document.getElementById('btn-depart'),
  btnReset:   document.getElementById('btn-reset'),
  dots:       document.getElementById('progress-dots'),
  confession: document.getElementById('confession-text'),
  input:      document.getElementById('confession-input'),
  charCount:  document.getElementById('char-count'),
  errorBanner:document.getElementById('error-banner')
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function showScreen(target) {
  Object.values(screens).forEach(s => s.classList.remove('active'));
  // Small delay lets the fade-out finish before showing new screen
  setTimeout(() => target.classList.add('active'), 150);
}

function showError(msg, duration = 4000) {
  if (!el.errorBanner) return;
  el.errorBanner.textContent = msg;
  el.errorBanner.classList.add('visible');
  clearTimeout(showError._timer);
  showError._timer = setTimeout(() => el.errorBanner.classList.remove('visible'), duration);
}

function updateDots() {
  const parts = ['_', '_', '_'];
  for (let i = 0; i < state.progress; i++) parts[i] = '•';
  el.dots.textContent = `[ ${parts.join(' ')} ]`;
}

// ── Absorption timer ──────────────────────────────────────────────────────────
let absorbTimer = null;

function startAbsorptionTimer() {
  clearInterval(absorbTimer);
  el.btnAbsorb.disabled = true;
  let sec = 5;
  el.btnAbsorb.textContent = `Absorbing [${sec}]...`;
  absorbTimer = setInterval(() => {
    sec--;
    if (sec <= 0) {
      clearInterval(absorbTimer);
      el.btnAbsorb.disabled = false;
      el.btnAbsorb.textContent = 'Absorb & Purge';
      sound.playClick();
    } else {
      el.btnAbsorb.textContent = `Absorbing [${sec}]...`;
    }
  }, 1000);
}

// ── API calls ─────────────────────────────────────────────────────────────────

async function fetchNextConfession() {
  el.confession.classList.remove('reveal');
  el.btnAbsorb.disabled = true;
  el.btnAbsorb.textContent = 'Loading...';

  try {
    const res = await fetch(`${API}/confessions/next`);
    const data = await res.json();

    if (!res.ok) {
      el.confession.textContent = data.error || 'The void is quiet. No secrets remain.';
      el.confession.classList.add('reveal');
      el.btnAbsorb.disabled = false;
      el.btnAbsorb.textContent = 'Absorb & Purge';
      return;
    }

    state.currentConfession = data;
    setTimeout(() => {
      el.confession.textContent = `"${data.text}"`;
      el.confession.classList.add('reveal');
      startAbsorptionTimer();
    }, 300);

  } catch (err) {
    console.error(err);
    el.confession.textContent = 'Unable to reach the void. Try again later.';
    el.confession.classList.add('reveal');
    el.btnAbsorb.disabled = false;
    el.btnAbsorb.textContent = 'Absorb & Purge';
  }
}

async function purgeCurrentConfession() {
  if (!state.currentConfession) return;
  try {
    await fetch(`${API}/confessions/read`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: state.currentConfession.id })
    });
  } catch (err) {
    console.error('Purge failed:', err);
  }
  state.currentConfession = null;
}

// ── Event Listeners ───────────────────────────────────────────────────────────

// Enter booth
el.btnEnter.addEventListener('click', () => {
  sound.init();
  sound.playClick();
  state.progress = 0;
  updateDots();
  fetchNextConfession();
  showScreen(screens.reader);
});

// Absorb & Purge
el.btnAbsorb.addEventListener('click', async () => {
  sound.playClick();
  if (state.currentConfession) {
    triggerDissolve(el.confession);
    await purgeCurrentConfession();
  }
  state.progress++;
  updateDots();

  if (state.progress >= 3) {
    setTimeout(() => {
      sound.playUnlock();
      isWriting = true;
      sound.setDroneIntensity(true);
      showScreen(screens.writer);
    }, 600);
  } else {
    fetchNextConfession();
  }
});

// Typewriter sounds
el.input.addEventListener('keydown', e => {
  if (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Enter') {
    sound.playTypewriterKey();
  }
});

// Char counter + submit gate
el.input.addEventListener('input', e => {
  const len = e.target.value.trim().length;
  el.charCount.textContent = len;
  el.btnSubmit.disabled = len === 0;

  // Colour counter red when close to limit
  el.charCount.parentElement.classList.toggle('near-limit', len >= 260);
});

// Submit confession
el.btnSubmit.addEventListener('click', async () => {
  const text = el.input.value.trim();
  if (!text) return;
  el.btnSubmit.disabled = true;

  try {
    const res = await fetch(`${API}/confessions/write`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text })
    });
    const data = await res.json();

    if (res.ok) {
      triggerDissolve(el.input);
      sound.playThud();
      isWriting = false;
      sound.setDroneIntensity(false);
      el.input.value = '';
      el.charCount.textContent = '0';
      showScreen(screens.success);
    } else {
      showError(data.error || 'The void refused your whisper. Try again.');
      el.btnSubmit.disabled = false;
    }
  } catch (err) {
    console.error(err);
    showError('Connection to the void collapsed. Try again.');
    el.btnSubmit.disabled = false;
  }
});

// Depart in silence
el.btnDepart.addEventListener('click', () => {
  sound.playClick();
  isWriting = false;
  sound.setDroneIntensity(false);
  state.progress = 0;
  el.input.value = '';
  el.charCount.textContent = '0';
  showScreen(screens.landing);
});

// Return to silence
el.btnReset.addEventListener('click', () => {
  sound.playClick();
  state.progress = 0;
  showScreen(screens.landing);
});
