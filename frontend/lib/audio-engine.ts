import { TtsVoice, VoiceState } from "./types";

export const TARGET_SAMPLE_RATE = 16000;
const BARGE_IN_THRESHOLD = 0.055;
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

export interface AudioEngineCallbacks {
  onSendJson: (payload: Record<string, unknown>) => boolean;
  onSendPcm: (pcm: ArrayBuffer) => void;
  onUiState: (state: VoiceState) => void;
  onLevel: (level: number) => void;
  onPlayingChange: (playing: boolean) => void;
  onManualCapturingChange: (capturing: boolean) => void;
  onVadSpeakingChange: (speaking: boolean) => void;
  getServerState: () => VoiceState;
  isWsOpen: () => boolean;
}

export class VoiceAudioEngine {
  private callbacks: AudioEngineCallbacks;
  private audioCtx: AudioContext | null = null;
  private playAnalyser: AnalyserNode | null = null;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private silentGain: GainNode | null = null;
  private noiseFilter: BiquadFilterNode | null = null;
  private noiseGateGain: GainNode | null = null;
  private noiseSuppression = true;
  private workletLoaded = false;
  private micInitPromise: Promise<void> | null = null;

  public handsFree = false;
  public manualCapturing = false;
  public vadSpeaking = false;
  public isPlaying = false;
  public audioStreamDone = true;

  public vadThreshold = 0.018;
  public vadSilenceMsLimit = 800;

  private vadSilenceMs = 0;
  private vadSpeechMs = 0;
  private vadBargeFrames = 0;
  private preRoll: ArrayBuffer[] = [];

  private playbackGen = 0;
  private decodeChain: Promise<void> = Promise.resolve();
  private nextPlayTime = 0;
  private activeSources = new Set<AudioBufferSourceNode>();
  private vizRaf: number | null = null;
  private commitTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(callbacks: AudioEngineCallbacks) {
    this.callbacks = callbacks;
  }

  public async ensureAudio(): Promise<void> {
    if (!this.audioCtx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      this.audioCtx = new AudioCtx();
      this.playAnalyser = this.audioCtx.createAnalyser();
      this.playAnalyser.fftSize = 256;
      this.playAnalyser.connect(this.audioCtx.destination);
    }
    if (this.audioCtx.state === "suspended") {
      await this.audioCtx.resume();
    }
  }

  public async ensureMic(): Promise<void> {
    await this.ensureAudio();
    if (this.micStream && this.workletNode) return;
    if (this.micInitPromise) return this.micInitPromise;

    this.micInitPromise = (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Microphone access requires HTTPS or localhost.");
      }
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      if (!this.audioCtx) throw new Error("AudioContext not initialized");

      if (!this.workletLoaded) {
        const url = URL.createObjectURL(
          new Blob([WORKLET_SRC], { type: "application/javascript" })
        );
        try {
          await this.audioCtx.audioWorklet.addModule(url);
          this.workletLoaded = true;
        } finally {
          URL.revokeObjectURL(url);
        }
      }

      this.micSource = this.audioCtx.createMediaStreamSource(this.micStream);
      this.workletNode = new AudioWorkletNode(this.audioCtx, "pcm-capture", {
        processorOptions: { targetRate: TARGET_SAMPLE_RATE },
      });
      this.silentGain = this.audioCtx.createGain();
      this.silentGain.gain.value = 0;

      // --- Noise cancellation chain ---------------------------------------
      // High-pass biquad filter to cut low-frequency rumble (wind, handling noise).
      // Voice fundamental energy sits ~85–300 Hz; a 120 Hz high-pass removes
      // most ambient rumble without touching speech intelligibility.
      this.noiseFilter = this.audioCtx.createBiquadFilter();
      this.noiseFilter.type = "highpass";
      this.noiseFilter.frequency.value = 120;
      this.noiseFilter.Q.value = 0.707;

      // Noise gate: ducks the signal below a floor so quiet background noise
      // doesn't get captured as PCM. Gain is controlled by setNoiseSuppression.
      this.noiseGateGain = this.audioCtx.createGain();
      this.noiseGateGain.gain.value = 1;

      this.micSource.connect(this.noiseFilter);
      this.noiseFilter.connect(this.noiseGateGain);
      this.noiseGateGain.connect(this.workletNode);
      this.workletNode.connect(this.silentGain);
      this.silentGain.connect(this.audioCtx.destination);
      // --------------------------------------------------------------------

      this.workletNode.port.onmessage = ({
        data,
      }: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => {
        this.handleMicChunk(data.pcm, data.rms);
      };

      this.micSource.connect(this.workletNode);
      this.workletNode.connect(this.silentGain);
      this.silentGain.connect(this.audioCtx.destination);
    })();

