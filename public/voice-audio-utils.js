/* ═══════════════════════════════════════════════════════════════════════════
   InveXa Audio & State Machine Utilities (Shared by Browser + Node Unit Tests)
   - Stereo/multi-channel downmix to mono
   - Windowed-sinc (Lanczos-3) resampling to 16,000 Hz
   - Valid PCM16 RIFF/WAVE encoding with clipping protection
   - Hysteresis VAD with pre-roll, adaptive quiet-only noise floor, min/max bounds
   - Explicit VoiceStateMachine with strict transition table & turnId gating
   ═══════════════════════════════════════════════════════════════════════════ */

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.InveXaAudio = factory();
    }
}(typeof self !== 'undefined' ? self : this, function () {

    function mixToMono(channels) {
        if (!Array.isArray(channels) || channels.length === 0) return new Float32Array(0);
        if (channels.length === 1) return channels[0] instanceof Float32Array ? channels[0] : new Float32Array(channels[0]);
        const len = channels[0].length;
        const out = new Float32Array(len);
        const inv = 1 / channels.length;
        for (let i = 0; i < len; i++) {
            let sum = 0;
            for (let c = 0; c < channels.length; c++) {
                sum += channels[c][i] || 0;
            }
            out[i] = sum * inv;
        }
        return out;
    }

    function sinc(x) {
        if (Math.abs(x) < 1e-8) return 1.0;
        const px = Math.PI * x;
        return Math.sin(px) / px;
    }

    function resampleFloat32(samples, inputRate, targetRate = 16000) {
        if (!samples || samples.length === 0) return new Float32Array(0);
        if (!inputRate || inputRate === targetRate) {
            return samples instanceof Float32Array ? new Float32Array(samples) : new Float32Array(samples);
        }

        const ratio = inputRate / targetRate;
        const outLen = Math.max(1, Math.round(samples.length / ratio));
        const out = new Float32Array(outLen);
        const a = 3; // Lanczos-3 kernel
        const cutoff = inputRate > targetRate ? (targetRate / inputRate) : 1.0;

        for (let i = 0; i < outLen; i++) {
            const center = i * ratio;
            const start = Math.max(0, Math.floor(center - a / cutoff));
            const end = Math.min(samples.length - 1, Math.ceil(center + a / cutoff));
            let sum = 0;
            let weightSum = 0;
            for (let j = start; j <= end; j++) {
                const dist = (center - j) * cutoff;
                if (Math.abs(dist) < a) {
                    const w = sinc(dist) * sinc(dist / a);
                    sum += samples[j] * w;
                    weightSum += w;
                }
            }
            out[i] = weightSum > 1e-8 ? (sum / weightSum) : (samples[Math.min(samples.length - 1, Math.round(center))] || 0);
        }
        return out;
    }

    function encodeWav16k(chunks, inputSampleRate = 48000, targetRate = 16000) {
        const monoChunks = chunks.map(c => (Array.isArray(c) ? mixToMono(c) : c));
        const totalSamples = monoChunks.reduce((acc, c) => acc + c.length, 0);
        const merged = new Float32Array(totalSamples);
        let offset = 0;
        for (const c of monoChunks) {
            merged.set(c, offset);
            offset += c.length;
        }

        const resampled = resampleFloat32(merged, inputSampleRate, targetRate);
        const byteLength = 44 + resampled.length * 2;
        const buffer = new ArrayBuffer(byteLength);
        const view = new DataView(buffer);
        const writeStr = (pos, str) => {
            for (let i = 0; i < str.length; i++) view.setUint8(pos + i, str.charCodeAt(i));
        };

        writeStr(0, 'RIFF');
        view.setUint32(4, 36 + resampled.length * 2, true);
        writeStr(8, 'WAVE');
        writeStr(12, 'fmt ');
        view.setUint32(16, 16, true);           // PCM chunk size
        view.setUint16(20, 1, true);            // AudioFormat = 1 (PCM)
        view.setUint16(22, 1, true);            // NumChannels = 1 (Mono)
        view.setUint32(24, targetRate, true);   // SampleRate
        view.setUint32(28, targetRate * 2, true); // ByteRate = SampleRate * NumChannels * BitsPerSample/8
        view.setUint16(32, 2, true);            // BlockAlign
        view.setUint16(34, 16, true);           // BitsPerSample
        writeStr(36, 'data');
        view.setUint32(40, resampled.length * 2, true);

        let ptr = 44;
        for (let i = 0; i < resampled.length; i++) {
            const clamped = Math.max(-1, Math.min(1, resampled[i]));
            view.setInt16(ptr, clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767), true);
            ptr += 2;
        }

        return { buffer, sampleCount: resampled.length, sampleRate: targetRate, byteLength };
    }

    // ─── Hysteresis VAD with Pre-Roll & Adaptive Quiet-Only Noise Floor ──────
    class HysteresisVAD {
        constructor(options = {}) {
            this.sampleRate = options.sampleRate || 48000;
            this.preRollMs = options.preRollMs ?? 450;
            this.speechStartMs = options.speechStartMs ?? 60;
            this.hangoverSilenceMs = options.hangoverSilenceMs ?? 1150;
            this.minUtteranceMs = options.minUtteranceMs ?? 180;
            this.maxUtteranceMs = options.maxUtteranceMs ?? 14000;
            this.overlapMs = options.overlapMs ?? 400;
            this.noiseFloor = options.initialNoiseFloor ?? 0.006;

            this.preRoll = [];
            this.preRollSamples = 0;
            this.activeChunks = [];
            this.activeSamples = 0;
            this.inSpeech = false;
            this.forcedDirect = false;
            this.candidateStartMs = 0;
            this.speechMs = 0;
            this.silenceMs = 0;
            this.speechPeakRms = 0;
        }

        reset() {
            this.preRoll = [];
            this.preRollSamples = 0;
            this.activeChunks = [];
            this.activeSamples = 0;
            this.inSpeech = false;
            this.forcedDirect = false;
            this.candidateStartMs = 0;
            this.speechMs = 0;
            this.silenceMs = 0;
            this.speechPeakRms = 0;
        }

        beginDirectUtterance(initialPeak = 0) {
            this.activeChunks = [...this.preRoll];
            this.activeSamples = this.preRollSamples;
            this.inSpeech = true;
            this.forcedDirect = true;
            this.candidateStartMs = 0;
            this.speechMs = (this.activeSamples / this.sampleRate) * 1000;
            this.silenceMs = 0;
            this.speechPeakRms = Math.max(0, Number(initialPeak) || 0);
        }

        pushPreRollOnly(monoSamples) {
            const frame = monoSamples instanceof Float32Array ? monoSamples : new Float32Array(monoSamples);
            const preRollMaxSamples = Math.round((this.preRollMs / 1000) * this.sampleRate);
            this.preRoll.push(frame);
            this.preRollSamples += frame.length;
            while (this.preRollSamples > preRollMaxSamples && this.preRoll.length > 1) {
                const dropped = this.preRoll.shift();
                this.preRollSamples -= dropped.length;
            }
            let sum = 0;
            for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
            return {
                rms: Math.sqrt(sum / Math.max(1, frame.length)),
                frameMs: (frame.length / this.sampleRate) * 1000
            };
        }

        getThresholds() {
            const startThreshold = Math.max(0.006, Math.min(0.035, this.noiseFloor * 2.1));
            const peakRelease = this.speechPeakRms > 0 ? this.speechPeakRms * 0.2 : 0;
            const endThreshold = Math.max(0.0045, Math.min(0.025, Math.max(this.noiseFloor * 1.45, peakRelease)));
            return { startThreshold, endThreshold };
        }

        pushFrame(monoSamples) {
            const frame = monoSamples instanceof Float32Array ? monoSamples : new Float32Array(monoSamples);
            const frameMs = (frame.length / this.sampleRate) * 1000;
            let sum = 0;
            for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
            const rms = Math.sqrt(sum / Math.max(1, frame.length));

            const { startThreshold, endThreshold } = this.getThresholds();
            const preRollMaxSamples = Math.round((this.preRollMs / 1000) * this.sampleRate);

            // Always update rolling pre-roll buffer
            this.preRoll.push(frame);
            this.preRollSamples += frame.length;
            while (this.preRollSamples > preRollMaxSamples && this.preRoll.length > 1) {
                const dropped = this.preRoll.shift();
                this.preRollSamples -= dropped.length;
            }

            if (!this.inSpeech) {
                if (rms >= startThreshold) {
                    this.candidateStartMs += frameMs;
                    if (this.candidateStartMs >= this.speechStartMs) {
                        this.inSpeech = true;
                        this.forcedDirect = false;
                        this.silenceMs = 0;
                        this.speechPeakRms = rms;
                        // Include full pre-roll so the first syllable is preserved
                        this.activeChunks = [...this.preRoll];
                        this.activeSamples = this.preRollSamples;
                        this.speechMs = (this.activeSamples / this.sampleRate) * 1000;
                        return { event: 'speech_start', rms };
                    }
                } else {
                    this.candidateStartMs = 0;
                    // Adapt noise floor ONLY during non-speech quiet frames
                    this.noiseFloor = this.noiseFloor * 0.92 + Math.min(rms, 0.02) * 0.08;
                }
                return { event: 'idle', rms };
            }

            // Inside active utterance
            this.activeChunks.push(frame);
            this.activeSamples += frame.length;
            this.speechMs += frameMs;

            if (rms > this.speechPeakRms) {
                this.speechPeakRms = rms;
            }

            // In direct capture before the user starts speaking, allow up to 6s initial wait
            const activeSpeechStarted = !this.forcedDirect || this.speechPeakRms >= startThreshold;
            if (!activeSpeechStarted) {
                this.noiseFloor = this.noiseFloor * 0.94 + Math.min(rms, 0.02) * 0.06;
                this.silenceMs += frameMs;
                if (this.silenceMs >= 6000) {
                    this.resetCaptureOnly();
                    return { event: 'discarded_short', durationMs: 0, rms };
                }
                return { event: 'speech_active', rms, durationMs: (this.activeSamples / this.sampleRate) * 1000 };
            }

            if (rms >= endThreshold) {
                this.silenceMs = 0;
            } else {
                this.silenceMs += frameMs;
            }

            const totalMs = (this.activeSamples / this.sampleRate) * 1000;
            if (this.silenceMs >= this.hangoverSilenceMs) {
                const chunks = this.activeChunks;
                const utteredMs = totalMs - this.silenceMs;
                this.resetCaptureOnly();
                if (utteredMs >= this.minUtteranceMs || this.forcedDirect) {
                    return { event: 'utterance_complete', chunks, durationMs: totalMs, rms };
                }
                return { event: 'discarded_short', durationMs: utteredMs, rms };
            }

            if (totalMs >= this.maxUtteranceMs) {
                // Split safely with overlap instead of silently discarding ending
                const overlapTarget = Math.round((this.overlapMs / 1000) * this.sampleRate);
                const chunks = this.activeChunks;
                const tail = [];
                let tailCount = 0;
                for (let i = chunks.length - 1; i >= 0 && tailCount < overlapTarget; i--) {
                    tail.unshift(chunks[i]);
                    tailCount += chunks[i].length;
                }
                this.activeChunks = tail;
                this.activeSamples = tailCount;
                this.speechMs = (tailCount / this.sampleRate) * 1000;
                this.silenceMs = 0;
                return { event: 'utterance_segment', chunks, durationMs: totalMs, rms };
            }

            return { event: 'speech_active', rms, durationMs: totalMs };
        }

        resetCaptureOnly() {
            this.activeChunks = [];
            this.activeSamples = 0;
            this.inSpeech = false;
            this.forcedDirect = false;
            this.candidateStartMs = 0;
            this.speechMs = 0;
            this.silenceMs = 0;
            this.speechPeakRms = 0;
        }

        flush() {
            if (!this.activeChunks.length) return null;
            const totalMs = (this.activeSamples / this.sampleRate) * 1000;
            const wasDirect = this.forcedDirect;
            const chunks = this.activeChunks;
            this.resetCaptureOnly();
            if (!wasDirect && totalMs < this.minUtteranceMs) return null;
            if (totalMs < 120) return null;
            return { chunks, durationMs: totalMs };
        }
    }

    // ─── Explicit Voice Agent State Machine ──────────────────────────────────
    const STATES = {
        IDLE: 'IDLE',
        REQUESTING_PERMISSION: 'REQUESTING_PERMISSION',
        LISTENING: 'LISTENING',
        SPEECH_DETECTED: 'SPEECH_DETECTED',
        TRANSCRIBING: 'TRANSCRIBING',
        THINKING: 'THINKING',
        AWAITING_CONFIRMATION: 'AWAITING_CONFIRMATION',
        EXECUTING_ACTION: 'EXECUTING_ACTION',
        SPEAKING: 'SPEAKING',
        STOPPING: 'STOPPING',
        ERROR: 'ERROR'
    };

    const ALLOWED_TRANSITIONS = {
        IDLE: ['REQUESTING_PERMISSION', 'THINKING', 'ERROR'],
        REQUESTING_PERMISSION: ['LISTENING', 'ERROR', 'STOPPING', 'IDLE'],
        LISTENING: ['SPEECH_DETECTED', 'TRANSCRIBING', 'THINKING', 'SPEAKING', 'STOPPING', 'ERROR', 'IDLE'],
        SPEECH_DETECTED: ['TRANSCRIBING', 'LISTENING', 'STOPPING', 'ERROR', 'IDLE'],
        TRANSCRIBING: ['THINKING', 'LISTENING', 'AWAITING_CONFIRMATION', 'SPEAKING', 'STOPPING', 'ERROR', 'IDLE'],
        THINKING: ['AWAITING_CONFIRMATION', 'SPEAKING', 'LISTENING', 'STOPPING', 'ERROR', 'IDLE'],
        AWAITING_CONFIRMATION: ['EXECUTING_ACTION', 'LISTENING', 'SPEECH_DETECTED', 'TRANSCRIBING', 'SPEAKING', 'STOPPING', 'ERROR', 'IDLE'],
        EXECUTING_ACTION: ['SPEAKING', 'LISTENING', 'STOPPING', 'ERROR', 'IDLE'],
        SPEAKING: ['LISTENING', 'SPEECH_DETECTED', 'THINKING', 'AWAITING_CONFIRMATION', 'STOPPING', 'ERROR', 'IDLE'],
        STOPPING: ['IDLE', 'ERROR'],
        ERROR: ['IDLE', 'REQUESTING_PERMISSION', 'LISTENING', 'THINKING']
    };

    class VoiceStateMachine {
        constructor() {
            this.state = STATES.IDLE;
            this.turnSeq = 0;
            this.activeTurnId = null;
        }

        transition(nextState) {
            if (!STATES[nextState]) {
                throw new Error(`Unknown state: ${nextState}`);
            }
            if (this.state === nextState) return this.state;
            const allowed = ALLOWED_TRANSITIONS[this.state] || [];
            if (!allowed.includes(nextState)) {
                throw new Error(`Invalid transition: ${this.state} -> ${nextState}`);
            }
            this.state = nextState;
            return this.state;
        }

        beginTurn() {
            this.turnSeq += 1;
            this.activeTurnId = `turn-${Date.now()}-${this.turnSeq}`;
            return this.activeTurnId;
        }

        isCurrentTurn(turnId) {
            return Boolean(turnId && this.activeTurnId === turnId);
        }
    }

    return {
        mixToMono,
        resampleFloat32,
        encodeWav16k,
        HysteresisVAD,
        STATES,
        ALLOWED_TRANSITIONS,
        VoiceStateMachine
    };
}));
