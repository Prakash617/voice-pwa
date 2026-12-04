const TARGET_SAMPLE_RATE = 16000;
const VAD_THRESHOLD = 0.018;
const BARGE_IN_THRESHOLD = 0.055;
const VAD_SILENCE_MS = 800;
const VAD_MIN_SPEECH_MS = 300;
const PRE_ROLL_CHUNKS = 3;

const WORKLET_SRC = `
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(opts) {
    super();
    this.targetRate = opts.processorOptions?.targetRate || 16000;
    this.ratio = sampleRate / this.targetRate;
    this.pos = 0;
    this.prev = 0;
    this.chunkSize = Math.round(this.targetRate * 0.1);
    this.buf = new Int16Array(this.chunkSize);
    this.idx = 0;
    this.sumSq = 0;
    this.port.onmessage = (e) => {
      if (e.data === 'flush' && this.idx > 0) this._emit();
    };
  }
  _emit() {
    const out = this.buf.slice(0, this.idx);
    const rms = Math.sqrt(this.sumSq / this.idx);
    this.port.postMessage({ pcm: out.buffer, rms }, [out.buffer]);
    this.idx = 0;
    this.sumSq = 0;
  }
  process(inputs) {
    const ch = inputs[0]?.[0];
    if (!ch || ch.length === 0) return true;
    const len = ch.length;
    let pos = this.pos;
    while (pos < len - 1) {
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      const s0 = i0 < 0 ? this.prev : ch[i0];
      const s1 = ch[i0 + 1];
      let s = s0 + (s1 - s0) * frac;
      if (s > 1) s = 1;
      else if (s < -1) s = -1;
      this.buf[this.idx++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      this.sumSq += s * s;
      if (this.idx === this.chunkSize) this._emit();
      pos += this.ratio;
    }
    this.prev = ch[len - 1];
    this.pos = pos - len;
    return true;
  }
}
registerProcessor('pcm-capture', PcmCaptureProcessor);
`;

const el = {
  dot: document.getElementById('dot'),
  status: document.getElementById('status'),
  bgIndicator: document.getElementById('bgIndicator'),
  installBtn: document.getElementById('installBtn'),
  resetBtn: document.getElementById('resetBtn'),
  log: document.getElementById('log'),
  stateLabel: document.getElementById('stateLabel'),
  pttBtn: document.getElementById('pttBtn'),
  vadToggle: document.getElementById('vadToggle'),
  stopBtn: document.getElementById('stopBtn'),
  textForm: document.getElementById('textForm'),
  textInput: document.getElementById('textInput'),
  sendBtn: document.getElementById('sendBtn'),
  ttsToggle: document.getElementById('ttsToggle'),
  updateBanner: document.getElementById('updateBanner'),
  updateBtn: document.getElementById('updateBtn'),
  updateDismiss: document.getElementById('updateDismiss'),
  settingsBtn: document.getElementById('settingsBtn'),
  settingsPanel: document.getElementById('settingsPanel'),
  vadSensitivity: document.getElementById('vadSensitivity'),
  vadSilence: document.getElementById('vadSilence'),
  ttsVoice: document.getElementById('ttsVoice'),
  ttsSettingToggle: document.getElementById('ttsSettingToggle'),
  clearHistoryBtn: document.getElementById('clearHistoryBtn'),
};

let updateReady = false;

let ws = null;
let reconnectTimer = null;
let pingTimer = null;
let backoffMs = 1000;

// --- Settings (persisted in IndexedDB) ---
let settings = {
  vadThreshold: 0.018,
  vadSilenceMs: 800,
  ttsVoice: 'troy',
  speakTextReplies: false,
};
let db = null;

async function openSettingsDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('voice-pwa-settings', 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('settings')) d.createObjectStore('settings', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function loadSettings() {
  if (!db) db = await openSettingsDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('settings', 'readonly');
    const store = tx.objectStore('settings');
    const req = store.get('default');
    req.onsuccess = () => {
      if (req.result) settings = { ...settings, ...req.result };
      resolve();
    };
    req.onerror = () => reject(req.error);
  });
}

