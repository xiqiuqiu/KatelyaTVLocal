'use client';

import {
  type DragEndEvent,
  closestCenter,
  DndContext,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  restrictToParentElement,
  restrictToVerticalAxis,
} from '@dnd-kit/modifiers';
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ChevronDown, ChevronUp, GripVertical } from 'lucide-react';
import { type MouseEvent, Fragment, useEffect, useState } from 'react';

import { AdminConfig } from '@/lib/admin.types';

import {
  type DataSource,
  type FeedbackState,
  AdminCheckbox,
  AdminTableShell,
  InlineConfirmBar,
  InlineFeedback,
} from './admin-shared';

const inputClass =
  'w-full rounded-ui-sm border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] px-3 py-2 text-sm text-[rgb(var(--ui-text))] focus:border-[rgb(var(--ui-accent))] focus:outline-none';

interface DraggableRowProps {
  source: DataSource;
  index: number;
  sourceCount: number;
  colSpan: number;
  onMove: (from: number, to: number) => void;
  batchMode: boolean;
  selected: boolean;
  onSelectSource: (
    key: string,
    index: number,
    checked: boolean,
    shiftKey: boolean
  ) => void;
  onToggleEnable: (key: string) => void;
  onAskDelete: (key: string) => void;
  confirmDelete: boolean;
  busy: boolean;
  onConfirmDelete: () => void;
  onCancelDelete: () => void;
}

