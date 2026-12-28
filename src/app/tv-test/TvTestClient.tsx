'use client';

import Hls from 'hls.js';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

const SAMPLE_URL = '/tv-test/hls/master.m3u8';

type CheckStatus = 'pass' | 'warn' | 'fail';

interface CheckResult {
  label: string;
  status: CheckStatus;
  value: string;
}

interface PlaybackStats {
  resolution: string;
  firstFrameMs: number | null;
  waitingCount: number;
  droppedFrames: number | null;
  totalFrames: number | null;
}

interface BrowserEnvironment {
  userAgent: string;
  viewport: string;
  screen: string;
  deviceMemory: string;
}

interface VideoWithWebkitFullscreen extends HTMLVideoElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

interface NavigatorWithDeviceMemory extends Navigator {
  deviceMemory?: number;
}

const initialStats: PlaybackStats = {
  resolution: '等待播放',
  firstFrameMs: null,
  waitingCount: 0,
  droppedFrames: null,
  totalFrames: null,
};

function mediaSourceSupports(type: string): boolean {
  return (
    typeof MediaSource !== 'undefined' &&
    typeof MediaSource.isTypeSupported === 'function' &&
    MediaSource.isTypeSupported(type)
  );
}

function collectChecks(): CheckResult[] {
  const video = document.createElement('video');
  const hlsSupported = Hls.isSupported();
  const nativeHls = Boolean(
    video.canPlayType('application/vnd.apple.mpegurl') ||
      video.canPlayType('application/x-mpegURL')
  );
  const avcSupported = mediaSourceSupports('video/mp4; codecs="avc1.640028"');
  const aacSupported = mediaSourceSupports('audio/mp4; codecs="mp4a.40.2"');
  const hevcSupported = mediaSourceSupports(
    'video/mp4; codecs="hvc1.1.6.L120.B0"'
  );
  const av1Supported = mediaSourceSupports('video/mp4; codecs="av01.0.08M.08"');

  return [
    {
      label: 'MediaSource / MSE',
      status: typeof MediaSource !== 'undefined' ? 'pass' : 'fail',
      value: typeof MediaSource !== 'undefined' ? '可用' : '不可用',
    },
    {
      label: 'hls.js',
      status: hlsSupported ? 'pass' : 'fail',
      value: hlsSupported ? '可用' : '不可用',
    },
    {
      label: '原生 HLS',
      status: nativeHls ? 'pass' : 'warn',
      value: nativeHls ? '浏览器声明支持' : '未声明支持',
    },
    {
      label: 'H.264 High L4.0',
      status: avcSupported ? 'pass' : 'fail',
      value: avcSupported ? '支持' : '不支持',
    },
    {
      label: 'AAC-LC',
      status: aacSupported ? 'pass' : 'fail',
      value: aacSupported ? '支持' : '不支持',
    },
    {
      label: 'H.265 / HEVC',
      status: hevcSupported ? 'pass' : 'warn',
      value: hevcSupported ? '浏览器声明支持' : '未声明支持',
    },
    {
      label: 'AV1',
      status: av1Supported ? 'pass' : 'warn',
      value: av1Supported ? '浏览器声明支持' : '未声明支持',
    },
    {
      label: 'Web Worker',
      status: typeof Worker !== 'undefined' ? 'pass' : 'warn',
      value: typeof Worker !== 'undefined' ? '可用' : '不可用',
    },
  ];
}

function collectEnvironment(): BrowserEnvironment {
  const browserNavigator = navigator as NavigatorWithDeviceMemory;

  return {
    userAgent: navigator.userAgent,
    viewport: `${window.innerWidth} × ${window.innerHeight}`,
    screen: `${window.screen.width} × ${window.screen.height} @ ${
      window.devicePixelRatio || 1
    }x`,
    deviceMemory: browserNavigator.deviceMemory
      ? `${browserNavigator.deviceMemory} GB（浏览器估算）`
      : '未提供',
  };
}

function statusClass(status: CheckStatus): string {
  if (status === 'pass') {
    return 'border-[rgb(var(--ui-success)/0.45)] bg-[rgb(var(--ui-success)/0.1)] text-[rgb(var(--ui-success))]';
  }
  if (status === 'fail') {
    return 'border-[rgb(var(--ui-critical)/0.45)] bg-[rgb(var(--ui-critical)/0.1)] text-[rgb(var(--ui-critical))]';
  }
  return 'border-[rgb(var(--ui-accent)/0.45)] bg-[rgb(var(--ui-accent)/0.1)] text-[rgb(var(--ui-accent))]';
}