async function saveSettings() {
  if (!db) return;
  const tx = db.transaction('settings', 'readwrite');
  tx.objectStore('settings').put({ id: 'default', ...settings });
  tx.oncomplete = () => {};
}

// --- Chat history persistence (IndexedDB) ---
let msgDb = null;

async function openMsgDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('voice-pwa-messages', 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('messages')) {
        const store = d.createObjectStore('messages', { keyPath: 'id', autoIncrement: true });
        store.createIndex('role', 'role', { unique: false });
        store.createIndex('ts', 'ts', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveMessage(role, text, ts) {
  if (!msgDb) return;
  const tx = msgDb.transaction('messages', 'readwrite');
  tx.objectStore('messages').add({ role, text, ts });
  tx.oncomplete = () => {};
}

async function loadMessages() {
  if (!msgDb) return [];
  return new Promise((resolve, reject) => {
    const tx = msgDb.transaction('messages', 'readonly');
    const store = tx.objectStore('messages');
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result.sort((a, b) => a.id - b.id));
    req.onerror = () => reject(req.error);
  });
}

async function clearMessages() {
  if (!msgDb) return;
  const tx = msgDb.transaction('messages', 'readwrite');
  tx.objectStore('messages').clear();
}

async function initMsgDb() {
  msgDb = await openMsgDB();
  const rows = await loadMessages();
  for (const row of rows) appendMsg(row.role, row.text);
}

let audioCtx = null;
let playAnalyser = null;
let micStream = null;
let micSource = null;
let workletNode = null;
let silentGain = null;
let workletLoaded = false;
let micInitPromise = null;

let serverState = 'idle';
let uiState = 'idle';
let handsFree = false;
let manualCapturing = false;
let commitTimer = null;
let pointerDownAt = 0;
let wasCapturingOnDown = false;

let vadSpeaking = false;
let vadSilenceMs = 0;
let vadSpeechMs = 0;
let vadBargeFrames = 0;
const preRoll = [];

let playbackGen = 0;
let decodeChain = Promise.resolve();
let nextPlayTime = 0;
let isPlaying = false;
let isBackground = false;
let audioStreamDone = true;
const activeSources = new Set();
let vizLevel = 0;
let vizRaf = null;
let activeAssistantEl = null;
let deferredPrompt = null;
let speakTextReplies = false;
const toolEls = new Map();
const approvalEls = new Map();

function setConnection(state, text) {
  el.dot.className = `dot ${state}`;
  el.status.textContent = text;
}

function updateBackgroundIndicator(forceHide = false) {
  const show = !forceHide && isBackground &&
    (serverState !== 'idle' || isPlaying || manualCapturing || vadSpeaking);
  el.bgIndicator.classList.toggle('hidden', !show);
  if (show) {
    if (navigator.setAppBadge) navigator.setAppBadge(1).catch(() => {});
  } else if (navigator.clearAppBadge) {
    navigator.clearAppBadge().catch(() => {});
  }
}

function setUiState(next) {
  uiState = next;
  el.pttBtn.dataset.state = next;
  const labels = {
    idle: handsFree ? 'Hands-free ready' : 'Tap or hold to talk',
    listening: manualCapturing ? 'Listening… release or tap to send' : 'Listening…',
    transcribing: 'Transcribing…',
    thinking: 'Thinking…',
    speaking: 'Speaking… tap to interrupt',
  };
  el.stateLabel.textContent = navigator.onLine ? (labels[next] || next) : 'Offline — voice unavailable';
  el.stopBtn.disabled = next === 'idle' && !isPlaying && !manualCapturing && !vadSpeaking;
  if (next === 'idle') setLevel(0);
}

function setLevel(raw) {
  vizLevel = vizLevel * 0.65 + Math.min(1, raw * 6) * 0.35;
  el.pttBtn.style.setProperty('--level', vizLevel.toFixed(3));
}

function appendMsg(role, text) {
  const div = document.createElement('div');
  div.className = `msg ${role}`;
  div.textContent = text;
  const ts = document.createElement('div');
  ts.className = 'msg-ts';
  ts.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  div.appendChild(ts);
  const cp = document.createElement('button');
  cp.className = 'msg-copy';
  cp.title = 'Copy';
  cp.textContent = '⎘';
  cp.onclick = (e) => {
    e.stopPropagation();
    navigator.clipboard.writeText(text).then(() => {
      const old = cp.textContent;
      cp.textContent = '✓';
      setTimeout(() => cp.textContent = old, 900);
    });
  };
  div.appendChild(cp);
  el.log.appendChild(div);
  el.log.scrollTop = el.log.scrollHeight;
  saveMessage(role, text, new Date().toISOString());
  return div;
}

function sendJson(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
    return true;
  }
  return false;
}

