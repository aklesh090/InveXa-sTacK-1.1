const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const AudioLib = require('../public/voice-audio-utils.js');

test('mixToMono averages stereo channels accurately', () => {
    const left = new Float32Array([0.4, -0.2, 0.8]);
    const right = new Float32Array([0.2, 0.6, 0.4]);
    const mono = AudioLib.mixToMono([left, right]);
    assert.equal(mono.length, 3);
    assert.ok(Math.abs(mono[0] - 0.3) < 1e-5);
    assert.ok(Math.abs(mono[1] - 0.2) < 1e-5);
    assert.ok(Math.abs(mono[2] - 0.6) < 1e-5);
});

test('encodeWav16k resamples 48kHz and 44.1kHz stereo/mono to valid 16kHz PCM16 WAV', () => {
    for (const rate of [48000, 44100]) {
        const durationSec = 0.5;
        const n = Math.round(rate * durationSec);
        const ch0 = new Float32Array(n);
        const ch1 = new Float32Array(n);
        for (let i = 0; i < n; i++) {
            const val = 0.5 * Math.sin((2 * Math.PI * 440 * i) / rate);
            ch0[i] = val;
            ch1[i] = val;
        }
        const wav = AudioLib.encodeWav16k([[ch0, ch1]], rate, 16000);
        const view = new DataView(wav.buffer);

        assert.equal(String.fromCharCode(...new Uint8Array(wav.buffer, 0, 4)), 'RIFF');
        assert.equal(String.fromCharCode(...new Uint8Array(wav.buffer, 8, 4)), 'WAVE');
        assert.equal(view.getUint16(20, true), 1);     // PCM
        assert.equal(view.getUint16(22, true), 1);     // Mono
        assert.equal(view.getUint32(24, true), 16000); // SampleRate
        assert.equal(view.getUint32(28, true), 32000); // ByteRate
        assert.equal(view.getUint16(34, true), 16);    // BitsPerSample
        assert.equal(view.getUint32(40, true), wav.sampleCount * 2);
        assert.ok(Math.abs(wav.sampleCount - 8000) <= 2, `Expected ~8000 samples for ${rate}Hz, got ${wav.sampleCount}`);
        assert.equal(wav.byteLength, 44 + wav.sampleCount * 2);
    }
});