const DraggableRow = ({
  source,
  index,
  sourceCount,
  colSpan,
  onMove,
  batchMode,
  selected,
  onSelectSource,
  onToggleEnable,
  onAskDelete,
  confirmDelete,
  busy,
  onConfirmDelete,
  onCancelDelete,
}: DraggableRowProps) => {
  const { attributes, listeners, setNodeRef, transform, transition } =
    useSortable({ id: source.key });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  } as React.CSSProperties;

  const handleRowClick = (event: MouseEvent<HTMLTableRowElement>) => {
    if (!batchMode) return;
    const target = event.target as HTMLElement | null;
    if (
      target?.closest(
        'button, a, input, label, select, textarea, .ui-admin-checkbox-hit'
      )
    ) {
      return;
    }
    if (window.getSelection?.()?.toString().trim()) {
      return;
    }
    onSelectSource(source.key, index, !selected, event.shiftKey);
  };

  return (
    <Fragment>
      <tr
        ref={setNodeRef}
        style={style}
        data-selectable={batchMode ? 'true' : undefined}
        data-selected={selected || confirmDelete ? 'true' : undefined}
        onClick={handleRowClick}
      >
        <td className='px-2 py-3'>
          <div className='ui-admin-sort-actions'>
            <button
              type='button'
              className='ui-admin-drag-handle select-none'
              aria-label={`拖动 ${source.name} 调整顺序`}
              style={{ touchAction: 'none' }}
              {...attributes}
              {...listeners}
              tabIndex={-1}
            >
              <GripVertical
                aria-hidden='true'
                className='h-4 w-4'
                strokeWidth={1.75}
              />
            </button>
            <button
              type='button'
              aria-label={`上移 ${source.name}`}
              disabled={index === 0}
              onClick={() => onMove(index, index - 1)}
              className='ui-admin-sort-button'
            >
              <ChevronUp
                aria-hidden='true'
                className='h-4 w-4'
                strokeWidth={1.75}
              />
            </button>
            <button
              type='button'
              aria-label={`下移 ${source.name}`}
              disabled={index === sourceCount - 1}
              onClick={() => onMove(index, index + 1)}
              className='ui-admin-sort-button'
            >
              <ChevronDown
                aria-hidden='true'
                className='h-4 w-4'
                strokeWidth={1.75}
              />
            </button>
          </div>
        </td>

        {batchMode && (
          <td className='px-2 py-2 whitespace-nowrap'>
            <AdminCheckbox
              ariaLabel={`选择 ${source.name}`}
              checked={selected}
              onChange={(checked, event) =>
                onSelectSource(
                  source.key,
                  index,
                  checked,
                  Boolean((event.nativeEvent as globalThis.MouseEvent).shiftKey)
                )
              }
            />
          </td>
        )}
        <td className='px-3 py-3 whitespace-nowrap text-sm text-[rgb(var(--ui-text))]'>
          <div className='flex items-center gap-2'>
            <span>{source.name}</span>
            {source.from === 'config' && (
              <span
                className='rounded-ui-xs border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface-strong))] px-1.5 py-0.5 text-xs text-[rgb(var(--ui-text-muted))]'
                title='来自配置文件，支持排序与启用/禁用，不支持删除'
              >
                内置源
              </span>
            )}
          </div>
        </td>
        <td className='px-3 py-3 whitespace-nowrap font-mono text-xs text-[rgb(var(--ui-text-muted))]'>
          {source.key}
        </td>
        <td
          className='max-w-[18rem] truncate px-3 py-3 font-mono text-xs text-[rgb(var(--ui-text-muted))]'
          title={source.api}
        >
          {source.api}
        </td>
        <td
          className='max-w-[10rem] truncate px-3 py-3 font-mono text-xs text-[rgb(var(--ui-text-muted))]'
          title={source.detail || '-'}
        >
          {source.detail || '-'}
        </td>
        <td className='px-3 py-3 whitespace-nowrap text-sm'>
          {source.disabled ? (
            <span className='inline-flex rounded-full bg-[rgb(var(--ui-critical)/0.14)] px-2 py-0.5 text-xs text-[rgb(var(--ui-critical))]'>
              已禁用
            </span>
          ) : (
            <span className='text-[rgb(var(--ui-text-muted))]'>启用中</span>
          )}
        </td>
        <td className='px-3 py-3 whitespace-nowrap text-right text-sm'>
          <div className='inline-flex items-center justify-end gap-1'>
            <button
              type='button'
              onClick={() => onToggleEnable(source.key)}
              className={`ui-admin-ghost-button ${
                source.disabled ? 'ui-admin-ghost-accent' : ''
              }`}
            >
              {source.disabled ? '启用' : '禁用'}
            </button>
            {source.from !== 'config' && (
              <button
                type='button'
                onClick={() => onAskDelete(source.key)}
                className='ui-admin-ghost-button ui-admin-ghost-danger'
              >
                删除
              </button>
            )}
          </div>
        </td>
      </tr>
      {confirmDelete && (
        <tr className='ui-inline-row-panel'>
          <td colSpan={colSpan}>
            <div
              role='region'
              aria-label='确认删除视频源'
              className='flex flex-wrap items-center justify-between gap-3'
            >
              <span className='text-sm text-[rgb(var(--ui-text))]'>
                删除视频源「{source.name}」后无法恢复，是否继续？
              </span>
              <div className='flex items-center gap-2'>
                <button
                  type='button'
                  disabled={busy}
                  onClick={onCancelDelete}
                  className='ui-secondary-button ui-admin-compact'
                >
                  取消
                </button>
                <button
                  type='button'
                  disabled={busy}
                  onClick={onConfirmDelete}
                  className='ui-admin-compact ui-admin-danger-button'
                >
                  确认删除
                </button>
              </div>
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  );
};

export function VideoSourceSection({
  config,
  refreshConfig,
}: {
  config: AdminConfig | null;
  refreshConfig: () => Promise<void>;
}) {
  const [sources, setSources] = useState<DataSource[]>([]);
  const [showAddForm, setShowAddForm] = useState(false);
  const [orderChanged, setOrderChanged] = useState(false);
  const [batchMode, setBatchMode] = useState(false);
  const [selectedSources, setSelectedSources] = useState<Set<string>>(
    new Set()
  );
  const [lastSelectedIndex, setLastSelectedIndex] = useState<number | null>(
    null
  );
  const [newSource, setNewSource] = useState<DataSource>({
    name: '',
    key: '',
    api: '',
    detail: '',
    disabled: false,
    from: 'custom',
  });
  const [feedback, setFeedback] = useState<FeedbackState>(null);
  const [pendingDeleteKey, setPendingDeleteKey] = useState<string | null>(null);
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [pendingImport, setPendingImport] = useState<{
    entries: [string, unknown][];
  } | null>(null);
  const [busyMessage, setBusyMessage] = useState<string | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 150, tolerance: 5 },
    })
  );

  useEffect(() => {
    if (config?.SourceConfig) {
      setSources(config.SourceConfig);
      setOrderChanged(false);
      const validKeys = new Set(config.SourceConfig.map((s) => s.key));
      setSelectedSources((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set(Array.from(prev).filter((k) => validKeys.has(k)));
        return next.size === prev.size ? prev : next;
      });
    }
  }, [config]);

  const callSourceApi = async (
    body: Record<string, unknown>,
    options?: { silentError?: boolean }
  ) => {
    try {
      const resp = await fetch('/api/admin/source', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        throw new Error(data.error || `操作失败: ${resp.status}`);
      }

      await refreshConfig();
    } catch (err) {
      if (!options?.silentError) {
        setFeedback({
          tone: 'error',
          message: err instanceof Error ? err.message : '操作失败',
        });
      }
      throw err;
    }
  };

  const handleToggleEnable = (key: string) => {
    const target = sources.find((s) => s.key === key);
    if (!target) return;
    setFeedback(null);
    const action = target.disabled ? 'enable' : 'disable';
    callSourceApi({ action, key }).catch(() => undefined);
  };

  const handleAskDelete = (key: string) => {
    const source = sources.find((s) => s.key === key);
    if (source?.from === 'config') {
      setFeedback({
        tone: 'error',
        message: '示例源不可删除',
      });
      return;
    }
    setFeedback(null);
    setConfirmBatchDelete(false);
    setPendingImport(null);
    setPendingDeleteKey(key);
  };

  const handleConfirmDeleteSource = async (key: string) => {
    setBusyMessage('正在删除视频源…');
    try {
      await callSourceApi({ action: 'delete', key });
      setPendingDeleteKey(null);
    } catch {
      // Error surfaced via feedback
    } finally {
      setBusyMessage(null);
    }
  };

  const handleAddSource = () => {
    if (!newSource.name || !newSource.key || !newSource.api) return;
    setFeedback(null);
    callSourceApi({
      action: 'add',
      key: newSource.key,
      name: newSource.name,
      api: newSource.api,
      detail: newSource.detail,
    })
      .then(() => {
        setNewSource({
          name: '',
          key: '',
          api: '',
          detail: '',
          disabled: false,
          from: 'custom',
        });
        setShowAddForm(false);
      })
      .catch(() => undefined);
  };

  const handleToggleBatchMode = () => {
    setBatchMode(!batchMode);
    setSelectedSources(new Set());
    setLastSelectedIndex(null);
    setConfirmBatchDelete(false);
    setPendingDeleteKey(null);
  };

  const handleSelectSource = (
    key: string,
    index: number,
    checked: boolean,
    shiftKey: boolean
  ) => {
    setSelectedSources((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastSelectedIndex !== null) {
        const start = Math.min(lastSelectedIndex, index);
        const end = Math.max(lastSelectedIndex, index);
        for (let i = start; i <= end; i++) {
          const item = sources[i];
          if (!item) continue;
          if (checked) next.add(item.key);
          else next.delete(item.key);
        }
      } else if (checked) {
        next.add(key);
      } else {
        next.delete(key);
      }
      return next;
    });
    setLastSelectedIndex(index);
  };

  const selectedSourceItems = sources.filter((source) =>
    selectedSources.has(source.key)
  );
  const selectedDeletableItems = selectedSourceItems.filter(
    (source) => source.from !== 'config'
  );
  const selectedConfigCount =
    selectedSourceItems.length - selectedDeletableItems.length;
  const selectedDisabledItems = selectedSourceItems.filter(
    (source) => source.disabled
  );
  const selectedEnabledItems = selectedSourceItems.filter(
    (source) => !source.disabled
  );

  const allSelected =
    sources.length > 0 &&
    sources.every((source) => selectedSources.has(source.key));
  const someSelected = selectedSources.size > 0 && !allSelected;

  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedSources(new Set(sources.map((s) => s.key)));
    } else {
      setSelectedSources(new Set());
    }
    setLastSelectedIndex(null);
  };

  const handleBatchToggleStatus = async (action: 'enable' | 'disable') => {
    const targets =
      action === 'enable' ? selectedDisabledItems : selectedEnabledItems;
    if (targets.length === 0) return;

    setFeedback(null);
    setConfirmBatchDelete(false);
    setPendingDeleteKey(null);
    setPendingImport(null);

    const actionLabel = action === 'enable' ? '启用' : '禁用';
    let successCount = 0;
    let errorCount = 0;
    const errors: string[] = [];

    for (let i = 0; i < targets.length; i++) {
      const source = targets[i];
      setBusyMessage(`正在${actionLabel}（${i + 1}/${targets.length}）…`);
      try {
        await callSourceApi({ action, key: source.key }, { silentError: true });
        successCount++;
      } catch (error) {
        errorCount++;
        errors.push(
          `${source.name}: ${
            error instanceof Error ? error.message : `${actionLabel}失败`
          }`
        );
      }
    }

    setBusyMessage(null);

    if (errorCount === 0) {
      setFeedback({
        tone: 'success',
        message: `成功${actionLabel} ${successCount} 个视频源`,
      });
    } else {
      setFeedback({
        tone: 'error',
        message: `${actionLabel}完成：成功 ${successCount} 个，失败 ${errorCount} 个`,
        details: errors,
      });
    }

    await refreshConfig();
  };

  const handleRequestBatchDelete = () => {
    if (selectedDeletableItems.length === 0) {
      setFeedback({
        tone: 'error',
        message:
          selectedSources.size > 0
            ? '所选均为内置配置文件源，不支持删除（可批量启用或禁用）'
            : '请先选择要删除的自定义视频源',
      });
      return;
    }
    setFeedback(null);
    setPendingDeleteKey(null);
    setPendingImport(null);
    setConfirmBatchDelete(true);
  };

  const handleConfirmBatchDelete = async () => {
    const selectedArray = selectedDeletableItems.map((s) => s.key);
    if (selectedArray.length === 0) {
      setConfirmBatchDelete(false);
      return;
    }

    let successCount = 0;
    let errorCount = 0;
    const errors: string[] = [];
    const failedKeys = new Set<string>();

    for (let i = 0; i < selectedArray.length; i++) {
      const key = selectedArray[i];
      setBusyMessage(`正在删除（${i + 1}/${selectedArray.length}）…`);
      try {
        await callSourceApi({ action: 'delete', key }, { silentError: true });
        successCount++;
      } catch (error) {
        errorCount++;
        failedKeys.add(key);
        const sourceName = sources.find((s) => s.key === key)?.name || key;
        errors.push(
          `${sourceName}: ${
            error instanceof Error ? error.message : '删除失败'
          }`
        );
      }
    }

    setBusyMessage(null);
    setConfirmBatchDelete(false);

    if (errorCount === 0) {
      const skippedHint =
        selectedConfigCount > 0
          ? `（已跳过 ${selectedConfigCount} 个不可删除的内置源）`
          : '';
      setFeedback({
        tone: 'success',
        message: `成功删除 ${successCount} 个视频源${skippedHint}`,
      });
      setSelectedSources(new Set());
      setLastSelectedIndex(null);
      setBatchMode(false);
    } else {
      setFeedback({
        tone: 'error',
        message: `删除完成：成功 ${successCount} 个，失败 ${errorCount} 个`,
        details: errors,
      });
      setSelectedSources(failedKeys);
    }

    await refreshConfig();
  };

  const handleExportConfig = () => {
    try {
      const exportConfig = {
        cache_time: config?.SiteConfig?.SiteInterfaceCacheTime || 7200,
        api_site: {} as Record<string, unknown>,
      };

      sources.forEach((source) => {
        if (!source.disabled) {
          exportConfig.api_site[source.key] = {
            api: source.api,
            name: source.name,
            ...(source.detail && { detail: source.detail }),
          };
        }
      });

      const dataStr = JSON.stringify(exportConfig, null, 2);
      const dataBlob = new Blob([dataStr], { type: 'application/json' });
      const url = URL.createObjectURL(dataBlob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `config_${new Date().toISOString().split('T')[0]}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      setFeedback({ tone: 'success', message: '配置文件已导出到下载文件夹' });
    } catch (error) {
      setFeedback({
        tone: 'error',
        message:
          '导出失败: ' + (error instanceof Error ? error.message : '未知错误'),
      });
    }
  };

  const handleImportConfig = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    if (!file.name.toLowerCase().endsWith('.json')) {
      setFeedback({ tone: 'error', message: '请选择 JSON 文件' });
      event.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const content = e.target?.result as string;
        const importConfig = JSON.parse(content);
        if (
          !importConfig.api_site ||
          typeof importConfig.api_site !== 'object'
        ) {
          setFeedback({
            tone: 'error',
            message: '配置文件格式错误：缺少 api_site 字段',
          });
          return;
        }
        setFeedback(null);
        setPendingDeleteKey(null);
        setConfirmBatchDelete(false);
        setPendingImport({ entries: Object.entries(importConfig.api_site) });
      } catch (error) {
        setFeedback({
          tone: 'error',
          message:
            '配置文件解析失败: ' +
            (error instanceof Error ? error.message : '文件格式错误'),
        });
      }
    };
    reader.onerror = () => {
      setFeedback({ tone: 'error', message: '文件读取失败' });
    };
    reader.readAsText(file);
    event.target.value = '';
  };

  const handleConfirmImport = async () => {
    if (!pendingImport) return;
    const { entries } = pendingImport;
    let successCount = 0;
    let errorCount = 0;
    const errors: string[] = [];

    for (let i = 0; i < entries.length; i++) {
      const [key, source] = entries[i];
      setBusyMessage(`正在导入（${i + 1}/${entries.length}）…`);
      try {
        if (!source || typeof source !== 'object' || Array.isArray(source)) {
          throw new Error(`${key}: 无效的配置对象`);
        }
        const sourceObj = source as {
          api?: string;
          name?: string;
          detail?: string;
        };
        if (!sourceObj.api || !sourceObj.name) {
          throw new Error(`${key}: 缺少必要字段 api 或 name`);
        }
        await callSourceApi(
          {
            action: 'add',
            key,
            name: sourceObj.name,
            api: sourceObj.api,
            detail: sourceObj.detail || '',
          },
          { silentError: true }
        );
        successCount++;
      } catch (error) {
        errorCount++;
        errors.push(
          `${key}: ${error instanceof Error ? error.message : '未知错误'}`
        );
      }
    }

    setBusyMessage(null);
    setPendingImport(null);

    if (errorCount === 0) {
      setFeedback({
        tone: 'success',
        message: `成功导入 ${successCount} 个视频源`,
      });
    } else {
      setFeedback({
        tone: 'error',
        message: `导入完成：成功 ${successCount} 个，失败 ${errorCount} 个`,
        details: errors,
      });
    }
  };

  const handleMoveSource = (from: number, to: number) => {
    if (from < 0 || to < 0 || to >= sources.length || from === to) return;
    setSources((prev) => arrayMove(prev, from, to));
    setOrderChanged(true);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = sources.findIndex((s) => s.key === active.id);
    const newIndex = sources.findIndex((s) => s.key === over.id);
    handleMoveSource(oldIndex, newIndex);
  };

  const handleSaveOrder = () => {
    const order = sources.map((s) => s.key);
    callSourceApi({ action: 'sort', order })
      .then(() => {
        setOrderChanged(false);
        setFeedback({ tone: 'success', message: '视频源排序已保存' });
      })
      .catch(() => undefined);
  };

  const handleResetOrder = () => {
    if (config?.SourceConfig) {
      setSources(config.SourceConfig);
    }
    setOrderChanged(false);
  };

  if (!config) {
    return (
      <div className='text-sm text-[rgb(var(--ui-text-muted))]'>加载中…</div>
    );
  }

  const colSpan = batchMode ? 8 : 7;

  return (
    <div className='space-y-5'>
      <InlineFeedback feedback={feedback} onDismiss={() => setFeedback(null)} />
      {busyMessage && (
        <p role='status' className='text-sm text-[rgb(var(--ui-text-muted))]'>
          {busyMessage}
        </p>
      )}

      <div className='flex flex-wrap items-center justify-between gap-3'>
        <h2 className='text-base font-semibold text-[rgb(var(--ui-text))]'>
          视频源列表
        </h2>

        <div className='flex flex-wrap items-center gap-2'>
          {orderChanged ? (
            <>
              <button
                type='button'
                onClick={handleResetOrder}
                className='ui-secondary-button ui-admin-compact'
              >
                撤销排序
              </button>
              <button
                type='button'
                onClick={handleSaveOrder}
                className='ui-primary-button ui-admin-compact'
              >
                保存排序
              </button>
            </>
          ) : !batchMode ? (
            <>
              <button
                type='button'
                onClick={handleToggleBatchMode}
                className='ui-secondary-button ui-admin-compact'
              >
                批量选择
              </button>

              <label htmlFor='admin-import-sources' className='relative'>
                <input
                  type='file'
                  id='admin-import-sources'
                  aria-label='导入视频源配置'
                  accept='.json'
                  onChange={handleImportConfig}
                  className='absolute inset-0 h-full w-full cursor-pointer opacity-0'
                />
                <span className='ui-secondary-button ui-admin-compact cursor-pointer'>
                  导入视频源
                </span>
              </label>

              <button
                type='button'
                onClick={handleExportConfig}
                className='ui-secondary-button ui-admin-compact'
              >
                导出视频源
              </button>

              <button
                type='button'
                onClick={() => setShowAddForm(!showAddForm)}
                className={`${
                  showAddForm ? 'ui-secondary-button' : 'ui-primary-button'
                } ui-admin-compact`}
              >
                {showAddForm ? '取消' : '添加视频源'}
              </button>
            </>
          ) : (
            <>
              <button
                type='button'
                onClick={handleToggleBatchMode}
                className='ui-secondary-button ui-admin-compact'
              >
                退出批量
              </button>
              <span className='text-xs tabular-nums text-[rgb(var(--ui-text-muted))]'>
                已选 {selectedSources.size} / {sources.length} 个
                {selectedConfigCount > 0
                  ? `（含 ${selectedConfigCount} 个内置源）`
                  : ''}
              </span>
              <button
                type='button'
                onClick={() => void handleBatchToggleStatus('enable')}
                disabled={
                  selectedDisabledItems.length === 0 || Boolean(busyMessage)
                }
                className='ui-secondary-button ui-admin-compact'
              >
                批量启用
              </button>
              <button
                type='button'
                onClick={() => void handleBatchToggleStatus('disable')}
                disabled={
                  selectedEnabledItems.length === 0 || Boolean(busyMessage)
                }
                className='ui-secondary-button ui-admin-compact'
              >
                批量禁用
              </button>
              <button
                type='button'
                onClick={handleRequestBatchDelete}
                disabled={
                  selectedDeletableItems.length === 0 || Boolean(busyMessage)
                }
                title={
                  selectedSources.size > 0 &&
                  selectedDeletableItems.length === 0
                    ? '内置配置文件源不支持删除，仅支持批量启用/禁用'
                    : undefined
                }
                className='ui-admin-compact ui-admin-danger-button'
              >
                批量删除
                {selectedDeletableItems.length > 0 && selectedConfigCount > 0
                  ? ` (${selectedDeletableItems.length})`
                  : ''}
              </button>
            </>
          )}
        </div>
      </div>

      {confirmBatchDelete && (
        <InlineConfirmBar
          title='确认批量删除'
          description={
            selectedConfigCount > 0
              ? `即将删除 ${selectedDeletableItems.length} 个自定义视频源（自动保留 ${selectedConfigCount} 个内置配置文件源），此操作不可撤销。`
              : `即将删除 ${selectedDeletableItems.length} 个视频源，此操作不可撤销。`
          }
          confirmLabel='确认删除'
          busy={Boolean(busyMessage)}
          onConfirm={() => void handleConfirmBatchDelete()}
          onCancel={() => setConfirmBatchDelete(false)}
        />
      )}

      {pendingImport && (
        <InlineConfirmBar
          title='确认导入视频源'
          description={`检测到 ${pendingImport.entries.length} 个视频源，是否继续导入？`}
          confirmLabel='确认导入'
          confirmVariant='primary'
          busy={Boolean(busyMessage)}
          onConfirm={() => void handleConfirmImport()}
          onCancel={() => setPendingImport(null)}
        />
      )}

      {showAddForm && (
        <div className='space-y-4 rounded-ui-sm border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] p-4'>
          <div className='grid grid-cols-1 gap-4 sm:grid-cols-2'>
            <div>
              <label
                htmlFor='admin-source-name'
                className='mb-1.5 block text-sm font-medium text-[rgb(var(--ui-text))]'
              >
                名称
              </label>
              <input
                id='admin-source-name'
                type='text'
                placeholder='例如：暴风资源'
                value={newSource.name}
                onChange={(e) =>
                  setNewSource((prev) => ({ ...prev, name: e.target.value }))
                }
                className={inputClass}
              />
            </div>
            <div>
              <label
                htmlFor='admin-source-key'
                className='mb-1.5 block text-sm font-medium text-[rgb(var(--ui-text))]'
              >
                Key
              </label>
              <input
                id='admin-source-key'
                type='text'
                placeholder='例如：bfzy'
                value={newSource.key}
                onChange={(e) =>
                  setNewSource((prev) => ({ ...prev, key: e.target.value }))
                }
                className={`${inputClass} font-mono`}
              />
            </div>
            <div>
              <label
                htmlFor='admin-source-api'
                className='mb-1.5 block text-sm font-medium text-[rgb(var(--ui-text))]'
              >
                API 地址
              </label>
              <input
                id='admin-source-api'
                type='text'
                placeholder='https://example.com/api.php/provide/vod'
                value={newSource.api}
                onChange={(e) =>
                  setNewSource((prev) => ({ ...prev, api: e.target.value }))
                }
                className={`${inputClass} font-mono`}
              />
            </div>
            <div>
              <label
                htmlFor='admin-source-detail'
                className='mb-1.5 block text-sm font-medium text-[rgb(var(--ui-text))]'
              >
                Detail 地址（选填）
              </label>
              <input
                id='admin-source-detail'
                type='text'
                placeholder='https://example.com'
                value={newSource.detail}
                onChange={(e) =>
                  setNewSource((prev) => ({ ...prev, detail: e.target.value }))
                }
                className={`${inputClass} font-mono`}
              />
            </div>
          </div>
          <div className='flex justify-end'>
            <button
              type='button'
              onClick={handleAddSource}
              disabled={!newSource.name || !newSource.key || !newSource.api}
              className='ui-primary-button ui-admin-compact w-full sm:w-auto'
            >
              添加视频源
            </button>
          </div>
        </div>
      )}

      <AdminTableShell label='视频源数据表格'>
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
          autoScroll={false}
          modifiers={[restrictToVerticalAxis, restrictToParentElement]}
        >
          <table className='min-w-full divide-y divide-[rgb(var(--ui-border))]'>
            <thead>
              <tr>
                <th className='px-2 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  排序
                </th>
                {batchMode && (
                  <th className='w-10 px-2 py-2'>
                    <AdminCheckbox
                      ariaLabel='选择全部视频源'
                      checked={allSelected}
                      indeterminate={someSelected}
                      disabled={sources.length === 0}
                      onChange={(checked) => handleSelectAll(checked)}
                    />
                  </th>
                )}
                <th className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  名称
                </th>
                <th className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  Key
                </th>
                <th className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  API 地址
                </th>
                <th className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  Detail 地址
                </th>
                <th className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  状态
                </th>
                <th className='px-3 py-2.5 text-right text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  操作
                </th>
              </tr>
            </thead>
            <SortableContext
              items={sources.map((s) => s.key)}
              strategy={verticalListSortingStrategy}
            >
              <tbody className='divide-y divide-[rgb(var(--ui-border)/0.65)]'>
                {sources.length === 0 ? (
                  <tr>
                    <td
                      colSpan={colSpan}
                      className='px-3 py-6 text-center text-sm text-[rgb(var(--ui-text-muted))]'
                    >
                      暂无视频源
                    </td>
                  </tr>
                ) : (
                  sources.map((source, index) => (
                    <DraggableRow
                      key={source.key}
                      source={source}
                      index={index}
                      sourceCount={sources.length}
                      colSpan={colSpan}
                      onMove={handleMoveSource}
                      batchMode={batchMode}
                      selected={selectedSources.has(source.key)}
                      onSelectSource={handleSelectSource}
                      onToggleEnable={handleToggleEnable}
                      onAskDelete={handleAskDelete}
                      confirmDelete={pendingDeleteKey === source.key}
                      busy={Boolean(busyMessage)}
                      onConfirmDelete={() =>
                        void handleConfirmDeleteSource(source.key)
                      }
                      onCancelDelete={() => setPendingDeleteKey(null)}
                    />
                  ))
                )}
              </tbody>
            </SortableContext>
          </table>
        </DndContext>
      </AdminTableShell>
    </div>
  );
}