function sendPcm(buf) {
  if (ws && ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 512000) {
    ws.send(buf);
  }
}

async function ensureAudio() {
  if (!audioCtx) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AudioCtx();
    playAnalyser = audioCtx.createAnalyser();
    playAnalyser.fftSize = 256;
    playAnalyser.connect(audioCtx.destination);
  }
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();
  }
}

async function ensureMic() {
  await ensureAudio();
  if (micStream && workletNode) return;
  if (micInitPromise) return micInitPromise;
  micInitPromise = (async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone access requires HTTPS or localhost.');
    }
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    if (!workletLoaded) {
      const url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'application/javascript' }));
      try {
        await audioCtx.audioWorklet.addModule(url);
        workletLoaded = true;
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    micSource = audioCtx.createMediaStreamSource(micStream);
    workletNode = new AudioWorkletNode(audioCtx, 'pcm-capture', {
      processorOptions: { targetRate: TARGET_SAMPLE_RATE },
    });
    silentGain = audioCtx.createGain();
    silentGain.gain.value = 0;

    workletNode.port.onmessage = ({ data }) => handleMicChunk(data.pcm, data.rms);
    micSource.connect(workletNode);
    workletNode.connect(silentGain);
    silentGain.connect(audioCtx.destination);
  })();
  try {
    await micInitPromise;
  } finally {
    micInitPromise = null;
  }
}

function releaseMic() {
  manualCapturing = false;
  vadSpeaking = false;
  preRoll.length = 0;
  try { workletNode?.disconnect(); } catch {}
  try { micSource?.disconnect(); } catch {}
  try { silentGain?.disconnect(); } catch {}
  micStream?.getTracks().forEach((t) => t.stop());
  workletNode = null;
  micSource = null;
  silentGain = null;
  micStream = null;
  setLevel(0);
}

function handleMicChunk(pcm, rms) {
  if (manualCapturing) {
    setLevel(rms);
    sendPcm(pcm);
    return;
  }
  if (!handsFree || !ws || ws.readyState !== WebSocket.OPEN) return;

  if (!vadSpeaking) {
    if (isPlaying) {
      if (rms >= BARGE_IN_THRESHOLD) {
        vadBargeFrames++;
        if (vadBargeFrames < 2) return;
      } else {
        vadBargeFrames = 0;
        return;
      }
    }
    if (rms >= settings.vadThreshold) {
      vadSpeaking = true;
      vadSilenceMs = 0;
      vadSpeechMs = 100;
      vadBargeFrames = 0;
      stopPlayback();
      sendJson({ type: 'start', sampleRate: TARGET_SAMPLE_RATE });
      for (const chunk of preRoll) sendPcm(chunk);
      preRoll.length = 0;
      sendPcm(pcm);
      setUiState('listening');
      setLevel(rms);
    } else {
      preRoll.push(pcm);
      if (preRoll.length > PRE_ROLL_CHUNKS) preRoll.shift();
      if (!isPlaying) setLevel(rms * 0.35);
    }
    return;
  }

  sendPcm(pcm);
  setLevel(rms);
  if (rms >= settings.vadThreshold) {
    vadSilenceMs = 0;
    vadSpeechMs += 100;
  } else {
    vadSilenceMs += 100;
    if (vadSilenceMs >= settings.vadSilenceMs) {
      vadSpeaking = false;
      vadSilenceMs = 0;
      if (vadSpeechMs >= VAD_MIN_SPEECH_MS) {
        sendJson({ type: 'commit' });
      } else {
        sendJson({ type: 'interrupt' });
        setUiState('idle');
      }
      vadSpeechMs = 0;
    }
  }
}

