/* ═══════════════════════════════════════════════════════════════════════════
   InveXa AI Voice Agent — AudioWorklet + Hysteresis VAD + State Machine
   - Uses AudioWorkletNode (off-main-thread PCM capture) + 16 kHz PCM WAV
   - Explicit mic lifecycle: starts only on user action, cleans up on stop/logout
   - Turn-scoped AbortController + VoiceStateMachine prevents duplicate/stale turns
   - Server-bound PendingVoiceAction confirmations (/confirm & /cancel)
   ═══════════════════════════════════════════════════════════════════════════ */

class InveXaVoiceAgent {
    constructor() {
        const AudioLib = window.InveXaAudio;
        if (!AudioLib) {
            throw new Error('InveXaAudio utilities (voice-audio-utils.js) must be loaded before voice-agent.js');
        }
        this.AudioLib = AudioLib;
        this.sm = new AudioLib.VoiceStateMachine();
        this.STATES = AudioLib.STATES;

        this.micStream = null;
        this.audioCtx = null;
        this.captureSource = null;
        this.workletNode = null;
        this.captureZeroGain = null;
        this.vad = null;

        this.activeAbortController = null;
        this.ttsAbortController = null;
        this.currentAudio = null;
        this.lastProcessedTurnHash = '';
        this.lastProcessedAt = 0;

        this.wakeMode = localStorage.getItem('invexa_handsfree_default') !== 'off'; // Hands-free ON by default
        this.directCommandMode = false;
        this.muted = false;
        this.panelOpen = false;
        this.pendingConfirm = null;
        this.history = [];
        this.liveBubbleEl = null;
        this.activeSpotlightTimer = null;
        this.activeBannerTimer = null;
        this._workletLoadedCtx = null;
        this._lastFocusBeforeModal = null;
        this._vadMuteUntil = 0;
        this._ttsBargeInGraceUntil = 0;
        this._bargeInSpeechMs = 0;
        this._sessionStarted = false;
        this._pendingGreetingSpeech = false;
        this._pendingHandsFreeUnlock = false;
        this._gestureUnlockAttached = false;

        this.buildUI();
        this.updateWakeButtonUI();
        this.bindEvents();
        this.syncVisibility();
    }