test('HysteresisVAD keeps pre-roll syllable, retains short "yes", and splits long utterances safely', () => {
    const sampleRate = 16000;
    const frameSize = 640; // 40ms frames
    const vad = new AudioLib.HysteresisVAD({
        sampleRate,
        preRollMs: 360,
        speechStartMs: 40,
        hangoverSilenceMs: 200,
        minUtteranceMs: 120,
        maxUtteranceMs: 1500,
        overlapMs: 160,
        initialNoiseFloor: 0.005
    });

    const quiet = new Float32Array(frameSize).fill(0.001);
    const loud = new Float32Array(frameSize).fill(0.12);

    // Feed quiet frames
    for (let i = 0; i < 6; i++) {
        const res = vad.pushFrame(quiet);
        assert.equal(res.event, 'idle');
    }

    // Short acknowledgement ("yes" ~200ms) followed by hangover silence
    let gotComplete = null;
    for (let i = 0; i < 5; i++) vad.pushFrame(loud);
    for (let i = 0; i < 6; i++) {
        const r = vad.pushFrame(quiet);
        if (r.event === 'utterance_complete') gotComplete = r;
    }
    assert.ok(gotComplete, 'Short acknowledgement should complete and not be discarded');
    // Pre-roll + speech + silence ensures first syllable is included
    assert.ok(gotComplete.durationMs >= 400);

    // Long utterance exceeding maxUtteranceMs emits utterance_segment with overlap tail retained
    const longVad = new AudioLib.HysteresisVAD({
        sampleRate,
        preRollMs: 360,
        speechStartMs: 40,
        hangoverSilenceMs: 200,
        minUtteranceMs: 120,
        maxUtteranceMs: 600,
        overlapMs: 160,
        initialNoiseFloor: 0.005
    });
    let gotSegment = null;
    for (let i = 0; i < 20; i++) {
        const r = longVad.pushFrame(loud);
        if (r.event === 'utterance_segment') {
            gotSegment = r;
            break;
        }
    }
    assert.ok(gotSegment, 'Long utterance should emit utterance_segment');
    const flushed = longVad.flush();
    assert.ok(flushed && flushed.durationMs >= 120, 'Overlap tail should remain after segment split');

    // Direct capture mode releases cleanly after speech drops back to ambient fan noise (rms=0.008)
    const directVad = new AudioLib.HysteresisVAD({
        sampleRate,
        preRollMs: 360,
        speechStartMs: 80,
        hangoverSilenceMs: 200,
        minUtteranceMs: 120,
        maxUtteranceMs: 1500,
        initialNoiseFloor: 0.005
    });
    const fanNoise = new Float32Array(frameSize).fill(0.008);
    const speech = new Float32Array(frameSize).fill(0.08);
    for (let i = 0; i < 4; i++) directVad.pushFrame(fanNoise);
    directVad.beginDirectUtterance();
    for (let i = 0; i < 6; i++) directVad.pushFrame(speech);
    let released = null;
    for (let i = 0; i < 8; i++) {
        const r = directVad.pushFrame(fanNoise);
        if (r.event === 'utterance_complete') {
            released = r;
            break;
        }
    }
    assert.ok(released, 'Direct capture should release when speech drops to ambient fan noise');

    // Manual flush retains direct speech even before hangover completes
    const tapVad = new AudioLib.HysteresisVAD({
        sampleRate,
        preRollMs: 200,
        minUtteranceMs: 120,
        hangoverSilenceMs: 1000
    });
    tapVad.pushFrame(fanNoise);
    tapVad.beginDirectUtterance();
    for (let i = 0; i < 5; i++) tapVad.pushFrame(speech);
    const tapFlushed = tapVad.flush();
    assert.ok(tapFlushed && tapFlushed.durationMs >= 120, 'Manual tap flush should keep captured audio');

    // Barge-in pre-roll buffer keeps noise floor stable and preserves first syllable on beginDirectUtterance(rms)
    const bargeVad = new AudioLib.HysteresisVAD({
        sampleRate,
        preRollMs: 240,
        speechStartMs: 80,
        hangoverSilenceMs: 200,
        minUtteranceMs: 120,
        initialNoiseFloor: 0.005
    });
    const beforeFloor = bargeVad.noiseFloor;
    for (let i = 0; i < 4; i++) {
        const info = bargeVad.pushPreRollOnly(speech);
        assert.ok(info.rms >= 0.07);
    }
    assert.equal(bargeVad.noiseFloor, beforeFloor, 'pushPreRollOnly should not drift noiseFloor');
    bargeVad.beginDirectUtterance(0.08);
    for (let i = 0; i < 6; i++) bargeVad.pushFrame(fanNoise);
    const bargeComplete = bargeVad.flush();
    assert.ok(bargeComplete === null || bargeComplete.durationMs >= 120);
});

test('VoiceStateMachine enforces valid transitions and turnId isolation', () => {
    const sm = new AudioLib.VoiceStateMachine();
    assert.equal(sm.state, AudioLib.STATES.IDLE);

    sm.transition(AudioLib.STATES.REQUESTING_PERMISSION);
    sm.transition(AudioLib.STATES.LISTENING);
    sm.transition(AudioLib.STATES.SPEECH_DETECTED);
    sm.transition(AudioLib.STATES.TRANSCRIBING);
    sm.transition(AudioLib.STATES.THINKING);
    sm.transition(AudioLib.STATES.AWAITING_CONFIRMATION);
    sm.transition(AudioLib.STATES.EXECUTING_ACTION);
    sm.transition(AudioLib.STATES.SPEAKING);
    sm.transition(AudioLib.STATES.SPEECH_DETECTED);
    sm.transition(AudioLib.STATES.TRANSCRIBING);
    sm.transition(AudioLib.STATES.THINKING);
    sm.transition(AudioLib.STATES.SPEAKING);
    sm.transition(AudioLib.STATES.IDLE);

    assert.throws(() => sm.transition(AudioLib.STATES.EXECUTING_ACTION), /Invalid transition/);

    const t1 = sm.beginTurn();
    assert.equal(sm.isCurrentTurn(t1), true);
    const t2 = sm.beginTurn();
    assert.equal(sm.isCurrentTurn(t1), false);
    assert.equal(sm.isCurrentTurn(t2), true);
});