function startPlaybackVisualizer() {
  if (vizRaf || !playAnalyser) return;
  const samples = new Uint8Array(playAnalyser.fftSize);
  const tick = () => {
    if (!isPlaying || manualCapturing || vadSpeaking) {
      vizRaf = null;
      return;
    }
    playAnalyser.getByteTimeDomainData(samples);
    let sum = 0;
    for (let i = 0; i < samples.length; i++) {
      const v = (samples[i] - 128) / 128;
      sum += v * v;
    }
    setLevel(Math.sqrt(sum / samples.length));
    vizRaf = requestAnimationFrame(tick);
  };
  vizRaf = requestAnimationFrame(tick);
}

function enqueueAudio(arrayBuffer) {
  const gen = playbackGen;
  decodeChain = decodeChain.then(async () => {
    if (gen !== playbackGen) return;
    await ensureAudio();
    const decoded = await audioCtx.decodeAudioData(arrayBuffer.slice(0));
    if (gen !== playbackGen) return;

    const src = audioCtx.createBufferSource();
    src.buffer = decoded;
    src.connect(playAnalyser);
    const startAt = Math.max(audioCtx.currentTime + 0.015, nextPlayTime);
    nextPlayTime = startAt + decoded.duration;
    activeSources.add(src);
    isPlaying = true;
    setUiState('speaking');
    updateBackgroundIndicator();
    startPlaybackVisualizer();

    src.onended = () => {
      activeSources.delete(src);
      if (gen === playbackGen && activeSources.size === 0 && audioStreamDone) {
        isPlaying = false;
        nextPlayTime = 0;
        if (serverState === 'idle') setUiState('idle');
        updateBackgroundIndicator();
      }
    };
    src.start(startAt);
  }).catch(() => {});
}

function stopPlayback() {
  playbackGen++;
  for (const src of activeSources) {
    try { src.onended = null; src.stop(); } catch {}
  }
  activeSources.clear();
  isPlaying = false;
  audioStreamDone = true;
  nextPlayTime = 0;
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
}

function speakFallback(text) {
  if (!('speechSynthesis' in window) || !text) return;
  const u = new SpeechSynthesisUtterance(text);
  u.onstart = () => setUiState('speaking');
  u.onend = () => {
    if (!window.speechSynthesis.speaking && serverState === 'idle') setUiState('idle');
  };
  window.speechSynthesis.speak(u);
}

async function startManualCapture() {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    appendMsg('error', 'Not connected to voice server.');
    return;
  }
  if (commitTimer) {
    clearTimeout(commitTimer);
    commitTimer = null;
  }
  try {
    await ensureMic();
  } catch (err) {
    appendMsg('error', err.message || 'Microphone permission denied.');
    return;
  }
  stopPlayback();
  activeAssistantEl = null;
  manualCapturing = true;
  sendJson({ type: 'start', sampleRate: TARGET_SAMPLE_RATE });
  setUiState('listening');
}

function stopManualCapture(commit = true) {
  if (!manualCapturing || commitTimer) return;
  workletNode?.port.postMessage('flush');
  commitTimer = setTimeout(() => {
    commitTimer = null;
    manualCapturing = false;
    sendJson({ type: commit ? 'commit' : 'interrupt' });
    if (!commit) setUiState('idle');
  }, 40);
}

function interruptAll() {
  stopPlayback();
  if (manualCapturing) {
    stopManualCapture(false);
  } else {
    vadSpeaking = false;
    sendJson({ type: 'interrupt' });
    setUiState('idle');
  }
}