    // ─── DOM Setup ───────────────────────────────────────────────────────────
    buildUI() {
        if (document.getElementById('invexaRoot')) return;

        const banner = document.createElement('div');
        banner.id = 'invexaActionBanner';
        banner.className = 'invexa-action-banner';
        banner.innerHTML = `<i class="fas fa-sparkles" style="color:#38bdf8;"></i><span id="invexaBannerText">InveXa working...</span>`;
        document.body.appendChild(banner);

        const confirmOverlay = document.createElement('div');
        confirmOverlay.id = 'invexaConfirmOverlay';
        confirmOverlay.className = 'invexa-confirm-overlay';
        confirmOverlay.innerHTML = `
            <div class="invexa-confirm-card" role="dialog" aria-modal="true" aria-labelledby="invexaConfirmTitle">
                <div class="invexa-confirm-head">
                    <span id="invexaConfirmBadge" class="invexa-confirm-badge">Confirmation Required</span>
                    <button type="button" class="invexa-icon-btn" id="invexaConfirmCloseBtn" aria-label="Cancel confirmation">
                        <i class="fas fa-times"></i>
                    </button>
                </div>
                <div class="invexa-confirm-body">
                    <div id="invexaConfirmTitle" class="invexa-confirm-title">Confirm Action</div>
                    <div id="invexaConfirmSummary" class="invexa-confirm-summary"></div>
                    <div id="invexaConfirmDetails" class="invexa-confirm-details"></div>
                    <div id="invexaConfirmQtyBox" class="invexa-confirm-qty-box" style="display:none;">
                        <label for="invexaConfirmQtyInput">Order Quantity (units)</label>
                        <input type="number" id="invexaConfirmQtyInput" min="1" max="100000" step="1">
                    </div>
                    <div id="invexaManualPhraseBox" class="invexa-manual-phrase-box">
                        <label for="invexaManualPhraseInput" id="invexaManualPhraseLabel">Type product name or DELETE to confirm</label>
                        <input type="text" id="invexaManualPhraseInput" autocomplete="off" placeholder="Type confirmation text...">
                    </div>
                    <div id="invexaConfirmError" class="invexa-confirm-error" role="alert"></div>
                    <div id="invexaVoiceListenHint" class="invexa-voice-listen-hint">
                        <i class="fas fa-microphone"></i>
                        <span>Say <strong>"Confirm"</strong> / <strong>"Yes"</strong> or <strong>"Cancel"</strong>, or click below.</span>
                    </div>
                    <div class="invexa-confirm-actions">
                        <button type="button" id="invexaConfirmApproveBtn" class="invexa-btn-confirm">
                            <i class="fas fa-check"></i> Confirm &amp; Execute
                        </button>
                        <button type="button" id="invexaConfirmCancelBtn" class="invexa-btn-cancel">
                            Cancel
                        </button>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(confirmOverlay);

        const root = document.createElement('div');
        root.id = 'invexaRoot';
        root.className = 'invexa-root';
        root.dataset.state = this.STATES.IDLE;
        root.innerHTML = `
            <div id="invexaPanel" class="invexa-panel" aria-label="InveXa AI Voice Assistant">
                <div class="invexa-panel-header">
                    <div class="invexa-brand">
                        <i class="fas fa-wave-square" style="color:#38bdf8;font-size:1.1rem;"></i>
                        <div>
                            <div class="invexa-brand-title">InveXa AI</div>
                            <div class="invexa-brand-sub">Utterance Whisper STT + Gemini • Alt+V</div>
                        </div>
                    </div>
                    <div class="invexa-header-actions">
                        <button type="button" id="invexaStopAllBtn" class="invexa-icon-btn" title="Stop Voice &amp; Playback" aria-label="Stop voice and playback">
                            <i class="fas fa-stop"></i>
                        </button>
                        <button type="button" id="invexaKeyBtn" class="invexa-icon-btn" title="Gemini API Key" aria-label="Configure Gemini API Key">
                            <i class="fas fa-key"></i>
                        </button>
                        <button type="button" id="invexaMuteBtn" class="invexa-icon-btn" title="Mute / Unmute Voice" aria-label="Toggle voice mute">
                            <i class="fas fa-volume-up"></i>
                        </button>
                        <button type="button" id="invexaClosePanelBtn" class="invexa-icon-btn" title="Minimize" aria-label="Minimize assistant panel">
                            <i class="fas fa-chevron-down"></i>
                        </button>
                    </div>
                </div>

                <div id="invexaKeyDrawer" class="invexa-key-drawer">
                    <input type="password" id="invexaKeyInput" placeholder="Paste Gemini API key (free at ai.google.dev)">
                    <button type="button" id="invexaKeySaveBtn" class="invexa-key-save">Save</button>
                </div>

                <div class="invexa-wave-bar">
                    <div class="invexa-bars" aria-hidden="true">
                        <span></span><span></span><span></span><span></span><span></span>
                    </div>
                    <span id="invexaLiveHint" class="invexa-live-hint">Click mic or Alt+V to start</span>
                    <div class="invexa-mode-pills">
                        <button type="button" id="invexaWakeToggleBtn" class="invexa-wake-toggle active" title="Hands-Free mode listens for 'Hey InveXa' automatically">
                            <i class="fas fa-ear-listen"></i> Hands-Free: On
                        </button>
                        <button type="button" id="invexaMicBtn" class="invexa-icon-btn" title="Start / Send Voice Command • Alt+V" aria-label="Start or send voice command">
                            <i class="fas fa-microphone"></i>
                        </button>
                    </div>
                </div>

                <div id="invexaFeed" class="invexa-feed" aria-live="polite">
                    <div class="invexa-msg assistant">
                        Hi, I'm <strong>InveXa</strong>. <strong>Hands-Free</strong> mode is enabled by default — just say <em>"Hey InveXa"</em> followed by any command, or click the mic (<strong>Alt+V</strong>).
                    </div>
                </div>

                <div class="invexa-chips">
                    <button type="button" class="invexa-chip" data-cmd="Which products are low on stock right now?">Low stock check</button>
                    <button type="button" class="invexa-chip" data-cmd="What are the top 5 revenue products over the last 30 days?">Top sellers</button>
                    <button type="button" class="invexa-chip" data-cmd="Open prediction window and run a 30 day forecast">Run forecast</button>
                    <button type="button" class="invexa-chip" data-cmd="Increase Clothing P0001 stock by 10">Restock sample</button>
                </div>

                <form id="invexaTextForm" class="invexa-input-row">
                    <input type="text" id="invexaTextInput" placeholder="Ask InveXa or type a command..." autocomplete="off">
                    <button type="submit" class="invexa-icon-btn active" title="Send" aria-label="Send message">
                        <i class="fas fa-paper-plane"></i>
                    </button>
                </form>
            </div>

            <div class="invexa-orb-wrap">
                <button type="button" id="invexaStatusPill" class="invexa-status-pill" title="Open InveXa Console (Alt+V)">
                    <span class="invexa-status-dot"></span>
                    <span id="invexaStatusLabel">InveXa</span>
                </button>
                <button type="button" id="invexaOrbBtn" class="invexa-orb" title="Click to talk to InveXa (Alt+V)" aria-label="Talk to InveXa">
                    <i class="fas fa-microphone"></i>
                </button>
            </div>
        `;
        document.body.appendChild(root);

        const savedKey = localStorage.getItem('gemini_api_key') || '';
        const keyInput = document.getElementById('invexaKeyInput');
        if (keyInput && savedKey) keyInput.value = savedKey;
    }

    bindEvents() {
        const orbBtn = document.getElementById('invexaOrbBtn');
        const statusPill = document.getElementById('invexaStatusPill');
        const closePanelBtn = document.getElementById('invexaClosePanelBtn');
        const stopAllBtn = document.getElementById('invexaStopAllBtn');
        const micBtn = document.getElementById('invexaMicBtn');
        const muteBtn = document.getElementById('invexaMuteBtn');
        const wakeBtn = document.getElementById('invexaWakeToggleBtn');
        const keyBtn = document.getElementById('invexaKeyBtn');
        const keySaveBtn = document.getElementById('invexaKeySaveBtn');
        const textForm = document.getElementById('invexaTextForm');
        const textInput = document.getElementById('invexaTextInput');

        const toggleDirectListen = () => {
            if (!this.panelOpen) this.togglePanel(true);
            if (this.sm.state === this.STATES.SPEAKING || this.sm.state === this.STATES.TRANSCRIBING || this.sm.state === this.STATES.THINKING) {
                // Barge-in: cancel previous playback/work and start listening immediately
                this.cancelActiveTurn('Interrupted by new utterance');
                this.startDirectCapture();
                return;
            }
            if (this.directCommandMode && (this.sm.state === this.STATES.LISTENING || this.sm.state === this.STATES.SPEECH_DETECTED)) {
                this.flushCurrentUtterance();
                return;
            }
            this.startDirectCapture();
        };

        orbBtn.addEventListener('click', toggleDirectListen);
        micBtn.addEventListener('click', toggleDirectListen);
        statusPill.addEventListener('click', () => this.togglePanel(!this.panelOpen));
        closePanelBtn.addEventListener('click', () => this.togglePanel(false));

        stopAllBtn.addEventListener('click', () => {
            this.wakeMode = false;
            this.updateWakeButtonUI();
            this.stopAllAndCleanup('Stopped');
        });

        keyBtn.addEventListener('click', () => {
            const drawer = document.getElementById('invexaKeyDrawer');
            drawer.classList.toggle('open');
            keyBtn.classList.toggle('active', drawer.classList.contains('open'));
        });

        keySaveBtn.addEventListener('click', () => {
            const val = document.getElementById('invexaKeyInput').value.trim();
            if (val) {
                localStorage.setItem('gemini_api_key', val);
                const gf = document.getElementById('geminiApiKey');
                if (gf) gf.value = val;
                document.getElementById('invexaKeyDrawer').classList.remove('open');
                keyBtn.classList.remove('active');
                this.addMessage('assistant', 'Gemini API key saved locally in browser storage.');
            }
        });

        muteBtn.addEventListener('click', () => {
            this.muted = !this.muted;
            muteBtn.innerHTML = this.muted ? '<i class="fas fa-volume-mute"></i>' : '<i class="fas fa-volume-up"></i>';
            muteBtn.classList.toggle('active', this.muted);
            if (this.muted) this.stopSpeaking();
        });

        wakeBtn.addEventListener('click', async () => {
            this.wakeMode = !this.wakeMode;
            localStorage.setItem('invexa_handsfree_default', this.wakeMode ? 'on' : 'off');
            this.updateWakeButtonUI();
            if (this.wakeMode) {
                this._pendingHandsFreeUnlock = false;
                const ok = await this.ensureMicrophonePipeline();
                if (ok) {
                    this.directCommandMode = false;
                    this.transitionTo(this.STATES.LISTENING, 'Hands-Free: Say "Hey InveXa"...');
                    this.addMessage('assistant', 'Hands-free listening active. Say <strong>"Hey InveXa"</strong> followed by a command.');
                } else {
                    this.wakeMode = false;
                    localStorage.setItem('invexa_handsfree_default', 'off');
                    this.updateWakeButtonUI();
                }
            } else {
                this._pendingHandsFreeUnlock = false;
                if (!this.directCommandMode && !this.pendingConfirm) {
                    this.stopAllAndCleanup('Mic stopped');
                }
                this.addMessage('assistant', 'Hands-free mode stopped. Click the mic anytime to speak.');
            }
        });

        textForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const cmd = textInput.value.trim();
            if (!cmd) return;
            textInput.value = '';
            this.processCommand(cmd);
        });

        document.querySelectorAll('.invexa-chip').forEach(chip => {
            chip.addEventListener('click', () => {
                const cmd = chip.getAttribute('data-cmd');
                if (cmd) this.processCommand(cmd);
            });
        });

        document.getElementById('invexaConfirmApproveBtn').addEventListener('click', () => this.resolveConfirmation(true));
        document.getElementById('invexaConfirmCancelBtn').addEventListener('click', () => this.resolveConfirmation(false));
        document.getElementById('invexaConfirmCloseBtn').addEventListener('click', () => this.resolveConfirmation(false));

        document.addEventListener('keydown', (e) => {
            if (!this.isAuthenticated()) return;
            if (e.altKey && e.key.toLowerCase() === 'v') {
                e.preventDefault();
                toggleDirectListen();
            } else if (this.pendingConfirm) {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    this.resolveConfirmation(false);
                } else if (e.key === 'Enter' && document.activeElement?.id !== 'invexaTextInput') {
                    if (this.pendingConfirm.requiresManualPhrase && document.activeElement?.id !== 'invexaManualPhraseInput') {
                        return;
                    }
                    e.preventDefault();
                    this.resolveConfirmation(true);
                }
            }
        });

        window.addEventListener('beforeunload', () => this.dispose());
    }

    isAuthenticated() {
        const layout = document.querySelector('.app-layout');
        return Boolean(layout && layout.classList.contains('authenticated') && localStorage.getItem('invexa_token'));
    }

    updateWakeButtonUI() {
        const wakeBtn = document.getElementById('invexaWakeToggleBtn');
        if (!wakeBtn) return;
        wakeBtn.classList.toggle('active', this.wakeMode);
        wakeBtn.innerHTML = this.wakeMode
            ? '<i class="fas fa-ear-listen"></i> Hands-Free: On'
            : '<i class="fas fa-ear-listen"></i> Hands-Free: Off';
    }

    syncVisibility() {
        const update = () => {
            const authed = this.isAuthenticated();
            document.body.classList.toggle('invexa-agent-enabled', authed);
            if (!authed) {
                this._sessionStarted = false;
                this._pendingGreetingSpeech = false;
                this._pendingHandsFreeUnlock = false;
                this.wakeMode = false;
                this.updateWakeButtonUI();
                this.dispose();
            } else if (!this._sessionStarted) {
                this._sessionStarted = true;
                this.onAuthenticatedPageVisit();
            }
        };
        update();
        const layout = document.querySelector('.app-layout');
        if (layout && typeof MutationObserver !== 'undefined') {
            new MutationObserver(update).observe(layout, { attributes: true, attributeFilter: ['class'] });
        }
    }

    armGestureUnlock() {
        if (this._gestureUnlockAttached) return;
        this._gestureUnlockAttached = true;
        const onFirstGesture = async () => {
            this._gestureUnlockAttached = false;
            document.removeEventListener('pointerdown', onFirstGesture, { capture: true });
            document.removeEventListener('keydown', onFirstGesture, { capture: true });
            if (!this.isAuthenticated()) return;

            if (this.audioCtx && this.audioCtx.state === 'suspended') {
                await this.audioCtx.resume().catch(() => {});
            }
            if (this._pendingHandsFreeUnlock && localStorage.getItem('invexa_handsfree_default') !== 'off') {
                this._pendingHandsFreeUnlock = false;
                this.wakeMode = true;
                this.updateWakeButtonUI();
                const ok = await this.ensureMicrophonePipeline({ autoStart: true });
                if (ok && this.sm.state !== this.STATES.SPEAKING) {
                    this.transitionTo(this.STATES.LISTENING, 'Hands-Free: Say "Hey InveXa"');
                }
            }
            if (this._pendingGreetingSpeech) {
                this._pendingGreetingSpeech = false;
                if ([this.STATES.IDLE, this.STATES.LISTENING].includes(this.sm.state)) {
                    const greetTurn = this.sm.beginTurn();
                    await this.speak('Welcome to InveXa sTacK!', () => this.finishIdleOrWake(false), greetTurn);
                }
            }
        };
        document.addEventListener('pointerdown', onFirstGesture, { capture: true });
        document.addEventListener('keydown', onFirstGesture, { capture: true });
    }

    async onAuthenticatedPageVisit() {
        const wantsHandsFree = localStorage.getItem('invexa_handsfree_default') !== 'off';
        this.wakeMode = wantsHandsFree;
        this.updateWakeButtonUI();

        this.addMessage('assistant', '<strong>Welcome to InveXa sTacK!</strong>');

        if (wantsHandsFree) {
            const micReady = await this.ensureMicrophonePipeline({ autoStart: true });
            if (micReady) {
                this.directCommandMode = false;
                this.transitionTo(this.STATES.LISTENING, 'Hands-Free: Say "Hey InveXa"');
            } else {
                this._pendingHandsFreeUnlock = true;
                this.armGestureUnlock();
            }
        }

        // Automatically greet the user aloud on page visit
        this._pendingGreetingSpeech = false;
        const greetTurn = this.sm.beginTurn();
        await this.speak('Welcome to InveXa sTacK!', () => this.finishIdleOrWake(false), greetTurn);
    }

    togglePanel(open) {
        this.panelOpen = open;
        const panel = document.getElementById('invexaPanel');
        if (!panel) return;
        panel.classList.toggle('open', open);
        panel.setAttribute('aria-hidden', open ? 'false' : 'true');
        if (open) {
            const feed = document.getElementById('invexaFeed');
            if (feed) feed.scrollTop = feed.scrollHeight;
        }
    }

    transitionTo(nextState, label = null) {
        try {
            this.sm.transition(nextState);
        } catch {
            // Safe recovery transition through IDLE when recovering from an interrupted branch
            this.sm.state = this.STATES.IDLE;
            if (nextState !== this.STATES.IDLE) {
                this.sm.transition(nextState);
            }
        }

        const root = document.getElementById('invexaRoot');
        if (root) root.dataset.state = nextState;

        const defaultLabels = {
            IDLE: 'InveXa',
            REQUESTING_PERMISSION: 'Allow Mic...',
            LISTENING: this.wakeMode && !this.directCommandMode ? 'Hands-Free: Say "Hey InveXa"' : 'Listening... (tap mic to send)',
            SPEECH_DETECTED: 'Speech Detected...',
            TRANSCRIBING: 'Transcribing...',
            THINKING: 'InveXa Thinking...',
            AWAITING_CONFIRMATION: 'Say Confirm or Cancel',
            EXECUTING_ACTION: 'Executing Action...',
            SPEAKING: 'Speaking...',
            STOPPING: 'Stopping...',
            ERROR: 'Error'
        };
        const resolved = label || defaultLabels[nextState] || 'InveXa';
        const statusLabel = document.getElementById('invexaStatusLabel');
        const liveHint = document.getElementById('invexaLiveHint');
        if (statusLabel) statusLabel.textContent = resolved;
        if (liveHint) liveHint.textContent = resolved;

        const micBtn = document.getElementById('invexaMicBtn');
        if (micBtn) {
            micBtn.classList.toggle('active', [this.STATES.LISTENING, this.STATES.SPEECH_DETECTED, this.STATES.AWAITING_CONFIRMATION].includes(nextState));
        }
    }

    addMessage(role, htmlText, toolsUsed = []) {
        const feed = document.getElementById('invexaFeed');
        if (!feed) return null;
        const div = document.createElement('div');
        div.className = `invexa-msg ${role}`;
        let content = htmlText;
        if (role === 'assistant' && Array.isArray(toolsUsed) && toolsUsed.length > 0) {
            const uniqueTools = [...new Set(toolsUsed)].join(', ');
            content += `<span class="invexa-tools-tag"><i class="fas fa-bolt"></i> Tools: ${this.escapeHtml(uniqueTools)}</span>`;
        }
        div.innerHTML = content;
        feed.appendChild(div);
        feed.scrollTop = feed.scrollHeight;
        return div;
    }

    setLiveBubble(text, isFinal = false) {
        const feed = document.getElementById('invexaFeed');
        if (!feed) return null;
        if (!text) {
            if (this.liveBubbleEl) {
                this.liveBubbleEl.remove();
                this.liveBubbleEl = null;
            }
            return null;
        }
        if (!this.liveBubbleEl) {
            this.liveBubbleEl = document.createElement('div');
            this.liveBubbleEl.className = 'invexa-msg user live-interim';
            feed.appendChild(this.liveBubbleEl);
        }
        this.liveBubbleEl.textContent = text;
        if (isFinal) {
            this.liveBubbleEl.classList.remove('live-interim');
            const finalized = this.liveBubbleEl;
            this.liveBubbleEl = null;
            feed.scrollTop = feed.scrollHeight;
            return finalized;
        }
        feed.scrollTop = feed.scrollHeight;
        return this.liveBubbleEl;
    }

    playTone(freq = 660, duration = 0.08) {
        try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return;
            if (!this.audioCtx || this.audioCtx.state === 'closed') this.audioCtx = new Ctx();
            if (this.audioCtx.state === 'suspended') this.audioCtx.resume().catch(() => {});
            const osc = this.audioCtx.createOscillator();
            const gain = this.audioCtx.createGain();
            osc.type = 'sine';
            osc.frequency.value = freq;
            gain.gain.setValueAtTime(0.05, this.audioCtx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, this.audioCtx.currentTime + duration);
            osc.connect(gain);
            gain.connect(this.audioCtx.destination);
            osc.start();
            osc.stop(this.audioCtx.currentTime + duration);
        } catch { }
    }

    extractWakeCommand(transcript) {
        const normalized = transcript.trim();
        const wakeRe = /(?:^|\b)(?:he+y+|hi+|ok(?:ay)?|hello|a)[,:\.\s]+(?:invexa|in\s*vexa|in\s*mexico|in\s*mexica|in\s*mexa|in\s*vegas|inexa|invixa|invexer|inveksa|in\s*extra|in\s*vector|investor|invex|invesa|invesha|invecta|invikta|envexa|invesco|nivea|in\s*vesa|in\s*vex)(?:[,:!\.\s]+(.*))?$/i;
        const m = normalized.match(wakeRe);
        if (m) return (m[1] || '').trim();

        const bareRe = /^(?:invexa|in\s*vexa|inexa|invixa|inveksa)[,:\.\s]*(.*)$/i;
        const b = normalized.match(bareRe);
        if (b) return (b[1] || '').trim();

        return null;
    }

    // ─── AudioWorklet Microphone Pipeline ─────────────────────────────────────
    async ensureMicrophonePipeline({ autoStart = false } = {}) {
        if (this.micStream && this.workletNode && this.audioCtx && this.audioCtx.state !== 'closed') {
            if (this.audioCtx.state === 'suspended') {
                if (autoStart) {
                    this.audioCtx.resume().catch(() => {});
                    this.armGestureUnlock();
                } else {
                    await this.audioCtx.resume().catch(() => {});
                }
            }
            return true;
        }

        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            if (!autoStart) {
                this.transitionTo(this.STATES.ERROR, 'Mic API unsupported');
                this.addMessage('assistant', 'Microphone access requires HTTPS or localhost in a modern browser. Type your command below.');
            }
            return false;
        }

        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx || typeof AudioWorkletNode === 'undefined') {
            if (!autoStart) {
                this.transitionTo(this.STATES.ERROR, 'AudioWorklet unsupported');
                this.addMessage('assistant', 'AudioWorklet is unavailable in this browser (use Chrome, Edge, or Firefox). You can still type commands below.');
            }
            return false;
        }

        this.transitionTo(this.STATES.REQUESTING_PERMISSION, autoStart ? 'Starting Hands-Free...' : 'Allow Mic...');
        try {
            if (!this.audioCtx || this.audioCtx.state === 'closed') {
                this.audioCtx = new Ctx();
            }
            if (this.audioCtx.state === 'suspended') {
                if (autoStart) {
                    // Do not deadlock auto-startup waiting on pre-gesture AudioContext.resume()
                    await Promise.race([
                        this.audioCtx.resume().catch(() => {}),
                        new Promise(r => setTimeout(r, 150))
                    ]);
                    if (this.audioCtx.state === 'suspended') {
                        this.armGestureUnlock();
                    }
                } else {
                    await this.audioCtx.resume();
                }
            }

            if (this._workletLoadedCtx !== this.audioCtx) {
                await this.audioCtx.audioWorklet.addModule('voice-worklet.js?v=20261220e');
                this._workletLoadedCtx = this.audioCtx;
            }

            this.micStream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    channelCount: 1,
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: true
                }
            });

            if (this.audioCtx.state === 'suspended') {
                this.audioCtx.resume().catch(() => {});
            }

            const track = this.micStream.getAudioTracks()[0];
            if (track) {
                const settings = typeof track.getSettings === 'function' ? track.getSettings() : {};
                console.log('[InveXa Audio] Active track settings:', {
                    sampleRate: this.audioCtx.sampleRate,
                    trackSampleRate: settings.sampleRate,
                    channelCount: settings.channelCount
                });
                track.onended = () => {
                    this.addMessage('assistant', 'Microphone was disconnected. Click the mic to reconnect.');
                    this.wakeMode = false;
                    this.updateWakeButtonUI();
                    this.stopAllAndCleanup('Mic disconnected');
                };
            }

            this.vad = new this.AudioLib.HysteresisVAD({
                sampleRate: this.audioCtx.sampleRate || 48000,
                preRollMs: 450,
                speechStartMs: 60,
                hangoverSilenceMs: 1150,
                minUtteranceMs: 180,
                maxUtteranceMs: 14000
            });

            const src = this.audioCtx.createMediaStreamSource(this.micStream);
            const worklet = new AudioWorkletNode(this.audioCtx, 'invexa-pcm-processor');
            const zeroGain = this.audioCtx.createGain();
            zeroGain.gain.value = 0;

            worklet.port.onmessage = (event) => {
                if (event.data && event.data.type === 'pcm') {
                    this.handleWorkletChannels(event.data.channels);
                }
            };

            src.connect(worklet);
            worklet.connect(zeroGain);
            zeroGain.connect(this.audioCtx.destination);

            this.captureSource = src;
            this.workletNode = worklet;
            this.captureZeroGain = zeroGain;
            return true;
        } catch (err) {
            this.teardownAudioGraph();
            if (autoStart) {
                this.transitionTo(this.STATES.IDLE, 'Hands-Free Ready (Click Mic)');
                this.addMessage('assistant', 'Allow microphone access or click anywhere once to start <strong>Hands-Free</strong> listening.');
                return false;
            }
            const friendly = this.classifyMicError(err);
            this.transitionTo(this.STATES.ERROR, friendly.shortLabel);
            this.addMessage('assistant', `<span style="color:#ef4444;">${this.escapeHtml(friendly.message)}</span>`);
            return false;
        }
    }

    classifyMicError(err) {
        const name = err?.name || '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
            return { shortLabel: 'Mic denied', message: 'Microphone permission was denied. Enable mic access in your browser bar or type below.' };
        }
        if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
            return { shortLabel: 'No mic found', message: 'No microphone device was detected. Connect a microphone or type below.' };
        }
        if (name === 'NotReadableError' || name === 'TrackStartError') {
            return { shortLabel: 'Mic busy', message: 'Microphone is busy in another application. Close the other app or type below.' };
        }
        return { shortLabel: 'Mic error', message: `Microphone error: ${err?.message || 'Unknown device error'}` };
    }

    teardownAudioGraph() {
        if (this.workletNode) {
            try { this.workletNode.port.postMessage({ type: 'stop' }); } catch { }
            try { this.workletNode.disconnect(); } catch { }
            this.workletNode.port.onmessage = null;
            this.workletNode = null;
        }
        if (this.captureSource) {
            try { this.captureSource.disconnect(); } catch { }
            this.captureSource = null;
        }
        if (this.captureZeroGain) {
            try { this.captureZeroGain.disconnect(); } catch { }
            this.captureZeroGain = null;
        }
        if (this.micStream) {
            this.micStream.getTracks().forEach(t => {
                t.onended = null;
                t.stop();
            });
            this.micStream = null;
        }
        if (this.vad) this.vad.reset();
        document.querySelectorAll('.invexa-bars span').forEach(b => { b.style.height = ''; });
    }

    stopAllAndCleanup(label = 'InveXa') {
        this.transitionTo(this.STATES.STOPPING, 'Stopping...');
        this.cancelActiveTurn('Stopped by user');
        this.directCommandMode = false;
        this.teardownAudioGraph();
        if (this.audioCtx && this.audioCtx.state !== 'closed') {
            this.audioCtx.close().catch(() => {});
            this.audioCtx = null;
            this._workletLoadedCtx = null;
        }
        this.setLiveBubble('');
        this.transitionTo(this.STATES.IDLE, label);
    }

    dispose() {
        this.cancelActiveTurn('Session closed');
        this.directCommandMode = false;
        this.teardownAudioGraph();
        if (this.audioCtx && this.audioCtx.state !== 'closed') {
            this.audioCtx.close().catch(() => {});
            this.audioCtx = null;
            this._workletLoadedCtx = null;
        }
        this.sm.state = this.STATES.IDLE;
    }

    async startDirectCapture() {
        this.stopSpeaking();
        this.playTone(740, 0.08);
        this._vadMuteUntil = Date.now() + 180;
        const ok = await this.ensureMicrophonePipeline();
        if (!ok) return;

        this.vad.reset();
        this.vad.beginDirectUtterance();
        this.directCommandMode = true;
        this.transitionTo(this.pendingConfirm ? this.STATES.AWAITING_CONFIRMATION : this.STATES.LISTENING);
        if (!this.pendingConfirm) {
            this.setLiveBubble('Listening... speak your command (tap mic or pause to send)');
        }
    }

    handleWorkletChannels(channels) {
        if (!this.vad) return;
        if (Date.now() < this._vadMuteUntil) return;
        if ([this.STATES.TRANSCRIBING, this.STATES.THINKING, this.STATES.EXECUTING_ACTION, this.STATES.STOPPING].includes(this.sm.state)) {
            return;
        }

        const mono = this.AudioLib.mixToMono(channels);

        // Voice barge-in: while InveXa is speaking, let the user interrupt by talking immediately
        if (this.sm.state === this.STATES.SPEAKING) {
            const { rms, frameMs } = this.vad.pushPreRollOnly(mono);
            if (Date.now() < this._ttsBargeInGraceUntil) {
                this._bargeInSpeechMs = 0;
                return;
            }
            const bargeThreshold = Math.max(0.02, Math.min(0.055, (this.vad.noiseFloor || 0.008) * 3.2));
            if (rms >= bargeThreshold) {
                this._bargeInSpeechMs += frameMs;
            } else {
                this._bargeInSpeechMs = Math.max(0, this._bargeInSpeechMs - frameMs * 0.5);
            }
            if (this._bargeInSpeechMs >= 160) {
                this._bargeInSpeechMs = 0;
                this.cancelActiveTurn('Voice barge-in while speaking');
                this.vad.resetCaptureOnly();
                this.vad.beginDirectUtterance(rms);
                this.directCommandMode = true;
                this.transitionTo(this.STATES.SPEECH_DETECTED, 'Interrupted — listening...');
                this.setLiveBubble('Listening to your new instruction...');
            }
            return;
        }

        if (!this.wakeMode && !this.directCommandMode && !this.pendingConfirm) {
            return;
        }

        const result = this.vad.pushFrame(mono);

        const bars = document.querySelectorAll('.invexa-bars span');
        if (bars.length && (this.directCommandMode || result.event === 'speech_active' || result.event === 'speech_start')) {
            const level = Math.min(18, Math.max(4, Math.round(result.rms * 320)));
            bars.forEach((b, idx) => {
                b.style.height = `${Math.max(4, Math.min(18, level - (idx % 2) * 3))}px`;
            });
        }

        if (result.event === 'speech_start') {
            if (this.sm.state === this.STATES.LISTENING) {
                this.transitionTo(this.STATES.SPEECH_DETECTED);
            }
            if (this.directCommandMode) {
                this.setLiveBubble('Speech detected... keep speaking');
            }
        } else if (result.event === 'speech_active' && this.directCommandMode && this.liveBubbleEl) {
            this.liveBubbleEl.textContent = `Recording ${(result.durationMs / 1000).toFixed(1)}s... (pause or tap mic to send)`;
        } else if (result.event === 'utterance_complete' || result.event === 'utterance_segment') {
            bars.forEach(b => { b.style.height = ''; });
            this.submitCapturedChunks(result.chunks, result.event === 'utterance_segment');
        } else if (result.event === 'discarded_short' && this.directCommandMode) {
            bars.forEach(b => { b.style.height = ''; });
            this.setLiveBubble('');
            this.directCommandMode = false;
            this.addMessage('assistant', "Didn't detect speech — click the mic and speak clearly.");
            this.finishIdleOrWake(Boolean(this.pendingConfirm));
        }
    }

    flushCurrentUtterance() {
        if (!this.vad) return;
        const flushed = this.vad.flush();
        if (!flushed) {
            this.setLiveBubble('');
            this.directCommandMode = false;
            if (!this.wakeMode && !this.pendingConfirm) {
                this.teardownAudioGraph();
                this.transitionTo(this.STATES.IDLE);
            } else {
                this.transitionTo(this.pendingConfirm ? this.STATES.AWAITING_CONFIRMATION : this.STATES.LISTENING);
            }
            return;
        }
        this.submitCapturedChunks(flushed.chunks, false);
    }

    async submitCapturedChunks(chunks, isLongSegment) {
        if (!chunks || !chunks.length) return;
        if (this.sm.state === this.STATES.TRANSCRIBING || this.sm.state === this.STATES.THINKING) return;

        const wasDirect = this.directCommandMode;
        const wasConfirming = Boolean(this.pendingConfirm);
        if (!isLongSegment) {
            this.directCommandMode = false;
        }

        const sampleRate = this.audioCtx?.sampleRate || 48000;
        const wav = this.AudioLib.encodeWav16k(chunks, sampleRate, 16000);
        if (wav.sampleCount < 1600) {
            this.setLiveBubble('');
            this.transitionTo(wasConfirming ? this.STATES.AWAITING_CONFIRMATION : (this.wakeMode ? this.STATES.LISTENING : this.STATES.IDLE));
            return;
        }

        const turnId = this.sm.beginTurn();
        this.abortInFlightRequests();
        this.activeAbortController = new AbortController();
        const signal = this.activeAbortController.signal;

        this.transitionTo(this.STATES.TRANSCRIBING);
        if (wasDirect || wasConfirming) {
            this.setLiveBubble('Transcribing utterance...');
        }

        try {
            const blob = new Blob([wav.buffer], { type: 'audio/wav' });
            const base64 = await this.blobToBase64(blob);
            const res = await this.apiFetch('/invexa-agent/transcribe', {
                method: 'POST',
                body: { audioBase64: base64, mimeType: 'audio/wav' },
                signal
            });

            if (!this.sm.isCurrentTurn(turnId)) return;

            const transcript = (res.text || '').trim();
            if (!transcript) {
                this.setLiveBubble('');
                if (wasDirect) {
                    const msg = res.audioWarning === 'silent_mic'
                        ? 'Microphone audio was silent. Check your Windows/browser input microphone selection.'
                        : "Didn't catch that clearly — click the mic and speak again.";
                    this.addMessage('assistant', msg);
                }
                this.finishIdleOrWake(wasConfirming);
                return;
            }

            // Deduplicate identical transcription bursts within 2s
            const now = Date.now();
            if (transcript === this.lastProcessedTurnHash && now - this.lastProcessedAt < 2000) {
                this.setLiveBubble('');
                this.finishIdleOrWake(wasConfirming);
                return;
            }
            this.lastProcessedTurnHash = transcript;
            this.lastProcessedAt = now;

            if (!wasDirect && !wasConfirming) {
                const cmdAfterWake = this.extractWakeCommand(transcript);
                if (cmdAfterWake === null) {
                    this.finishIdleOrWake(false);
                    return;
                }
                this.playTone(880, 0.08);
                this.togglePanel(true);

                if (cmdAfterWake.length >= 2) {
                    this.setLiveBubble(cmdAfterWake, true);
                    await this.processCommand(cmdAfterWake, { skipUserBubble: true, turnId });
                } else {
                    this.setLiveBubble('');
                    this.addMessage('user', this.escapeHtml(transcript));
                    this.addMessage('assistant', "Yes, I'm listening — go ahead.");
                    await this.startDirectCapture();
                }
                return;
            }

            const stripped = this.extractWakeCommand(transcript);
            const displayText = stripped !== null && stripped.length > 0 ? stripped : transcript;
            this.setLiveBubble(displayText, true);
            await this.processCommand(transcript, { skipUserBubble: true, turnId });
        } catch (err) {
            if (err.name === 'AbortError') return;
            this.setLiveBubble('');
            if (wasDirect || wasConfirming) {
                this.addMessage('assistant', `<span style="color:#ef4444;">Speech error: ${this.escapeHtml(err.message)}</span>`);
            }
            this.transitionTo(this.STATES.ERROR, 'STT failed');
            setTimeout(() => {
                if (this.sm.state === this.STATES.ERROR) this.finishIdleOrWake(wasConfirming);
            }, 1500);
        }
    }

    finishIdleOrWake(wasConfirming) {
        if (wasConfirming || this.pendingConfirm) {
            this.transitionTo(this.STATES.AWAITING_CONFIRMATION);
        } else if (this.wakeMode) {
            this.transitionTo(this.STATES.LISTENING);
        } else {
            this.teardownAudioGraph();
            this.transitionTo(this.STATES.IDLE);
        }
    }

    blobToBase64(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(String(reader.result || '').split(',')[1] || '');
            reader.onerror = reject;
            reader.readAsDataURL(blob);
        });
    }

    // ─── Turn Cancellation & Authenticated Fetch ─────────────────────────────
    abortInFlightRequests() {
        if (this.activeAbortController) {
            try { this.activeAbortController.abort(); } catch { }
            this.activeAbortController = null;
        }
        if (this.ttsAbortController) {
            try { this.ttsAbortController.abort(); } catch { }
            this.ttsAbortController = null;
        }
    }

    cancelActiveTurn(_reason = 'Cancelled') {
        this.sm.beginTurn(); // Invalidates any earlier turn responses
        this.abortInFlightRequests();
        this.stopSpeaking();
    }

    async apiFetch(path, { method = 'GET', body = null, signal = null, turnId = null } = {}) {
        const token = localStorage.getItem('invexa_token');
        const res = await fetch('/api' + path, {
            method,
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
                ...(turnId ? { 'X-Request-Id': turnId } : {})
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
            ...(signal ? { signal } : {})
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            const err = new Error(data.error || `Request failed (${res.status})`);
            err.status = res.status;
            throw err;
        }
        return data;
    }

    // ─── TTS Playback (Sentence-Chunked Edge-TTS + Barge-In + Fallback) ─────
    stopSpeaking() {
        this._bargeInSpeechMs = 0;
        if (this.ttsAbortController) {
            try { this.ttsAbortController.abort(); } catch { }
            this.ttsAbortController = null;
        }
        if (this.currentAudio) {
            try {
                this.currentAudio.pause();
                this.currentAudio.src = '';
                this.currentAudio = null;
            } catch { }
        }
        if (window.speechSynthesis) window.speechSynthesis.cancel();
    }

    splitSentences(text) {
        const clean = String(text || '')
            .replace(/```[\s\S]*?```/g, ' ')
            .replace(/\{[^{}]{12,}\}/g, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/[`*_~#>|]/g, ' ')
            .replace(/\b[0-9a-f]{24}\b/gi, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        if (!clean) return [];
        const parts = clean.split(/(?<=[.!?])\s+/);
        const chunks = [];
        let buf = '';
        for (const p of parts) {
            if (!p) continue;
            if ((buf + ' ' + p).trim().length <= 320) {
                buf = buf ? `${buf} ${p}` : p;
            } else {
                if (buf) chunks.push(buf);
                buf = p.slice(0, 320);
            }
        }
        if (buf) chunks.push(buf);
        return chunks;
    }

    async speak(text, onDone = null, turnId = null) {
        const activeTurn = turnId || this.sm.activeTurnId;
        const chunks = this.splitSentences(text);
        if (!chunks.length || this.muted) {
            if (onDone && (!activeTurn || this.sm.isCurrentTurn(activeTurn))) onDone();
            else this.finishIdleOrWake(Boolean(this.pendingConfirm));
            return;
        }

        this.stopSpeaking();
        this.ttsAbortController = new AbortController();
        const signal = this.ttsAbortController.signal;
        this._bargeInSpeechMs = 0;
        this._ttsBargeInGraceUntil = Date.now() + 350;
        this.transitionTo(this.STATES.SPEAKING);

        try {
            const token = localStorage.getItem('invexa_token');
            for (const chunk of chunks) {
                if (signal.aborted || (activeTurn && !this.sm.isCurrentTurn(activeTurn))) return;

                const res = await fetch('/api/invexa-agent/tts', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        ...(token ? { Authorization: `Bearer ${token}` } : {})
                    },
                    body: JSON.stringify({ text: chunk }),
                    signal
                });
                if (!res.ok) throw new Error(`TTS HTTP ${res.status}`);
                const audioBlob = await res.blob();
                if (signal.aborted || (activeTurn && !this.sm.isCurrentTurn(activeTurn))) return;

                this._ttsBargeInGraceUntil = Date.now() + 300;
                await this.playAudioBlob(audioBlob, signal);
            }
        } catch (err) {
            if (err.name === 'AbortError' || signal.aborted) return;
            if (err.name === 'NotAllowedError' && /welcome to invexa stack/i.test(text)) {
                this._pendingGreetingSpeech = true;
                this.armGestureUnlock();
                this.finishIdleOrWake(Boolean(this.pendingConfirm));
                return;
            }
            // Fallback to browser speechSynthesis only when Edge-TTS fails
            if (window.speechSynthesis) {
                await new Promise((resolve) => {
                    const utter = new SpeechSynthesisUtterance(chunks.join(' ').replace(/₹/g, 'rupees '));
                    utter.rate = 1.05;
                    utter.onend = resolve;
                    utter.onerror = resolve;
                    window.speechSynthesis.speak(utter);
                });
            }
        }