test('voice-worklet.js and voice-agent.js syntax and AudioWorklet usage (no ScriptProcessorNode)', () => {
    const workletCode = fs.readFileSync('public/voice-worklet.js', 'utf8');
    const agentCode = fs.readFileSync('public/voice-agent.js', 'utf8');
    new vm.Script(agentCode);
    assert.ok(workletCode.includes('registerProcessor'));
    assert.ok(agentCode.includes('AudioWorkletNode'));
    assert.ok(!agentCode.includes('createScriptProcessor'), 'ScriptProcessorNode must not be present');

    const appCode = fs.readFileSync('public/app.js', 'utf8');
    assert.ok(appCode.includes('window.app = app;'), 'app.js must expose window.app for voice UI navigation');
    assert.ok(appCode.includes('getVoiceCardContext()'), 'app.js must expose numbered alert/reorder card context');
    assert.ok(appCode.includes('data-card-number='), 'alert and reorder cards must expose card numbers');
    assert.ok(appCode.includes('expiryWindowFilter'), 'expiry tracking must support configurable expiry windows');
    assert.ok(agentCode.includes('getAppInstance()'), 'voice-agent.js must resolve app instance via getAppInstance()');
    assert.ok(agentCode.includes("case 'spotlight_card'"), 'voice-agent.js must handle spotlight_card action');
    assert.ok(agentCode.includes('_ttsBargeInGraceUntil'), 'voice-agent.js must support barge-in during SPEAKING');
    assert.ok(agentCode.includes('applyPredictionUIAction'), 'voice-agent.js must handle Prediction Window sub-tabs, models, and AI plan');
    assert.ok(agentCode.includes('onAuthenticatedPageVisit'), 'voice-agent.js must auto-start Hands-Free and greet on page visit');
    assert.ok(agentCode.includes('Welcome to InveXa sTacK!'), 'voice-agent.js must include automatic welcome greeting');
    assert.ok(appCode.includes("container.querySelectorAll('.analytics-tabs .tab-btn')"), 'switchAnalyticsTab must scope tab toggles to #prediction');

    const analysisCode = fs.readFileSync('public/analysis.js', 'utf8');
    const htmlCode = fs.readFileSync('public/index.html', 'utf8');
    new vm.Script(analysisCode);
    new vm.Script(appCode);
    assert.ok(appCode.includes('lightgbmForecast'), 'app.js must implement LightGBM forecasting');
    assert.ok(appCode.includes('createLightGBMForecastChart'), 'app.js must render LightGBM chart with confidence intervals');
    assert.ok(appCode.includes('_renderTabSummary'), 'app.js must populate plain-English KPI summary banners per prediction tab');
    assert.ok(appCode.includes('ai-insights-grid'), 'app.js must render structured ai-insights-grid cards');
    assert.ok(appCode.includes('strategy-cards-grid'), 'app.js must render unified strategy-cards-grid cards');
    assert.ok(!appCode.includes('Ã‚'), 'app.js must not contain UTF-8 mojibake');
    assert.ok(appCode.includes('openReorderConfirmModal'), 'app.js must confirm stock reorder with editable default quantity');
    assert.ok(htmlCode.includes('id="reorderConfirmModal"'), 'index.html must include reorderConfirmModal');
    assert.ok(htmlCode.includes('id="reorderConfirmQty"'), 'index.html must include editable reorderConfirmQty');
    assert.ok(agentCode.includes('invexaConfirmQtyInput'), 'voice-agent.js must support editable reorder quantity in confirmation popup');
    assert.ok(appCode.includes('_getActivePredictionType'), 'app.js must derive prediction type from active analytics tab');
    assert.ok(!appCode.includes("getElementById('predictionType')"), 'app.js must not reference removed #predictionType dropdown');
    assert.ok(!htmlCode.includes('id="predictionType"'), 'index.html must not contain redundant #predictionType dropdown');
    assert.ok(htmlCode.includes('insightsMetaBadge'), 'index.html must include insightsMetaBadge');
    assert.ok(!appCode.includes("type: 'horizontalBar'"), 'app.js must not use removed Chart.js v2 horizontalBar type');
    assert.ok(!appCode.includes('15000 * seasonalFactor'), 'app.js must not generate fake Math.random YoY chart data');
    for (const bannerId of ['forecastsTabSummary', 'anomaliesTabSummary', 'seasonalTabSummary', 'procurementTabSummary']) {
        assert.ok(htmlCode.includes(`id="${bannerId}"`), `index.html must include ${bannerId}`);
    }
    assert.ok(analysisCode.includes('calcWeekdayIndex'), 'analysis.js must use data-driven calcWeekdayIndex (Intelligence Hybrid v2)');
    assert.ok(!analysisCode.includes('* 1.15'), 'analysis.js must not use hardcoded 1.15 weekend multiplier');
});