function handleServerMessage(msg) {
  switch (msg.type) {
    case 'state':
      serverState = msg.state;
      if (msg.state === 'idle' && isPlaying) return;
      if (!manualCapturing && !vadSpeaking) setUiState(msg.state);
      updateBackgroundIndicator();
      break;
    case 'transcript':
      if (msg.role === 'user') {
        activeAssistantEl = null;
        appendMsg('user', msg.text);
      } else if (msg.role === 'assistant') {
        if (activeAssistantEl) {
          activeAssistantEl.textContent = msg.text;
          activeAssistantEl = null;
        } else {
          appendMsg('assistant', msg.text);
        }
      }
      break;
    case 'assistant_delta':
      if (!activeAssistantEl) activeAssistantEl = appendMsg('assistant', '');
      activeAssistantEl.textContent += msg.text;
      el.log.scrollTop = el.log.scrollHeight;
      break;
    case 'audio_start':
      audioStreamDone = false;
      break;
    case 'audio_end': {
      audioStreamDone = true;
      const gen = playbackGen;
      decodeChain = decodeChain.then(() => {
        if (gen === playbackGen && activeSources.size === 0) {
          isPlaying = false;
          nextPlayTime = 0;
          if (serverState === 'idle') setUiState('idle');
          updateBackgroundIndicator();
        }
      });
      break;
    }
    case 'tts_fallback':
      speakFallback(msg.text);
      break;
    case 'system':
      appendMsg('system', msg.text || '');
      break;
    case 'tool': {
      const id = msg.tool_call_id || `${msg.tool}-${Date.now()}`;
      if (msg.status === 'started') {
        const label = msg.preview ? `⚙ ${msg.tool}: ${msg.preview}` : `⚙ ${msg.tool}…`;
        const div = appendMsg('tool', label);
        toolEls.set(id, div);
      } else {
        const div = toolEls.get(id);
        if (div) {
          div.classList.add(msg.error ? 'failed' : 'done');
          div.textContent = div.textContent.replace(/^⚙/, msg.error ? '✗' : '✓');
          toolEls.delete(id);
        }
      }
      break;
    }
    case 'approval_request': {
      const card = document.createElement('div');
      card.className = 'msg approval';
      const title = document.createElement('div');
      title.textContent = msg.description || 'Hermes requests approval to run a command:';
      card.appendChild(title);
      if (msg.command) {
        const pre = document.createElement('div');
        pre.className = 'approval-cmd';
        pre.textContent = msg.command;
        card.appendChild(pre);
      }
      const actions = document.createElement('div');
      actions.className = 'approval-actions';
      const choices = Array.isArray(msg.choices) && msg.choices.length ? msg.choices : ['once', 'session', 'deny'];
      for (const ch of choices) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = ch.charAt(0).toUpperCase() + ch.slice(1);
        btn.className = ch === 'deny' ? 'deny' : 'allow';
        btn.addEventListener('click', () => {
          sendJson({ type: 'approval', run_id: msg.run_id, request_id: msg.request_id || '', choice: ch });
          actions.querySelectorAll('button').forEach((b) => { b.disabled = true; });
        });
        actions.appendChild(btn);
      }
      card.appendChild(actions);
      el.log.appendChild(card);
      el.log.scrollTop = el.log.scrollHeight;
      if (msg.request_id) approvalEls.set(msg.request_id, card);
      break;
    }
    case 'approval_resolved': {
      const card = msg.request_id ? approvalEls.get(msg.request_id) : null;
      if (card) {
        const note = document.createElement('div');
        note.style.cssText = 'margin-top:6px;font-size:12px;color:var(--muted)';
        note.textContent = `Decision: ${msg.choice}`;
        card.appendChild(note);
        approvalEls.delete(msg.request_id);
      }
      break;
    }
    case 'error':
      appendMsg('error', msg.message || 'Server error');
      break;
    default:
      break;
  }
}

