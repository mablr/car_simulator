import { CarVoice, SILENT, type EngineProfile, type SoundState } from './voice';

// The audio thread has its own globals, which TypeScript's browser types leave out
declare const sampleRate: number;
declare function registerProcessor(name: string, processor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

type WorkletMessage = SoundState | { type: 'profile'; profile: EngineProfile };

registerProcessor(
  'car',
  class extends AudioWorkletProcessor {
    private readonly voice = new CarVoice(sampleRate);
    private state: SoundState = { ...SILENT };

    constructor() {
      super();
      this.port.onmessage = (e: MessageEvent<WorkletMessage>) => {
        const data = e.data;
        if (!data) return;
        if ('type' in data && data.type === 'profile') {
          this.state.profile = data.profile;
        } else {
          this.state = data as SoundState;
        }
      };
    }

    process(_: Float32Array[][], [[out]]: Float32Array[][]) {
      if (out) this.voice.render(out, this.state);
      return true;
    }
  },
);