        if (activeTurn && !this.sm.isCurrentTurn(activeTurn)) return;
        if (onDone) onDone();
        else this.finishIdleOrWake(Boolean(this.pendingConfirm));
    }

    playAudioBlob(blob, signal) {
        return new Promise((resolve, reject) => {
            if (signal.aborted) return reject(new DOMException('Aborted', 'AbortError'));
            const url = URL.createObjectURL(blob);
            const audio = new Audio(url);
            this.currentAudio = audio;
            let settled = false;
            const cleanup = () => {
                if (signal && onAbort) signal.removeEventListener('abort', onAbort);
                URL.revokeObjectURL(url);
                if (this.currentAudio === audio) this.currentAudio = null;
            };
            const onAbort = () => {
                if (settled) return;
                settled = true;
                try { audio.pause(); audio.src = ''; } catch { }
                cleanup();
                reject(new DOMException('Aborted', 'AbortError'));
            };
            if (signal) signal.addEventListener('abort', onAbort, { once: true });
            audio.onended = () => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve();
            };
            audio.onerror = () => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(new Error('Audio playback failed'));
            };
            audio.play().catch((err) => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(err);
            });
        });
    }

    // ─── Core Command Pipeline -> Python Tool-Calling Agent ──────────────────
    async processCommand(rawText, { skipUserBubble = false, turnId = null } = {}) {
        let text = rawText.trim();
        if (!text) return;

        // If user submits a new command while InveXa is speaking/thinking, interrupt immediately
        if (!turnId && [this.STATES.SPEAKING, this.STATES.THINKING, this.STATES.TRANSCRIBING].includes(this.sm.state)) {
            this.cancelActiveTurn('Interrupted by new instruction');
        } else {
            this.stopSpeaking();
        }

        // If confirmation modal is active, treat voice as Confirm / Cancel
        if (this.pendingConfirm) {
            if (!skipUserBubble) this.addMessage('user', this.escapeHtml(text));
            if (/\b(confirm|yes|yeah|yep|proceed|approve|do it|go ahead|ok|okay|sure|execute)\b/i.test(text)) {
                if (this.pendingConfirm.requiresManualPhrase) {
                    const errEl = document.getElementById('invexaConfirmError');
                    if (errEl) {
                        errEl.textContent = `Deletion requires typing "${this.pendingConfirm.expectedConfirmationText}" or "DELETE" manually.`;
                        errEl.style.display = 'block';
                    }
                    document.getElementById('invexaManualPhraseInput')?.focus();
                    this.speak('Deletion requires typing the confirmation phrase manually on screen.');
                    return;
                }
                this.resolveConfirmation(true);
                return;
            }
            if (/\b(cancel|no|nope|stop|abort|reject|don't|dont|never mind)\b/i.test(text)) {
                this.resolveConfirmation(false);
                return;
            }
            this.speak('Please say confirm or cancel, or click a button on screen.');
            return;
        }

        const wakeStripped = this.extractWakeCommand(text);
        if (wakeStripped !== null) {
            if (!wakeStripped) {
                this.togglePanel(true);
                if (!skipUserBubble) this.addMessage('user', this.escapeHtml(text));
                this.addMessage('assistant', "Yes, I'm listening — go ahead.");
                await this.startDirectCapture();
                return;
            }
            text = wakeStripped;
        }

        // Handle bare stop-speaking commands silently without starting another TTS reply
        if (/^(?:stop(?:\s+(?:speaking|talking|now))?|be\s+quiet|quiet|shut\s+up|hush|never\s*mind)[.!?]*$/i.test(text)) {
            this.cancelActiveTurn('Stopped speaking by user');
            this.togglePanel(true);
            if (!skipUserBubble) this.addMessage('user', this.escapeHtml(text));
            this.addMessage('assistant', 'Okay, stopped.');
            this.finishIdleOrWake(false);
            return;
        }

        const activeTurnId = turnId || this.sm.beginTurn();
        if (!turnId) {
            this.abortInFlightRequests();
            this.activeAbortController = new AbortController();
        }
        const signal = this.activeAbortController ? this.activeAbortController.signal : undefined;

        this.togglePanel(true);
        if (!skipUserBubble) this.addMessage('user', this.escapeHtml(text));
        this.transitionTo(this.STATES.THINKING);

        try {
            const geminiApiKey = localStorage.getItem('gemini_api_key')
                || document.getElementById('invexaKeyInput')?.value?.trim()
                || document.getElementById('geminiApiKey')?.value?.trim()
                || '';
            const appInstance = this.getAppInstance();
            const uiContext = appInstance && typeof appInstance.getVoiceCardContext === 'function'
                ? appInstance.getVoiceCardContext()
                : null;

            const result = await this.apiFetch('/invexa-agent/chat', {
                method: 'POST',
                turnId: activeTurnId,
                signal,
                body: {
                    message: text,
                    turnId: activeTurnId,
                    geminiApiKey,
                    history: this.history.slice(-8),
                    uiContext
                }
            });

            if (!this.sm.isCurrentTurn(activeTurnId)) return;

            if (result.needsApiKey) {
                const drawer = document.getElementById('invexaKeyDrawer');
                const keyBtn = document.getElementById('invexaKeyBtn');
                if (drawer) drawer.classList.add('open');
                if (keyBtn) keyBtn.classList.add('active');
            }

            if (Array.isArray(result.uiActions)) {
                for (const action of result.uiActions) {
                    this.applyUIAction(action);
                }
            }

            this.history.push({ role: 'user', text });
            this.history.push({ role: 'assistant', text: result.reply || 'Done.' });

            if (result.pendingConfirmation) {
                this.openConfirmationModal(result.pendingConfirmation, result.reply, result.toolsUsed || [], activeTurnId);
                return;
            }

            const reply = result.reply || 'Done.';
            this.addMessage('assistant', this.escapeHtml(reply), result.toolsUsed || []);
            await this.speak(reply, null, activeTurnId);
        } catch (err) {
            if (err.name === 'AbortError') return;
            console.error('[InveXa Agent Error]', err);
            const msg = `Error: ${err.message}`;
            this.addMessage('assistant', `<span style="color:#ef4444;">${this.escapeHtml(msg)}</span>`);
            this.transitionTo(this.STATES.ERROR, 'Error');
            await this.speak(msg, () => this.finishIdleOrWake(false), activeTurnId);
        }
    }

    // ─── Allowlisted SkyDive Live UI Choreography ────────────────────────────
    getAppInstance() {
        return window.app || (typeof app !== 'undefined' ? app : null);
    }

    showBanner(text, duration = 3500) {
        const banner = document.getElementById('invexaActionBanner');
        const label = document.getElementById('invexaBannerText');
        if (!banner || !label) return;
        label.textContent = text;
        banner.classList.add('open');
        clearTimeout(this.activeBannerTimer);
        this.activeBannerTimer = setTimeout(() => banner.classList.remove('open'), duration);
    }

    spotlight(targetOrSelector, bannerText = null) {
        document.querySelectorAll('.invexa-spotlight').forEach(el => el.classList.remove('invexa-spotlight'));
        const el = typeof targetOrSelector === 'string'
            ? document.querySelector(targetOrSelector)
            : targetOrSelector;
        if (!el) return;
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('invexa-spotlight');
        if (bannerText) this.showBanner(bannerText);
        clearTimeout(this.activeSpotlightTimer);
        this.activeSpotlightTimer = setTimeout(() => el.classList.remove('invexa-spotlight'), 2800);
    }

    goToSection(sectionName) {
        const allowedSections = new Set([
            'dashboard', 'products', 'alerts', 'reorder', 'expiry',
            'categories', 'suppliers', 'salesprofit', 'valuation', 'prediction', 'intelligence'
        ]);
        const appInstance = this.getAppInstance();
        if (!appInstance || !allowedSections.has(sectionName)) return false;
        const navLink = document.querySelector(`.sidebar-nav .nav-link[data-section="${sectionName}"]`);
        const navItem = navLink ? navLink.closest('li') : null;
        if (navItem && navItem.style.display === 'none') {
            this.showBanner('InveXa: This section is restricted for your role.');
            return false;
        }
        if (typeof appInstance.closeAllModals === 'function') {
            appInstance.closeAllModals();
        }
        appInstance.showSection(sectionName);
        if (navLink) appInstance.updateActiveNavLink(navLink);
        const mainContent = document.querySelector('.main-content');
        if (mainContent && typeof mainContent.scrollTo === 'function') {
            mainContent.scrollTo({ top: 0, behavior: 'smooth' });
        }
        this.showBanner(`InveXa: Opened ${navLink ? navLink.textContent.replace(/\s+/g, ' ').trim() : sectionName}`);
        return true;
    }

    async applyPredictionUIAction(action, appInstance) {
        if (!this.goToSection('prediction')) return;

        const periodEl = document.getElementById('predictionPeriod');
        const aggEl = document.getElementById('aggregationLevel');
        const modelEl = document.getElementById('forecastModel');

        if (periodEl && action.period) {
            const requested = parseInt(action.period, 10) || 30;
            const validPeriods = [7, 30, 90, 180];
            const nearest = validPeriods.reduce((best, p) => (Math.abs(p - requested) < Math.abs(best - requested) ? p : best), 30);
            periodEl.value = String(nearest);
        }
        if (aggEl && ['daily', 'weekly', 'monthly', 'quarterly'].includes(action.aggregation)) {
            aggEl.value = action.aggregation;
        }
        if (modelEl && ['lightgbm', 'linear', 'sarima', 'exponential'].includes(action.model)) {
            const resolvedModel = action.model === 'exponential' ? 'sarima' : action.model;
            modelEl.value = resolvedModel;
            localStorage.setItem('invexa_forecast_model', resolvedModel);
        }

        const typeToTab = {
            sales: 'forecasts',
            inventory: 'forecasts',
            seasonal: 'seasonal',
            anomaly: 'anomalies',
            procurement: 'procurement'
        };
        const targetSubTab = action.generateBusinessPlan
            ? 'strategy'
            : (action.subTab || typeToTab[action.predictionType] || null);
        if (targetSubTab && typeof appInstance.switchAnalyticsTab === 'function') {
            appInstance.switchAnalyticsTab(targetSubTab);
        }

        const btn = document.getElementById('runPredictionsBtn');
        if (action.runAnalytics !== false && typeof appInstance.runAdvancedAnalytics === 'function') {
            this.spotlight(modelEl || btn || '#prediction', 'InveXa: Running Prediction Analytics...');
            await appInstance.runAdvancedAnalytics();
        }

        if (action.generateBusinessPlan && typeof appInstance.generateAIStrategy === 'function') {
            if (typeof appInstance.switchAnalyticsTab === 'function') {
                appInstance.switchAnalyticsTab('strategy');
            }
            const planKeyEl = document.getElementById('geminiApiKey');
            const agentKey = document.getElementById('invexaKeyInput')?.value?.trim() || localStorage.getItem('gemini_api_key') || '';
            if (planKeyEl && !planKeyEl.value && agentKey) {
                planKeyEl.value = agentKey;
            }
            const planBtn = document.getElementById('aiStrategyBtn');
            const planOut = document.getElementById('aiStrategyOutput');
            this.spotlight(planOut || planBtn, 'InveXa: Generating AI Business Plan...');
            await appInstance.generateAIStrategy();
        } else if (targetSubTab) {
            const tabEl = document.getElementById(`${targetSubTab}-tab`);
            if (tabEl) this.spotlight(tabEl);
        }
    }

    applyUIAction(action) {
        const appInstance = this.getAppInstance();
        if (!action || !appInstance) return;
        switch (action.type) {
            case 'navigate': {
                if (this.goToSection(action.section)) {
                    if (action.section === 'prediction' && action.subTab && typeof appInstance.switchAnalyticsTab === 'function') {
                        appInstance.switchAnalyticsTab(action.subTab);
                        const tabEl = document.getElementById(`${action.subTab}-tab`);
                        const tabBtn = document.querySelector(`#prediction .analytics-tabs .tab-btn[data-tab="${action.subTab}"]`);
                        this.spotlight(tabEl || tabBtn || '#prediction', `InveXa: Opened ${tabBtn ? tabBtn.textContent.trim() : action.subTab} in Prediction Window`);
                        if (!appInstance.realSalesTimeSeries && typeof appInstance.runAdvancedAnalytics === 'function') {
                            appInstance.runAdvancedAnalytics();
                        }
                    } else {
                        const secEl = document.getElementById(action.section);
                        if (secEl) this.spotlight(secEl.querySelector('.section-header') || secEl);
                    }
                }
                break;
            }
            case 'spotlight_card': {
                const sec = action.section === 'alerts' ? 'alerts' : 'reorder';
                if (this.goToSection(sec)) {
                    const cardNum = parseInt(action.cardNumber, 10);
                    const cls = sec === 'alerts' ? '.alert-item' : '.reorder-item';
                    let cardEl = Number.isFinite(cardNum)
                        ? document.querySelector(`${cls}[data-card-number="${cardNum}"]`)
                        : null;
                    if (!cardEl && action.productId) {
                        cardEl = document.querySelector(`${cls}[data-product-id="${String(action.productId)}"]`);
                    }
                    if (cardEl) {
                        this.spotlight(cardEl, action.label || `InveXa: Highlighted Card #${cardNum || ''}`.trim());
                    }
                }
                break;
            }
            case 'filter_products': {
                this.goToSection('products');
                const searchEl = document.getElementById('productSearch');
                const catEl = document.getElementById('categoryFilter');
                const stockEl = document.getElementById('stockFilter');
                if (searchEl && action.search !== undefined) searchEl.value = String(action.search).slice(0, 120);
                if (catEl && action.category !== undefined) catEl.value = String(action.category).slice(0, 80);
                if (stockEl && action.stockStatus !== undefined) {
                    const allowedStatuses = new Set(['', 'low', 'out', 'medium', 'high']);
                    stockEl.value = allowedStatuses.has(action.stockStatus) ? action.stockStatus : '';
                }
                appInstance.filterProducts();
                const firstRow = document.querySelector('#productsTableBody tr');
                this.spotlight(firstRow || searchEl, 'InveXa: Updated live inventory filters');
                break;
            }
            case 'set_theme': {
                if (typeof setTheme === 'function' && ['dark', 'light', 'toggle'].includes(action.theme)) {
                    const current = document.documentElement.getAttribute('data-theme') || 'dark';
                    const next = action.theme === 'toggle' ? (current === 'dark' ? 'light' : 'dark') : action.theme;
                    setTheme(next);
                    this.showBanner(`InveXa: Switched to ${next} theme`);
                }
                break;
            }
            case 'run_forecast': {
                this.applyPredictionUIAction(action, appInstance);
                break;
            }
            case 'prefill_stock_adjust': {
                this.goToSection('products');
                appInstance.showStockAdjustModal();
                const prodSel = document.getElementById('adjustProduct');
                const typeSel = document.getElementById('adjustmentType');
                const qtyInp = document.getElementById('adjustmentQuantity');
                const reasonSel = document.getElementById('adjustmentReason');
                if (prodSel) { prodSel.value = action.productId; appInstance.updateStockDisplay(action.productId); }
                if (typeSel) typeSel.value = action.adjustmentType;
                if (qtyInp) qtyInp.value = Math.max(0, parseInt(action.quantity, 10) || 0);
                if (reasonSel) reasonSel.value = action.reason || 'recount';
                this.showBanner('InveXa: Pre-filled Stock Adjustment form');
                break;
            }
            case 'prefill_sale': {
                appInstance.showSaleModal();
                const items = Array.isArray(action.items) ? action.items.slice(0, 25) : [];
                const container = document.getElementById('saleItems');
                if (container && items.length > 0) {
                    while (container.querySelectorAll('.sale-item').length < items.length) {
                        appInstance.addSaleItem();
                    }
                    const rows = container.querySelectorAll('.sale-item');
                    items.forEach((it, idx) => {
                        const row = rows[idx];
                        if (!row) return;
                        const prodSel = row.querySelector('.sale-product');
                        const qtyInp = row.querySelector('.sale-quantity');
                        const priceInp = row.querySelector('.sale-price');
                        if (prodSel) prodSel.value = it.productId;
                        if (qtyInp) qtyInp.value = Math.max(1, parseInt(it.quantity, 10) || 1);
                        if (priceInp) priceInp.value = it.price;
                        appInstance.updateSaleItemSubtotal(row);
                    });
                }
                this.showBanner('InveXa: Pre-filled Sale form');
                break;
            }
            case 'prefill_create_product': {
                this.goToSection('products');
                appInstance.showProductModal();
                const p = action.product || {};
                const map = {
                    productName: p.name,
                    productCategory: p.category,
                    productStock: p.currentStock,
                    productMinStock: p.minimumStock,
                    productMaxStock: p.maxStock,
                    productCostPrice: p.costPrice,
                    productSellingPrice: p.sellingPrice,
                    productSupplier: p.supplier,
                    productExpiry: p.expiryDate,
                    productBatch: p.batchNumber,
                    productLocation: p.location
                };
                Object.entries(map).forEach(([id, val]) => {
                    const el = document.getElementById(id);
                    if (el && val !== undefined) el.value = val;
                });
                this.showBanner(`InveXa: Pre-filled Add Product for ${p.name || ''}`);
                break;
            }
        }
    }

    // ─── Action-Bound Confirmation Popup + Server Execution ──────────────────
    openConfirmationModal(conf, spokenIntro, toolsUsed, turnId) {
        this._lastFocusBeforeModal = document.activeElement;
        const overlay = document.getElementById('invexaConfirmOverlay');
        const badge = document.getElementById('invexaConfirmBadge');
        const title = document.getElementById('invexaConfirmTitle');
        const summary = document.getElementById('invexaConfirmSummary');
        const details = document.getElementById('invexaConfirmDetails');
        const qtyBox = document.getElementById('invexaConfirmQtyBox');
        const qtyInput = document.getElementById('invexaConfirmQtyInput');
        const approveBtn = document.getElementById('invexaConfirmApproveBtn');
        const phraseBox = document.getElementById('invexaManualPhraseBox');
        const phraseLabel = document.getElementById('invexaManualPhraseLabel');
        const phraseInput = document.getElementById('invexaManualPhraseInput');
        const voiceHint = document.getElementById('invexaVoiceListenHint');
        const errEl = document.getElementById('invexaConfirmError');

        badge.textContent = conf.badge || 'Confirmation Required';
        badge.classList.toggle('danger', Boolean(conf.danger));
        approveBtn.classList.toggle('danger', Boolean(conf.danger));
        approveBtn.disabled = false;
        approveBtn.innerHTML = '<i class="fas fa-check"></i> Confirm &amp; Execute';
        errEl.style.display = 'none';
        errEl.textContent = '';

        title.textContent = conf.title;
        summary.textContent = conf.summary;
        details.innerHTML = (conf.details || []).map(([k, v]) => `
            <div class="invexa-detail-row">
                <span>${this.escapeHtml(String(k))}</span>
                <strong>${this.escapeHtml(String(v))}</strong>
            </div>
        `).join('');

        if (qtyBox && qtyInput) {
            const hasEditableQty = ['reorder_email', 'voice_call'].includes(conf.action)
                && Number.isFinite(Number(conf.editableQuantity))
                && Number(conf.editableQuantity) > 0;
            if (hasEditableQty) {
                qtyBox.style.display = 'flex';
                qtyInput.value = String(parseInt(conf.editableQuantity, 10));
            } else {
                qtyBox.style.display = 'none';
                qtyInput.value = '';
            }
        }

        if (conf.requiresManualPhrase) {
            phraseBox.classList.add('open');
            phraseLabel.textContent = `Type "${conf.expectedConfirmationText}" or "DELETE" to confirm:`;
            phraseInput.value = '';
            voiceHint.style.display = 'none';
        } else {
            phraseBox.classList.remove('open');
            phraseInput.value = '';
            voiceHint.style.display = 'flex';
        }

        this.pendingConfirm = conf;
        this.transitionTo(this.STATES.AWAITING_CONFIRMATION);
        overlay.classList.add('open');
        setTimeout(() => {
            (conf.requiresManualPhrase ? phraseInput : approveBtn).focus();
        }, 40);

        const promptText = spokenIntro || (conf.requiresManualPhrase
            ? `${conf.summary} Please confirm manually on screen.`
            : `${conf.summary} Say confirm to proceed, or cancel.`);
        this.addMessage('assistant', `<strong>Confirmation needed:</strong> ${this.escapeHtml(conf.summary)}`, toolsUsed);

        this.speak(promptText, async () => {
            if (this.pendingConfirm && !conf.requiresManualPhrase) {
                if (this.micStream || this.wakeMode) {
                    this.directCommandMode = true;
                    this.transitionTo(this.STATES.AWAITING_CONFIRMATION);
                }
            }
        }, turnId);
    }

    async resolveConfirmation(approved) {
        const conf = this.pendingConfirm;
        if (!conf) return;

        const overlay = document.getElementById('invexaConfirmOverlay');
        const approveBtn = document.getElementById('invexaConfirmApproveBtn');
        const phraseInput = document.getElementById('invexaManualPhraseInput');
        const qtyBox = document.getElementById('invexaConfirmQtyBox');
        const qtyInput = document.getElementById('invexaConfirmQtyInput');
        const errEl = document.getElementById('invexaConfirmError');

        if (!approved) {
            this.pendingConfirm = null;
            this.directCommandMode = false;
            overlay.classList.remove('open');
            this.getAppInstance()?.closeAllModals();
            try {
                await this.apiFetch('/invexa-agent/cancel', {
                    method: 'POST',
                    body: { pendingActionId: conf.pendingActionId }
                });
            } catch { }
            this.addMessage('assistant', 'Action cancelled.');
            this.speak('Action cancelled.');
            if (this._lastFocusBeforeModal && typeof this._lastFocusBeforeModal.focus === 'function') {
                this._lastFocusBeforeModal.focus();
            }
            return;
        }

        const manualPhrase = conf.requiresManualPhrase ? (phraseInput?.value || '').trim() : '';
        if (conf.requiresManualPhrase && !manualPhrase) {
            errEl.textContent = `Please type "${conf.expectedConfirmationText}" or "DELETE" to continue.`;
            errEl.style.display = 'block';
            phraseInput?.focus();
            return;
        }

        let overrideQuantity;
        if (['reorder_email', 'voice_call'].includes(conf.action) && qtyBox && qtyBox.style.display !== 'none' && qtyInput) {
            const parsedQty = parseInt(qtyInput.value, 10);
            if (!Number.isFinite(parsedQty) || parsedQty < 1 || parsedQty > 100000) {
                errEl.textContent = 'Order quantity must be between 1 and 100,000 units.';
                errEl.style.display = 'block';
                qtyInput.focus();
                return;
            }
            overrideQuantity = parsedQty;
        }

        this.pendingConfirm = null;
        this.directCommandMode = false;
        this.stopSpeaking();

        try {
            approveBtn.disabled = true;
            approveBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Executing...';
            this.transitionTo(this.STATES.EXECUTING_ACTION);

            const bodyPayload = {
                pendingActionId: conf.pendingActionId,
                turnId: conf.turnId,
                manualPhrase
            };
            if (overrideQuantity !== undefined) {
                bodyPayload.overrideQuantity = overrideQuantity;
            }

            const res = await this.apiFetch('/invexa-agent/confirm', {
                method: 'POST',
                turnId: conf.turnId,
                body: bodyPayload
            });

            overlay.classList.remove('open');
            await this.handlePostExecutionUI(res);
            const reply = res.reply || 'Action executed.';
            this.addMessage('assistant', `<i class="fas fa-check-circle" style="color:#22c55e;"></i> ${this.escapeHtml(reply)}`);
            this.speak(reply);
        } catch (err) {
            // If backend requires manual phrase or returned 400 validation, reopen cleanly
            if (err.status === 400 && conf.requiresManualPhrase) {
                this.pendingConfirm = conf;
                approveBtn.disabled = false;
                approveBtn.innerHTML = '<i class="fas fa-check"></i> Confirm &amp; Execute';
                errEl.textContent = err.message;
                errEl.style.display = 'block';
                this.transitionTo(this.STATES.AWAITING_CONFIRMATION);
                return;
            }
            overlay.classList.remove('open');
            const appInstance = this.getAppInstance();
            appInstance?.closeAllModals();
            const msg = `Execution failed: ${err.message}`;
            this.addMessage('assistant', `<span style="color:#ef4444;">${this.escapeHtml(msg)}</span>`);
            appInstance?.showNotification(msg, 'error');
            this.transitionTo(this.STATES.ERROR, 'Execution failed');
            this.speak(msg, () => this.finishIdleOrWake(false));
        } finally {
            if (this._lastFocusBeforeModal && typeof this._lastFocusBeforeModal.focus === 'function') {
                this._lastFocusBeforeModal.focus();
            }
        }
    }

    async handlePostExecutionUI(res) {
        const appInstance = this.getAppInstance();
        if (!appInstance) return;
        appInstance.closeAllModals();
        if (res.action === 'record_sale' && res.sale) {
            appInstance.showInvoice(res.sale);
            await appInstance.refreshAllData();
            this.showBanner(`InveXa: Sale recorded ₹${Number(res.sale.totalAmount || 0).toFixed(2)}`);
            return;
        }
        if (res.action === 'reorder_email' || res.action === 'voice_call') {
            appInstance.showNotification(res.message || 'Reorder request processed!', 'success');
            await appInstance.refreshAllData();
            this.showBanner(`InveXa: ${res.reply || 'Reorder dispatched'}`);
            return;
        }
        await appInstance.refreshAllData();
        if (res.productName && (res.action === 'adjust_stock' || res.action === 'create_product')) {
            const searchEl = document.getElementById('productSearch');
            if (searchEl) { searchEl.value = res.productName; appInstance.filterProducts(); }
            const row = document.querySelector('#productsTableBody tr');
            if (row) this.spotlight(row, `InveXa: ${res.reply}`);
        } else if (res.action === 'delete_product') {
            this.showBanner(`InveXa: Deleted ${res.productName || 'product'}`);
        }
    }

    escapeHtml(str) {
        return String(str).replace(/[&<>"']/g, ch => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[ch]));
    }
}

document.addEventListener('DOMContentLoaded', () => {
    window.invexaAgent = new InveXaVoiceAgent();
});
