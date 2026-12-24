/* InveXa AudioWorkletProcessor — captures PCM frames off the main UI thread */
class InveXaPcmProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this._bufferSize = 2048;
        this._channels = 1;
        this._accum = [new Float32Array(this._bufferSize)];
        this._offset = 0;
        this._active = true;

        this.port.onmessage = (event) => {
            if (event.data && event.data.type === 'stop') {
                this._active = false;
            }
        };
    }

    process(inputs) {
        if (!this._active) return false;
        const input = inputs[0];
        if (!input || input.length === 0 || !input[0]) return true;

        const chCount = Math.min(2, input.length);
        const frameLen = input[0].length;

        // Ensure channel accumulator matches input channels (1 or 2)
        if (this._accum.length !== chCount) {
            this._accum = Array.from({ length: chCount }, () => new Float32Array(this._bufferSize));
            this._offset = 0;
        }

        let readIdx = 0;
        while (readIdx < frameLen) {
            const copyLen = Math.min(frameLen - readIdx, this._bufferSize - this._offset);
            for (let c = 0; c < chCount; c++) {
                this._accum[c].set(input[c].subarray(readIdx, readIdx + copyLen), this._offset);
            }
            this._offset += copyLen;
            readIdx += copyLen;

            if (this._offset >= this._bufferSize) {
                const payload = this._accum.map(buf => buf);
                const transfers = payload.map(buf => buf.buffer);
                this.port.postMessage({ type: 'pcm', channels: payload }, transfers);
                this._accum = Array.from({ length: chCount }, () => new Float32Array(this._bufferSize));
                this._offset = 0;
            }
        }
        return true;
    }
}

registerProcessor('invexa-pcm-processor', InveXaPcmProcessor);
