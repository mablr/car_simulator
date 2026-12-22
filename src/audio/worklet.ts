import { CarVoice, SILENT, type SoundState } from './voice';

// The audio thread has its own globals, which TypeScript's browser types leave out
declare const sampleRate: number;
declare function registerProcessor(name: string, processor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

registerProcessor('car', class extends AudioWorkletProcessor {
  private readonly voice = new CarVoice(sampleRate);
  private state: SoundState = SILENT;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<SoundState>) => (this.state = e.data);
  }

  process(_: Float32Array[][], [[out]]: Float32Array[][]) {
    this.voice.render(out, this.state);
    return true;
  }
});
