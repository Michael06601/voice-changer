import type { ExportFormat, VoiceSettings } from '../types';
import { renderVoice } from './render';
import { encodeWav } from './wav';

interface Sound {
  samples: Float32Array<ArrayBuffer>;
  sampleRate: number;
}

export type Job =
  | { kind: 'prepare' }
  | ({ kind: 'render'; settings: VoiceSettings } & Sound)
  | ({ kind: 'export'; format: ExportFormat } & Sound);

export type Reply =
  | { kind: 'progress'; done: number }
  | { kind: 'prepared' }
  | { kind: 'rendered'; samples: Float32Array<ArrayBuffer> }
  | { kind: 'exported'; bytes: Uint8Array<ArrayBuffer> }
  | { kind: 'error'; message: string };

const reply = (message: Reply, transfer: Transferable[] = []) => self.postMessage(message, { transfer });

self.onmessage = async (event: MessageEvent<Job>) => {
  const job = event.data;
  try {
    if (job.kind === 'prepare') {
      await import('./mp3');
      reply({ kind: 'prepared' });
    } else if (job.kind === 'render') {
      const samples = renderVoice(job.samples, job.sampleRate, job.settings, (done) => reply({ kind: 'progress', done }));
      reply({ kind: 'rendered', samples }, [samples.buffer]);
    } else {
      const bytes =
        job.format === 'wav'
          ? encodeWav(job.samples, job.sampleRate)
          : // Loaded only when wanted, so that rendering starts quickly.
            (await import('./mp3')).encodeMp3(job.samples, job.sampleRate);
      reply({ kind: 'exported', bytes }, [bytes.buffer]);
    }
  } catch (error) {
    reply({ kind: 'error', message: String(error) });
  }
};