function connectWs() {
  clearTimeout(reconnectTimer);
  clearInterval(pingTimer);
  if (!navigator.onLine) {
    setConnection('offline', 'Offline');
    setUiState('idle');
    return;
  }
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const token = localStorage.getItem('voice-pwa-token');
  const socket = new WebSocket(`${proto}//${location.host}/ws/voice?token=${token || ''}`);
  socket.binaryType = 'arraybuffer';
  ws = socket;
  setConnection('', 'Connecting');

  socket.onopen = () => {
    backoffMs = 1000;
    setConnection('online', 'Connected');
    setUiState(uiState);
    pingTimer = setInterval(() => sendJson({ type: 'ping' }), 25000);
  };

  socket.onmessage = (ev) => {
    if (ev.data instanceof ArrayBuffer) {
      enqueueAudio(ev.data);
      return;
    }
    try {
      handleServerMessage(JSON.parse(ev.data));
    } catch {}
  };

  socket.onclose = () => {
    clearInterval(pingTimer);
    clearTimeout(commitTimer);
    commitTimer = null;
    if (ws === socket) ws = null;
    manualCapturing = false;
    vadSpeaking = false;
    updateBackgroundIndicator(true);
    setConnection('offline', navigator.onLine ? 'Reconnecting' : 'Offline');
    if (navigator.onLine) {
      reconnectTimer = setTimeout(connectWs, backoffMs);
      backoffMs = Math.min(10000, backoffMs * 2);
    }
  };

  socket.onerror = () => socket.close();
}

el.pttBtn.addEventListener('pointerdown', async (e) => {
  e.preventDefault();
  el.pttBtn.setPointerCapture?.(e.pointerId);
  if (handsFree) {
    if (isPlaying || serverState !== 'idle' || vadSpeaking) interruptAll();
    return;
  }
  pointerDownAt = performance.now();
  wasCapturingOnDown = manualCapturing;
  if (!manualCapturing) await startManualCapture();
});

el.pttBtn.addEventListener('pointerup', (e) => {
  e.preventDefault();
  if (handsFree) return;
  const heldMs = performance.now() - pointerDownAt;
  if (wasCapturingOnDown || heldMs >= 250) {
    stopManualCapture(true);
  }
});

el.pttBtn.addEventListener('pointercancel', () => {
  if (!handsFree && manualCapturing) stopManualCapture(true);
});

el.vadToggle.addEventListener('click', async () => {
  if (!handsFree) {
    try {
      await ensureMic();
      handsFree = true;
      el.vadToggle.setAttribute('aria-pressed', 'true');
      el.vadToggle.classList.add('active-pill');
      el.vadToggle.textContent = 'Hands-Free: On';
      setUiState('idle');
    } catch (err) {
      appendMsg('error', err.message || 'Microphone permission denied.');
    }
  } else {
    handsFree = false;
    if (vadSpeaking) interruptAll();
    releaseMic();
    el.vadToggle.setAttribute('aria-pressed', 'false');
    el.vadToggle.classList.remove('active-pill');
    el.vadToggle.textContent = 'Hands-Free';
    setUiState('idle');
  }
});

el.stopBtn.addEventListener('click', interruptAll);

async function sendTextMessage(text) {
  text = (text || '').trim();
  if (!text) return;
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    appendMsg('error', 'Not connected to voice server.');
    return;
  }
  if (speakTextReplies) {
    try { await ensureAudio(); } catch {}
  }
  stopPlayback();
  if (manualCapturing) stopManualCapture(false);
  vadSpeaking = false;
  activeAssistantEl = null;
  sendJson({ type: 'text', text, speak: speakTextReplies });
}

el.textForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = el.textInput?.value || '';
  if (el.textInput) el.textInput.value = '';
  await sendTextMessage(text);
});

document.querySelectorAll('.cmd-chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    const cmd = btn.dataset.cmd;
    if (cmd) sendTextMessage(cmd);
  });
});

el.ttsToggle?.addEventListener('click', () => {
  speakTextReplies = !speakTextReplies;
  el.ttsToggle.setAttribute('aria-pressed', String(speakTextReplies));
  el.ttsToggle.classList.toggle('active-pill', speakTextReplies);
  el.ttsToggle.textContent = speakTextReplies ? 'Speak Text: On' : 'Speak Text: Off';
});

el.resetBtn.addEventListener('click', () => {
  stopPlayback();
  el.log.replaceChildren();
  activeAssistantEl = null;
  sendJson({ type: 'reset' });
  setUiState('idle');
});

