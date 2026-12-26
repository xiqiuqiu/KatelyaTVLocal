import { createPlaybackQoeObserver } from './playback-qoe.client';
import { playbackQoeRecordSchema } from './playback-quality';

function setup(testSession = false) {
  const publish = jest.fn();
  let position = 0;
  const qoe = createPlaybackQoeObserver(publish, Date.now);
  qoe.start({ sessionId: 'session-1', testSession });
  const play = (seconds: number) => {
    qoe.progress(position, 1);
    for (let elapsed = 0; elapsed < seconds; elapsed++) {
      jest.advanceTimersByTime(1000);
      qoe.progress(++position, 1);
    }
  };
  return { qoe, play, publish };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('counts only actual active progress toward a five-minute clean visit', () => {
  const { qoe, play, publish } = setup();
  play(100);
  qoe.suspend();
  jest.advanceTimersByTime(600_000);
  play(199);
  expect(publish).not.toHaveBeenCalled();
  play(1);
  expect(publish).toHaveBeenLastCalledWith(
    expect.objectContaining({
      visit: 1,
      testSession: false,
      uninterrupted: true,
    }),
    'qoe.uninterrupted'
  );
  qoe.nextEpisode();
  qoe.interrupt();
  expect(publish).toHaveBeenCalledTimes(1);
});

it('credits sustained recovery, times out a separate failure and keeps the test flag', () => {
  const { qoe, play, publish } = setup(true);
  qoe.interrupt();
  expect(publish).not.toHaveBeenCalled();
  play(2);
  qoe.interrupt();
  qoe.interrupt();
  play(2);
  expect(publish).toHaveBeenCalledTimes(1);
  play(1);
  expect(publish).toHaveBeenLastCalledWith(
    expect.objectContaining({
      testSession: true,
      uninterrupted: false,
      recovered: 1,
      failed: 0,
    }),
    'qoe.recovered'
  );
  qoe.interrupt();
  jest.advanceTimersByTime(30_000);
  expect(publish).toHaveBeenLastCalledWith(
    expect.objectContaining({ recovered: 1, failed: 1 }),
    'qoe.recovery-failed'
  );
  const settledCount = publish.mock.calls.length;
  qoe.interrupt();
  jest.advanceTimersByTime(30_000);
  expect(publish).toHaveBeenCalledTimes(settledCount);
});

it('does not credit a seek jump or censor user interruption as a recovery failure', () => {
  const { qoe, play, publish } = setup();
  play(2);
  qoe.interrupt();
  play(2);
  jest.advanceTimersByTime(500);
  qoe.progress(100, 1);
  jest.advanceTimersByTime(1000);
  qoe.progress(101, 1);
  qoe.suspend();
  jest.advanceTimersByTime(31_000);
  expect(publish).toHaveBeenCalledTimes(1);
});

it('credits an attributed title once after five actual minutes across interruptions and episodes', () => {
  const watched = jest.fn();
  const { qoe, play } = setup(true);
  qoe.start({ sessionId: 'clicked', testSession: true }, watched);
  play(120);
  qoe.interrupt();
  jest.advanceTimersByTime(60_000);
  play(30);
  qoe.suspend();
  jest.advanceTimersByTime(600_000);
  qoe.nextEpisode();
  play(149);
  expect(watched).not.toHaveBeenCalled();
  play(101);
  expect(watched).toHaveBeenCalledTimes(1);
});

it('attributes troubled source A as source_fault when switched source B plays cleanly for 15s', () => {
  const publish = jest.fn();
  let position = 0;
  const qoe = createPlaybackQoeObserver(publish, Date.now);
  qoe.start({
    sessionId: 'session-ab-fault',
    testSession: false,
    sourceKey: 'srcA-100',
  });
  const play = (seconds: number) => {
    qoe.progress(position, 1);
    for (let elapsed = 0; elapsed < seconds; elapsed++) {
      jest.advanceTimersByTime(1000);
      qoe.progress(++position, 1);
    }
  };

  play(5);
  qoe.interrupt();
  expect(publish).toHaveBeenLastCalledWith(
    expect.objectContaining({
      visit: 1,
      seq: 1,
      uninterrupted: false,
      sourceKey: 'srcA-100',
      attribution: 'single',
    }),
    'qoe.interrupted'
  );

  // Switch to source B while A's recovery is unsettled -> settles A as failed on visit 1, starts visit 2
  qoe.setSource('srcB-200');
  expect(publish).toHaveBeenLastCalledWith(
    expect.objectContaining({
      visit: 1,
      seq: 2,
      failed: 1,
      sourceKey: 'srcA-100',
      attribution: 'single',
    }),
    'qoe.recovery-failed'
  );

  play(14);
  expect(publish).toHaveBeenCalledTimes(2);
  play(1);
  expect(publish).toHaveBeenLastCalledWith(
    expect.objectContaining({
      visit: 1,
      seq: 3,
      uninterrupted: false,
      failed: 1,
      sourceKey: 'srcA-100',
      attribution: 'source_fault',
    }),
    'qoe.attributed'
  );

  // All emitted records must pass strict schema validation.
  for (const [record] of publish.mock.calls) {
    expect(() => playbackQoeRecordSchema.parse(record)).not.toThrow();
  }
});

it('attributes both source A and source B as network_suspect when B also interrupts', () => {
  const publish = jest.fn();
  let position = 0;
  const qoe = createPlaybackQoeObserver(publish, Date.now);
  qoe.start({
    sessionId: 'session-ab-net',
    testSession: false,
    sourceKey: 'srcA-100',
  });
  const play = (seconds: number) => {
    qoe.progress(position, 1);
    for (let elapsed = 0; elapsed < seconds; elapsed++) {
      jest.advanceTimersByTime(1000);
      qoe.progress(++position, 1);
    }
  };

  play(5);
  qoe.interrupt();
  qoe.setSource('srcB-200');
  play(4);
  qoe.interrupt();

  expect(publish).toHaveBeenNthCalledWith(
    3,
    expect.objectContaining({
      visit: 1,
      seq: 3,
      sourceKey: 'srcA-100',
      attribution: 'network_suspect',
    }),
    'qoe.attributed'
  );
  expect(publish).toHaveBeenNthCalledWith(
    4,
    expect.objectContaining({
      visit: 2,
      seq: 1,
      uninterrupted: false,
      sourceKey: 'srcB-200',
      attribution: 'network_suspect',
    }),
    'qoe.interrupted'
  );
  for (const [record] of publish.mock.calls) {
    expect(() => playbackQoeRecordSchema.parse(record)).not.toThrow();
  }
});

it('clears prior troubled attribution on nextEpisode and ignores healthy switches', () => {
  const publish = jest.fn();
  let position = 0;
  const qoe = createPlaybackQoeObserver(publish, Date.now);
  qoe.start({
    sessionId: 'session-ep',
    testSession: false,
    sourceKey: 'srcA-100',
  });
  const play = (seconds: number) => {
    qoe.progress(position, 1);
    for (let elapsed = 0; elapsed < seconds; elapsed++) {
      jest.advanceTimersByTime(1000);
      qoe.progress(++position, 1);
    }
  };

  // Switch away from healthy source A -> no attribution emitted on B play
  play(5);
  qoe.setSource('srcB-200');
  play(20);
  expect(publish).not.toHaveBeenCalled();

  // Interrupt on episode 1, then move to episode 2 -> no cross-episode attribution
  qoe.interrupt();
  const countAfterInterrupt = publish.mock.calls.length;
  qoe.nextEpisode('srcC-300');
  play(20);
  expect(
    publish.mock.calls
      .slice(countAfterInterrupt)
      .some(([, event]) => event === 'qoe.attributed')
  ).toBe(false);
});
