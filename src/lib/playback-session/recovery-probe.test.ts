import { probeRecoverySources } from './recovery-probe';

const mockInstances: Array<{
  handlers: Map<string, (event: string, data: unknown) => void>;
  destroy: jest.Mock;
  pauseBuffering: jest.Mock;
  loadSource: jest.Mock;
}> = [];

jest.mock('hls.js', () => ({
  __esModule: true,
  default: class MockHls {
    static isSupported(): boolean {
      return true;
    }
    static Events: Record<string, string> = {
      ERROR: 'hlsError',
      FRAG_LOADED: 'hlsFragLoaded',
      FRAG_BUFFERED: 'hlsFragBuffered',
    };
    handlers = new Map<string, (event: string, data: unknown) => void>();
    destroy = jest.fn();
    pauseBuffering = jest.fn();
    loadSource = jest.fn();
    attachMedia = jest.fn();

    constructor() {
      mockInstances.push(this);
    }

    on(event: string, handler: (event: string, data: unknown) => void) {
      this.handlers.set(event, handler);
    }
  },
}));

describe('probeRecoverySources', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockInstances.length = 0;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('accepts a buffered fragment whose PTS starts within keyframe tolerance of the resume position', async () => {
    const controller = new AbortController();
    const pending = probeRecoverySources(
      {
        position: 178.57,
        candidates: [
          { sourceKey: 'moduapi-94485', url: 'https://modu.test/ep.m3u8' },
        ],
      },
      controller.signal,
      4000
    );

    const instance = mockInstances[0];
    instance.handlers.get('hlsFragBuffered')?.('hlsFragBuffered', {
      frag: { type: 'main', sn: 44, start: 178.6, duration: 4 },
    });

    await expect(pending).resolves.toBe('moduapi-94485');
    expect(instance.destroy).toHaveBeenCalledTimes(1);
  });

  it('still rejects a buffered fragment far away from the resume position', async () => {
    const controller = new AbortController();
    const pending = probeRecoverySources(
      {
        position: 178.57,
        candidates: [
          { sourceKey: 'moduapi-94485', url: 'https://modu.test/ep.m3u8' },
        ],
      },
      controller.signal,
      4000
    );

    const instance = mockInstances[0];
    instance.handlers.get('hlsFragBuffered')?.('hlsFragBuffered', {
      frag: { type: 'main', sn: 0, start: 0, duration: 4 },
    });

    await expect(pending).resolves.toBeNull();
    expect(instance.destroy).toHaveBeenCalledTimes(1);
  });
});