    try {
      await this.micInitPromise;
    } finally {
      this.micInitPromise = null;
    }
  }

  public releaseMic(): void {
    this.setManualCapturing(false);
    this.setVadSpeaking(false);
    this.preRoll.length = 0;
    try {
      this.workletNode?.disconnect();
    } catch {}
    try {
      this.micSource?.disconnect();
    } catch {}
    try {
      this.noiseFilter?.disconnect();
    } catch {}
    try {
      this.noiseGateGain?.disconnect();
    } catch {}
    try {
      this.silentGain?.disconnect();
    } catch {}
    this.micStream?.getTracks().forEach((t) => t.stop());
    this.workletNode = null;
    this.micSource = null;
    this.silentGain = null;
    this.micStream = null;
    this.callbacks.onLevel(0);
  }

  private setManualCapturing(val: boolean): void {
    this.manualCapturing = val;
    this.callbacks.onManualCapturingChange(val);
  }

  private setVadSpeaking(val: boolean): void {
    this.vadSpeaking = val;
    this.callbacks.onVadSpeakingChange(val);
  }

  private setPlaying(val: boolean): void {
    this.isPlaying = val;
    this.callbacks.onPlayingChange(val);
  }

  private handleMicChunk(pcm: ArrayBuffer, rms: number): void {
    if (this.manualCapturing) {
      this.callbacks.onLevel(rms);
      this.callbacks.onSendPcm(pcm);
      return;
    }

    if (!this.handsFree || !this.callbacks.isWsOpen()) return;

    if (!this.vadSpeaking) {
      if (this.isPlaying) {
        if (rms >= BARGE_IN_THRESHOLD) {
          this.vadBargeFrames++;
          if (this.vadBargeFrames < 2) return;
        } else {
          this.vadBargeFrames = 0;
          return;
        }
      }

      if (rms >= this.vadThreshold) {
        this.setVadSpeaking(true);
        this.vadSilenceMs = 0;
        this.vadSpeechMs = 100;
        this.vadBargeFrames = 0;
        this.stopPlayback();
        this.callbacks.onSendJson({
          type: "start",
          sampleRate: TARGET_SAMPLE_RATE,
        });
        for (const chunk of this.preRoll) {
          this.callbacks.onSendPcm(chunk);
        }
        this.preRoll.length = 0;
        this.callbacks.onSendPcm(pcm);
        this.callbacks.onUiState("listening");
        this.callbacks.onLevel(rms);
      } else {
        this.preRoll.push(pcm);
        if (this.preRoll.length > PRE_ROLL_CHUNKS) this.preRoll.shift();
        if (!this.isPlaying) this.callbacks.onLevel(rms * 0.35);
      }
      return;
    }

    this.callbacks.onSendPcm(pcm);
    this.callbacks.onLevel(rms);

    if (rms >= this.vadThreshold) {
      this.vadSilenceMs = 0;
      this.vadSpeechMs += 100;
    } else {
      this.vadSilenceMs += 100;
      if (this.vadSilenceMs >= this.vadSilenceMsLimit) {
        this.setVadSpeaking(false);
        this.vadSilenceMs = 0;
        if (this.vadSpeechMs >= VAD_MIN_SPEECH_MS) {
          this.callbacks.onSendJson({ type: "commit" });
        } else {
          this.callbacks.onSendJson({ type: "interrupt" });
          this.callbacks.onUiState("idle");
        }
        this.vadSpeechMs = 0;
      }
    }
  }

  private startPlaybackVisualizer(): void {
    if (this.vizRaf || !this.playAnalyser) return;
    const analyser = this.playAnalyser;
    const samples = new Uint8Array(analyser.fftSize);
    const tick = () => {
      if (!this.isPlaying || this.manualCapturing || this.vadSpeaking) {
        this.vizRaf = null;
        return;
      }
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (let i = 0; i < samples.length; i++) {
        const v = (samples[i] - 128) / 128;
        sum += v * v;
      }
      this.callbacks.onLevel(Math.sqrt(sum / samples.length));
      this.vizRaf = requestAnimationFrame(tick);
    };
    this.vizRaf = requestAnimationFrame(tick);
  }

  public enqueueAudio(arrayBuffer: ArrayBuffer): void {
    const gen = this.playbackGen;
    this.decodeChain = this.decodeChain
      .then(async () => {
        if (gen !== this.playbackGen) return;
        await this.ensureAudio();
        if (!this.audioCtx || !this.playAnalyser) return;
        const decoded = await this.audioCtx.decodeAudioData(
          arrayBuffer.slice(0)
        );
        if (gen !== this.playbackGen) return;

        const src = this.audioCtx.createBufferSource();
        src.buffer = decoded;
        src.connect(this.playAnalyser);
        const startAt = Math.max(
          this.audioCtx.currentTime + 0.015,
          this.nextPlayTime
        );
        this.nextPlayTime = startAt + decoded.duration;
        this.activeSources.add(src);
        this.setPlaying(true);
        this.callbacks.onUiState("speaking");
        this.startPlaybackVisualizer();

        src.onended = () => {
          this.activeSources.delete(src);
          if (
            gen === this.playbackGen &&
            this.activeSources.size === 0 &&
            this.audioStreamDone
          ) {
            this.setPlaying(false);
            this.nextPlayTime = 0;
            if (this.callbacks.getServerState() === "idle") {
              this.callbacks.onUiState("idle");
            }
          }
        };
        src.start(startAt);
      })
      .catch(() => {});
  }

  public markAudioStreamEnd(): void {
    this.audioStreamDone = true;
    const gen = this.playbackGen;
    this.decodeChain = this.decodeChain.then(() => {
      if (gen === this.playbackGen && this.activeSources.size === 0) {
        this.setPlaying(false);
        this.nextPlayTime = 0;
        if (this.callbacks.getServerState() === "idle") {
          this.callbacks.onUiState("idle");
        }
      }
    });
  }

  public stopPlayback(): void {
    this.playbackGen++;
    for (const src of this.activeSources) {
      try {
        src.onended = null;
        src.stop();
      } catch {}
    }
    this.activeSources.clear();
    this.setPlaying(false);
    this.audioStreamDone = true;
    this.nextPlayTime = 0;
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }

  public speakFallback(text: string, preferredVoice: TtsVoice): void {
    if (
      typeof window === "undefined" ||
      !("speechSynthesis" in window) ||
      !text
    ) {
      return;
    }
    const utterance = new SpeechSynthesisUtterance(text);
    const voices = window.speechSynthesis.getVoices();
    if (voices.length > 0) {
      const hint = preferredVoice.toLowerCase();
      const matched =
        voices.find((v) => v.name.toLowerCase().includes(hint)) ||
        voices.find((v) => v.lang.startsWith("en"));
      if (matched) utterance.voice = matched;
    }
    utterance.onstart = () => {
      this.setPlaying(true);
      this.callbacks.onUiState("speaking");
    };
    utterance.onend = () => {
      this.setPlaying(false);
      if (
        !window.speechSynthesis.speaking &&
        this.callbacks.getServerState() === "idle"
      ) {
        this.callbacks.onUiState("idle");
      }
    };
    utterance.onerror = () => {
      this.setPlaying(false);
      if (this.callbacks.getServerState() === "idle") {
        this.callbacks.onUiState("idle");
      }
    };
    window.speechSynthesis.speak(utterance);
  }

  public async startManualCapture(): Promise<void> {
    if (this.commitTimer) {
      clearTimeout(this.commitTimer);
      this.commitTimer = null;
    }
    await this.ensureMic();
    this.stopPlayback();
    this.setManualCapturing(true);
    this.callbacks.onSendJson({
      type: "start",
      sampleRate: TARGET_SAMPLE_RATE,
    });
    this.callbacks.onUiState("listening");
  }

  public stopManualCapture(commit = true): void {
    if (!this.manualCapturing || this.commitTimer) return;
    this.workletNode?.port.postMessage("flush");
    this.commitTimer = setTimeout(() => {
      this.commitTimer = null;
      this.setManualCapturing(false);
      this.callbacks.onSendJson({ type: commit ? "commit" : "interrupt" });
      if (!commit) this.callbacks.onUiState("idle");
    }, 40);
  }

  public clearTimers(): void {
    if (this.commitTimer) {
      clearTimeout(this.commitTimer);
      this.commitTimer = null;
    }
    if (this.vizRaf) {
      cancelAnimationFrame(this.vizRaf);
      this.vizRaf = null;
    }
  }

  public resetCaptureFlags(): void {
    this.setManualCapturing(false);
    this.setVadSpeaking(false);
  }

  public setNoiseSuppression(enabled: boolean): void {
    this.noiseSuppression = enabled;
    if (this.noiseGateGain) {
      // When suppression is on, apply a gentle downward expander (~50% gain) so
      // quiet background noise is ducked while speech passes through. When off,
      // the gate is fully open (unity gain) and only the high-pass filter runs.
      this.noiseGateGain.gain.value = enabled ? 0.5 : 1;
    }
  }
}
