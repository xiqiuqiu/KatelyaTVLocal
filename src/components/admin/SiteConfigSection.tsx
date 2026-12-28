'use client';

import { useEffect, useState } from 'react';

import { AdminConfig } from '@/lib/admin.types';

import {
  type FeedbackState,
  type SiteConfig,
  FieldTip,
  InlineFeedback,
  useRuntimeStorageType,
} from './admin-shared';

const inputClass =
  'w-full rounded-ui-sm border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] px-3 py-2 text-sm text-[rgb(var(--ui-text))] focus:border-[rgb(var(--ui-accent))] focus:outline-none';

export function SiteConfigSection({ config }: { config: AdminConfig | null }) {
  const [siteSettings, setSiteSettings] = useState<SiteConfig>({
    SiteName: '',
    Announcement: '',
    SearchDownstreamMaxPage: 1,
    SiteInterfaceCacheTime: 7200,
    ImageProxy: '',
    DoubanProxy: '',
  });
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<FeedbackState>(null);

  const storageType = useRuntimeStorageType();
  const isD1Storage = storageType === 'd1';
  const isUpstashStorage = storageType === 'upstash';
  const isEnvManaged = isD1Storage || isUpstashStorage;

  useEffect(() => {
    if (config?.SiteConfig) {
      setSiteSettings({
        ...config.SiteConfig,
        ImageProxy: config.SiteConfig.ImageProxy || '',
        DoubanProxy: config.SiteConfig.DoubanProxy || '',
        PlaybackDebugEnabled: undefined,
      });
    }
  }, [config]);

  const handleSave = async () => {
    try {
      setSaving(true);
      setFeedback(null);
      const resp = await fetch('/api/admin/site', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...siteSettings }),
      });

      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        throw new Error(data.error || `保存失败: ${resp.status}`);
      }

      setFeedback({ tone: 'success', message: '站点配置已保存，请刷新页面' });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : '保存失败',
      });
    } finally {
      setSaving(false);
    }
  };

  if (!config) {
    return (
      <div className='text-sm text-[rgb(var(--ui-text-muted))]'>加载中…</div>
    );
  }

  return (
    <div className='space-y-6'>
      <InlineFeedback feedback={feedback} onDismiss={() => setFeedback(null)} />

      {isEnvManaged ? (
        <div
          className='flex flex-wrap items-center gap-x-6 gap-y-2 rounded-ui-sm border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] px-4 py-3 text-sm'
          title={`当前为 ${
            isD1Storage ? 'D1' : 'Upstash'
          } 环境，站点名称、站点公告、图片代理及豆瓣代理请通过环境变量修改`}
        >
          <span className='text-xs text-[rgb(var(--ui-text-muted))]'>
            由环境变量托管
          </span>
          <span>
            站点名称：<strong>{siteSettings.SiteName || '未设置'}</strong>
          </span>
          <span>
            图片代理：
            <strong>{siteSettings.ImageProxy ? '已配置' : '未配置'}</strong>
          </span>
          <span>
            豆瓣代理：
            <strong>
              {siteSettings.DoubanProxy ? '已配置' : '服务端直连'}
            </strong>
          </span>
        </div>
      ) : (
        <div className='grid grid-cols-1 gap-5 sm:grid-cols-2'>
          <div>
            <label
              htmlFor='admin-site-name'
              className='mb-1.5 block text-sm font-medium text-[rgb(var(--ui-text))]'
            >
              站点名称
            </label>
            <input
              type='text'
              id='admin-site-name'
              value={siteSettings.SiteName}
              onChange={(e) =>
                setSiteSettings((prev) => ({
                  ...prev,
                  SiteName: e.target.value,
                }))
              }
              className={inputClass}
            />
          </div>

          <div>
            <label
              htmlFor='admin-image-proxy'
              className='mb-1.5 flex items-center text-sm font-medium text-[rgb(var(--ui-text))]'
            >
              图片代理前缀
              <FieldTip text='用于代理海报图片访问，解决跨域或访问限制问题，留空则直接加载' />
            </label>
            <input
              type='text'
              placeholder='https://imageproxy.example.com/?url='
              id='admin-image-proxy'
              value={siteSettings.ImageProxy}
              onChange={(e) =>
                setSiteSettings((prev) => ({
                  ...prev,
                  ImageProxy: e.target.value,
                }))
              }
              className={`${inputClass} font-mono`}
            />
          </div>

          <div className='sm:col-span-2'>
            <label
              htmlFor='admin-site-announcement'
              className='mb-1.5 block text-sm font-medium text-[rgb(var(--ui-text))]'
            >
              站点公告
            </label>
            <textarea
              id='admin-site-announcement'
              value={siteSettings.Announcement}
              onChange={(e) =>
                setSiteSettings((prev) => ({
                  ...prev,
                  Announcement: e.target.value,
                }))
              }
              rows={2}
              className={inputClass}
            />
          </div>

          <div className='sm:col-span-2'>
            <label
              htmlFor='admin-douban-proxy'
              className='mb-1.5 flex items-center text-sm font-medium text-[rgb(var(--ui-text))]'
            >
              豆瓣代理地址
              <FieldTip text='用于代理豆瓣数据接口，留空则使用服务端直连' />
            </label>
            <input
              type='text'
              placeholder='https://proxy.example.com/fetch?url='
              id='admin-douban-proxy'
              value={siteSettings.DoubanProxy}
              onChange={(e) =>
                setSiteSettings((prev) => ({
                  ...prev,
                  DoubanProxy: e.target.value,
                }))
              }
              className={`${inputClass} font-mono`}
            />
          </div>
        </div>
      )}

      <div className='grid grid-cols-1 gap-5 sm:grid-cols-2'>
        <div>
          <label
            htmlFor='admin-search-max-pages'
            className='mb-1.5 flex items-center text-sm font-medium text-[rgb(var(--ui-text))]'
          >
            搜索接口可拉取最大页数
            <FieldTip text='单次搜索向每个视频源拉取的最大分页数量' />
          </label>
          <input
            type='number'
            min={1}
            id='admin-search-max-pages'
            value={siteSettings.SearchDownstreamMaxPage}
            onChange={(e) =>
              setSiteSettings((prev) => ({
                ...prev,
                SearchDownstreamMaxPage: Number(e.target.value),
              }))
            }
            className={`${inputClass} tabular-nums`}
          />
        </div>

        <div>
          <label
            htmlFor='admin-site-cache-time'
            className='mb-1.5 flex items-center text-sm font-medium text-[rgb(var(--ui-text))]'
          >
            站点接口缓存时间（秒）
            <FieldTip text='搜索与详情接口缓存有效期' />
          </label>
          <input
            type='number'
            min={1}
            id='admin-site-cache-time'
            value={siteSettings.SiteInterfaceCacheTime}
            onChange={(e) =>
              setSiteSettings((prev) => ({
                ...prev,
                SiteInterfaceCacheTime: Number(e.target.value),
              }))
            }
            className={`${inputClass} tabular-nums`}
          />
        </div>
      </div>

      <div className='flex justify-end'>
        <button
          type='button'
          onClick={handleSave}
          disabled={saving}
          className='ui-primary-button ui-admin-compact'
        >
          {saving ? '保存中…' : '保存站点配置'}
        </button>
      </div>
    </div>
  );
}