window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !e.repeat && !handsFree && e.target === document.body) {
    e.preventDefault();
    startManualCapture();
  } else if (e.code === 'Escape') {
    interruptAll();
  }
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'Space' && !handsFree && manualCapturing) {
    e.preventDefault();
    stopManualCapture(true);
  }
});

window.addEventListener('online', () => {
  backoffMs = 1000;
  connectWs();
});

window.addEventListener('offline', () => {
  setConnection('offline', 'Offline');
  setUiState('idle');
  updateBackgroundIndicator(true);
});

document.addEventListener('visibilitychange', () => {
  isBackground = document.hidden;
  if (document.hidden && !handsFree && !manualCapturing) releaseMic();
  updateBackgroundIndicator();
});

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  el.installBtn.hidden = false;
});

el.installBtn.addEventListener('click', async () => {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  await deferredPrompt.userChoice;
  deferredPrompt = null;
  el.installBtn.hidden = true;
});

window.addEventListener('appinstalled', () => {
  deferredPrompt = null;
  el.installBtn.hidden = true;
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').then((registration) => {
    registration.addEventListener('updatefound', () => {
      const sw = registration.installing;
      if (!sw) return;
      sw.addEventListener('statechange', () => {
        if (sw.state === 'installed' && navigator.serviceWorker.controller) {
          updateReady = true;
          el.updateBanner.classList.remove('hidden');
        }
      });
    });
  }).catch(() => {});

  el.updateBtn.onclick = async () => {
    const reg = await navigator.serviceWorker.getRegistration('/');
    if (reg?.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
    updateReady = false;
    el.updateBanner.classList.add('hidden');
    window.location.reload();
  };
  el.updateDismiss.onclick = () => el.updateBanner.classList.add('hidden');

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    window.location.reload();
  });
}

// --- Settings panel wiring ---
function openSettings() {
  el.settingsPanel.classList.remove('hidden');
  el.vadSensitivity.value = String(settings.vadThreshold);
  el.vadSilence.value = String(settings.vadSilenceMs);
  el.ttsVoice.value = settings.ttsVoice;
  el.ttsSettingToggle.textContent = settings.speakTextReplies ? 'On' : 'Off';
  el.ttsSettingToggle.setAttribute('aria-pressed', String(settings.speakTextReplies));
}

function closeSettings() {
  el.settingsPanel.classList.add('hidden');
  saveSettings();
}

el.settingsBtn.addEventListener('click', openSettings);
el.settingsPanel.querySelector('.settings-backdrop').addEventListener('click', closeSettings);
el.settingsPanel.querySelector('.settings-close').addEventListener('click', closeSettings);

el.vadSensitivity.addEventListener('input', () => {
  settings.vadThreshold = parseFloat(el.vadSensitivity.value);
});
el.vadSilence.addEventListener('input', () => {
  settings.vadSilenceMs = parseInt(el.vadSilence.value, 10);
});
el.ttsVoice.addEventListener('change', () => {
  settings.ttsVoice = el.ttsVoice.value;
});
el.ttsSettingToggle.addEventListener('click', () => {
  settings.speakTextReplies = !settings.speakTextReplies;
  el.ttsSettingToggle.textContent = settings.speakTextReplies ? 'On' : 'Off';
  el.ttsSettingToggle.setAttribute('aria-pressed', String(settings.speakTextReplies));
  el.ttsToggle.setAttribute('aria-pressed', String(settings.speakTextReplies));
  el.ttsToggle.classList.toggle('active-pill', settings.speakTextReplies);
  el.ttsToggle.textContent = settings.speakTextReplies ? 'Speak Text: On' : 'Speak Text: Off';
  speakTextReplies = settings.speakTextReplies;
});
el.clearHistoryBtn.addEventListener('click', () => {
  stopPlayback();
  el.log.replaceChildren();
  activeAssistantEl = null;
  sendJson({ type: 'reset' });
  setUiState('idle');
  closeSettings();
});

await loadSettings();
await initMsgDb();
connectWs();
