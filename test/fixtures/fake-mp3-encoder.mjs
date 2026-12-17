import { readWav } from '../../src/wav.mjs';

export const FAKE_MP3_BYTES = Buffer.from('fake-mp3-fixture');

export async function encodeFakeMp3(bytes) {
  const wav = readWav(bytes);
  const sourceFrames = wav.data.length / (wav.channels * 2);
  return {
    bytes: Buffer.from(FAKE_MP3_BYTES),
    sampleRate: wav.rate,
    channels: wav.channels,
    bitrateKbps: 64,
    sourceFrames,
    decodedFrames: sourceFrames
  };
}