export default function TvTestClient() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const startedAtRef = useRef<number | null>(null);
  const firstFrameRecordedRef = useRef(false);
  const lastStatsSecondRef = useRef(-1);

  const [source, setSource] = useState(SAMPLE_URL);
  const [checks, setChecks] = useState<CheckResult[]>([]);
  const [environment, setEnvironment] = useState<BrowserEnvironment | null>(
    null
  );
  const [logs, setLogs] = useState<string[]>([]);
  const [playbackStatus, setPlaybackStatus] = useState('尚未开始');
  const [stats, setStats] = useState<PlaybackStats>(initialStats);

  useEffect(() => {
    const querySource = new URLSearchParams(window.location.search).get('src');
    if (querySource) setSource(querySource);
    setChecks(collectChecks());
    setEnvironment(collectEnvironment());

    return () => {
      hlsRef.current?.destroy();
    };
  }, []);

  const appendLog = (message: string) => {
    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    setLogs((current) => [`${time}  ${message}`, ...current].slice(0, 16));
  };

  const resetPlayer = () => {
    hlsRef.current?.destroy();
    hlsRef.current = null;
    startedAtRef.current = null;
    firstFrameRecordedRef.current = false;
    lastStatsSecondRef.current = -1;
    setStats(initialStats);

    const video = videoRef.current;
    if (!video) return;
    video.pause();
    video.removeAttribute('src');
    video.load();
  };

  const tryPlay = async (video: HTMLVideoElement) => {
    try {
      await video.play();
    } catch {
      setPlaybackStatus('等待遥控器点击播放');
      appendLog('浏览器阻止了自动播放，请点击视频或“播放”按钮');
    }
  };

  const startTest = (force1080p: boolean) => {
    const url = source.trim();
    if (!url) {
      setPlaybackStatus('请输入 HLS 地址');
      return;
    }

    let playbackUrl: string;
    try {
      playbackUrl = new URL(url, window.location.href).href;
    } catch {
      setPlaybackStatus('HLS 地址无效');
      return;
    }

    resetPlayer();
    setLogs([]);
    setPlaybackStatus('正在连接 HLS');
    startedAtRef.current = performance.now();
    appendLog(`开始测试：${playbackUrl}`);

    const video = videoRef.current;
    if (!video) return;

    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: typeof Worker !== 'undefined',
        lowLatencyMode: false,
        maxBufferLength: 30,
        backBufferLength: 15,
        maxBufferSize: 30 * 1000 * 1000,
        manifestLoadingTimeOut: 12000,
        fragLoadingTimeOut: 30000,
      });

      hlsRef.current = hls;
      hls.on(Hls.Events.MEDIA_ATTACHED, () => {
        appendLog('hls.js 已连接 video，开始加载清单');
        hls.loadSource(playbackUrl);
      });
      hls.on(Hls.Events.MANIFEST_PARSED, (_, data) => {
        if (force1080p && data.levels.length > 0) {
          const highestLevelIndex = data.levels.reduce(
            (bestIndex, level, index, levels) => {
              const bestLevel = levels[bestIndex];
              const area = level.width * level.height;
              const bestArea = bestLevel.width * bestLevel.height;

              if (area > bestArea) return index;
              if (area === bestArea && level.bitrate < bestLevel.bitrate) {
                return index;
              }
              return bestIndex;
            },
            0
          );
          const highestLevel = data.levels[highestLevelIndex];
          hls.currentLevel = highestLevelIndex;
          appendLog(
            `清单解析成功，测试 ${highestLevel.width} × ${
              highestLevel.height
            } / ${Math.round(highestLevel.bitrate / 1000)} kbps`
          );
        } else if (force1080p) {
          appendLog('清单没有可选清晰度，使用默认档');
        } else {
          appendLog(`清单解析成功，自适应 ${data.levels.length} 档`);
        }
        setPlaybackStatus('清单成功，等待首帧');
        void tryPlay(video);
      });
      hls.on(Hls.Events.ERROR, (_, data) => {
        const responseStatus = data.response?.code
          ? ` / HTTP ${data.response.code}`
          : '';
        const reason = data.reason || data.error?.message;
        appendLog(
          `hls.js ${data.fatal ? '致命' : '非致命'}错误：${data.type} / ${
            data.details
          }${responseStatus}${reason ? ` / ${reason}` : ''}`
        );
        const failedUrl = data.url || data.response?.url;
        if (failedUrl) appendLog(`失败地址：${failedUrl}`);
        if (data.fatal) setPlaybackStatus('HLS 播放失败');
      });
      hls.attachMedia(video);
      return;
    }

    const nativeHls = Boolean(
      video.canPlayType('application/vnd.apple.mpegurl') ||
        video.canPlayType('application/x-mpegURL')
    );
    if (nativeHls) {
      appendLog('MSE 不可用，改用浏览器原生 HLS');
      video.src = playbackUrl;
      void tryPlay(video);
      return;
    }

    setPlaybackStatus('浏览器不支持当前 HLS 方案');
    appendLog('hls.js 与原生 HLS 均不可用');
  };

  const updatePlaybackStats = () => {
    const video = videoRef.current;
    if (!video) return;

    const currentSecond = Math.floor(video.currentTime);
    if (currentSecond === lastStatsSecondRef.current) return;
    lastStatsSecondRef.current = currentSecond;

    const quality = video.getVideoPlaybackQuality?.();
    setStats((current) => ({
      ...current,
      resolution:
        video.videoWidth && video.videoHeight
          ? `${video.videoWidth} × ${video.videoHeight}`
          : current.resolution,
      droppedFrames: quality?.droppedVideoFrames ?? null,
      totalFrames: quality?.totalVideoFrames ?? null,
    }));
  };

  const enterFullscreen = async () => {
    const video = videoRef.current as VideoWithWebkitFullscreen | null;
    if (!video) return;

    try {
      if (video.requestFullscreen) {
        await video.requestFullscreen();
      } else if (video.webkitRequestFullscreen) {
        await video.webkitRequestFullscreen();
      } else {
        appendLog('浏览器没有提供全屏 API');
      }
    } catch {
      appendLog('进入全屏失败');
    }
  };

  const copyReport = async () => {
    const report = JSON.stringify(
      { environment, checks, playbackStatus, stats, logs },
      null,
      2
    );

    try {
      await navigator.clipboard.writeText(report);
      appendLog('诊断结果已复制');
    } catch {
      appendLog('浏览器不支持复制，请直接拍摄页面结果');
    }
  };

  const firstFrameLabel =
    stats.firstFrameMs === null ? '等待' : `${stats.firstFrameMs} ms`;

  return (
    <main className='min-h-dvh bg-[rgb(var(--ui-bg))] px-5 py-7 text-[rgb(var(--ui-text))] sm:px-8 lg:px-12'>
      <div className='mx-auto max-w-[1500px]'>
        <header className='mb-8 flex flex-wrap items-start justify-between gap-4 border-b border-[rgb(var(--ui-border))] pb-6'>
          <div>
            <p className='mb-2 text-sm font-semibold tracking-[0.18em] text-[rgb(var(--ui-accent))] sm:text-base'>
              REELFIND · DEV DIAGNOSTIC
            </p>
            <h1 className='text-3xl font-semibold tracking-tight text-[rgb(var(--ui-text))] sm:text-4xl lg:text-5xl'>
              电视浏览器 HLS 诊断
            </h1>
            <p className='mt-3 max-w-4xl text-base leading-relaxed text-[rgb(var(--ui-text-muted))] sm:text-lg'>
              用于确认创维 Q7F Pro 的浏览器是否具备 MSE、H.264、AAC 和 hls.js
              播放能力。默认样片与诊断页同域，不依赖境外视频 CDN。
            </p>
          </div>
          <Link
            href='/'
            className='inline-flex min-h-11 items-center gap-2 rounded-ui-sm border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] px-4 py-2 text-sm font-semibold text-[rgb(var(--ui-text))] transition-colors hover:border-[rgb(var(--ui-accent)/0.5)] hover:bg-[rgb(var(--ui-surface-strong))] focus:outline-none focus-visible:ring-2 focus-visible:ring-[rgb(var(--ui-focus))]'
          >
            <ArrowLeft
              className='h-4 w-4'
              strokeWidth={1.75}
              aria-hidden='true'
            />
            <span>返回首页</span>
          </Link>
        </header>

        <section className='mb-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4'>
          {checks.map((check) => (
            <div
              key={check.label}
              className={`rounded-ui-md border p-5 ${statusClass(
                check.status
              )}`}
            >
              <p className='text-sm text-[rgb(var(--ui-text-muted))] sm:text-base'>
                {check.label}
              </p>
              <p className='mt-2 text-xl font-semibold sm:text-2xl'>
                {check.value}
              </p>
            </div>
          ))}
        </section>

        <section className='mb-8 rounded-ui-md border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] p-5 shadow-ui-soft sm:p-7'>
          <label
            className='mb-3 block text-base font-semibold text-[rgb(var(--ui-accent))] sm:text-lg'
            htmlFor='hls-source'
          >
            HLS 测试地址
          </label>
          <input
            id='hls-source'
            className='min-h-14 w-full rounded-ui-sm border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface-strong))] px-4 text-base text-[rgb(var(--ui-text))] outline-none transition-colors focus:border-[rgb(var(--ui-accent))] focus:ring-2 focus:ring-[rgb(var(--ui-focus)/0.35)] sm:min-h-16 sm:px-5 sm:text-lg'
            value={source}
            onChange={(event) => setSource(event.target.value)}
            inputMode='url'
          />
          <div className='mt-5 flex flex-wrap gap-3 sm:gap-4'>
            <button
              className='min-h-14 rounded-ui-sm bg-[rgb(var(--ui-cta))] px-6 text-base font-semibold text-[rgb(var(--ui-on-cta))] outline-none transition-colors hover:opacity-90 focus:ring-2 focus:ring-[rgb(var(--ui-focus))] focus:ring-offset-2 focus:ring-offset-[rgb(var(--ui-surface))] sm:min-h-16 sm:px-7 sm:text-lg'
              type='button'
              onClick={() => startTest(true)}
            >
              1080p 压力测试
            </button>
            <button
              className='min-h-14 rounded-ui-sm border border-[rgb(var(--ui-accent)/0.55)] bg-[rgb(var(--ui-accent)/0.12)] px-6 text-base font-semibold text-[rgb(var(--ui-accent))] outline-none transition-colors hover:bg-[rgb(var(--ui-accent)/0.2)] focus:ring-2 focus:ring-[rgb(var(--ui-focus))] sm:min-h-16 sm:px-7 sm:text-lg'
              type='button'
              onClick={() => startTest(false)}
            >
              自适应测试
            </button>
            <button
              className='min-h-14 rounded-ui-sm border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface-strong))] px-6 text-base font-semibold text-[rgb(var(--ui-text))] outline-none transition-colors hover:border-[rgb(var(--ui-accent)/0.5)] hover:bg-[rgb(var(--ui-surface))] focus:ring-2 focus:ring-[rgb(var(--ui-focus))] sm:min-h-16 sm:px-7 sm:text-lg'
              type='button'
              onClick={() => {
                const video = videoRef.current;
                if (video) void tryPlay(video);
              }}
            >
              播放
            </button>
            <button
              className='min-h-14 rounded-ui-sm border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface-strong))] px-6 text-base font-semibold text-[rgb(var(--ui-text))] outline-none transition-colors hover:border-[rgb(var(--ui-accent)/0.5)] hover:bg-[rgb(var(--ui-surface))] focus:ring-2 focus:ring-[rgb(var(--ui-focus))] sm:min-h-16 sm:px-7 sm:text-lg'
              type='button'
              onClick={() => videoRef.current?.pause()}
            >
              暂停
            </button>
            <button
              className='min-h-14 rounded-ui-sm border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface-strong))] px-6 text-base font-semibold text-[rgb(var(--ui-text))] outline-none transition-colors hover:border-[rgb(var(--ui-accent)/0.5)] hover:bg-[rgb(var(--ui-surface))] focus:ring-2 focus:ring-[rgb(var(--ui-focus))] sm:min-h-16 sm:px-7 sm:text-lg'
              type='button'
              onClick={() => void enterFullscreen()}
            >
              全屏
            </button>
            <button
              className='min-h-14 rounded-ui-sm border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface-strong))] px-6 text-base font-semibold text-[rgb(var(--ui-text))] outline-none transition-colors hover:border-[rgb(var(--ui-accent)/0.5)] hover:bg-[rgb(var(--ui-surface))] focus:ring-2 focus:ring-[rgb(var(--ui-focus))] sm:min-h-16 sm:px-7 sm:text-lg'
              type='button'
              onClick={() => {
                setChecks(collectChecks());
                setEnvironment(collectEnvironment());
                appendLog('浏览器能力已重新检测');
              }}
            >
              重新检测
            </button>
          </div>
        </section>

        <section className='grid gap-8 xl:grid-cols-[minmax(0,1.55fr)_minmax(360px,0.75fr)]'>
          <div>
            <div className='overflow-hidden rounded-ui-md border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface-strong))] shadow-ui-strong'>
              <video
                ref={videoRef}
                className='aspect-video w-full bg-black'
                controls
                playsInline
                preload='metadata'
                onLoadedMetadata={() => {
                  const video = videoRef.current;
                  appendLog(
                    `媒体信息就绪：${video?.videoWidth || 0} × ${
                      video?.videoHeight || 0
                    }`
                  );
                }}
                onCanPlay={() => {
                  setPlaybackStatus('可以播放');
                  appendLog('浏览器触发 canplay');
                }}
                onPlaying={() => {
                  setPlaybackStatus('正在播放');
                  if (
                    !firstFrameRecordedRef.current &&
                    startedAtRef.current !== null
                  ) {
                    firstFrameRecordedRef.current = true;
                    const firstFrameMs = Math.round(
                      performance.now() - startedAtRef.current
                    );
                    setStats((current) => ({ ...current, firstFrameMs }));
                    appendLog(`首帧成功：${firstFrameMs} ms`);
                  }
                }}
                onWaiting={() => {
                  setStats((current) => ({
                    ...current,
                    waitingCount: current.waitingCount + 1,
                  }));
                  appendLog('播放发生 waiting');
                }}
                onTimeUpdate={updatePlaybackStats}
                onError={() => {
                  const error = videoRef.current?.error;
                  setPlaybackStatus('video 元素播放失败');
                  appendLog(`video 错误码：${error?.code || '未知'}`);
                }}
              />
            </div>

            <div className='mt-5 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5'>
              {[
                ['状态', playbackStatus],
                ['实际分辨率', stats.resolution],
                ['首帧耗时', firstFrameLabel],
                ['卡顿次数', String(stats.waitingCount)],
                [
                  '掉帧',
                  stats.droppedFrames === null
                    ? '浏览器未提供'
                    : `${stats.droppedFrames} / ${stats.totalFrames}`,
                ],
              ].map(([label, value]) => (
                <div
                  key={label}
                  className='rounded-ui-md border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] p-4 shadow-ui-soft sm:p-5'
                >
                  <p className='text-sm text-[rgb(var(--ui-text-muted))] sm:text-base'>
                    {label}
                  </p>
                  <p className='mt-2 break-words text-lg font-semibold text-[rgb(var(--ui-text))] sm:text-xl'>
                    {value}
                  </p>
                </div>
              ))}
            </div>
          </div>

          <aside className='space-y-6'>
            <section className='rounded-ui-md border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] p-6 shadow-ui-soft'>
              <h2 className='text-xl font-semibold text-[rgb(var(--ui-text))] sm:text-2xl'>
                设备信息
              </h2>
              <dl className='mt-5 space-y-4 text-base sm:text-lg'>
                <div>
                  <dt className='text-sm text-[rgb(var(--ui-text-muted))] sm:text-base'>
                    屏幕
                  </dt>
                  <dd className='break-words font-semibold text-[rgb(var(--ui-text))]'>
                    {environment?.screen || '检测中'}
                  </dd>
                </div>
                <div>
                  <dt className='text-sm text-[rgb(var(--ui-text-muted))] sm:text-base'>
                    视口
                  </dt>
                  <dd className='font-semibold text-[rgb(var(--ui-text))]'>
                    {environment?.viewport || '检测中'}
                  </dd>
                </div>
                <div>
                  <dt className='text-sm text-[rgb(var(--ui-text-muted))] sm:text-base'>
                    内存提示
                  </dt>
                  <dd className='font-semibold text-[rgb(var(--ui-text))]'>
                    {environment?.deviceMemory || '检测中'}
                  </dd>
                </div>
                <div>
                  <dt className='text-sm text-[rgb(var(--ui-text-muted))] sm:text-base'>
                    User-Agent
                  </dt>
                  <dd className='mt-1 break-all text-sm leading-relaxed text-[rgb(var(--ui-text))] sm:text-base'>
                    {environment?.userAgent || '检测中'}
                  </dd>
                </div>
              </dl>
            </section>

            <section className='rounded-ui-md border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] p-6 shadow-ui-soft'>
              <div className='flex items-center justify-between gap-4'>
                <h2 className='text-xl font-semibold text-[rgb(var(--ui-text))] sm:text-2xl'>
                  运行日志
                </h2>
                <button
                  className='min-h-11 rounded-ui-sm border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface-strong))] px-4 text-sm font-semibold text-[rgb(var(--ui-text))] outline-none transition-colors hover:border-[rgb(var(--ui-accent)/0.5)] focus:ring-2 focus:ring-[rgb(var(--ui-focus))]'
                  type='button'
                  onClick={() => void copyReport()}
                >
                  复制结果
                </button>
              </div>
              <ol className='mt-5 space-y-3 rounded-ui-sm border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface-strong))] p-4 font-mono text-sm leading-relaxed text-[rgb(var(--ui-text-muted))]'>
                {logs.length ? (
                  logs.map((log, index) => (
                    <li key={`${log}-${index}`} className='break-all'>
                      {log}
                    </li>
                  ))
                ) : (
                  <li>点击任一测试按钮开始记录。</li>
                )}
              </ol>
            </section>
          </aside>
        </section>
      </div>
    </main>
  );
}
