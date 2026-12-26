import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';

import type { SeriesIntroOutroConfig } from '@/lib/intro-outro-skip';

import IntroOutroSkipPopover from './IntroOutroSkipPopover';

describe('IntroOutroSkipPopover', () => {
  const defaultConfig: SeriesIntroOutroConfig = {
    enabled: true,
    introSec: 90,
    outroSec: 120,
    updatedAt: 1000,
  };

  it('renders trigger button with summary only when enabled and configured', () => {
    const { rerender } = render(
      <IntroOutroSkipPopover
        config={null}
        duration={2400}
        getCurrentTime={() => 0}
        onChange={jest.fn()}
        onClear={jest.fn()}
      />
    );

    const trigger = screen.getByRole('button', { name: /片头片尾/ });
    expect(trigger).toHaveClass('ui-secondary-button');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).not.toHaveTextContent('片头 1:30');

    rerender(
      <IntroOutroSkipPopover
        config={defaultConfig}
        duration={2400}
        getCurrentTime={() => 0}
        onChange={jest.fn()}
        onClear={jest.fn()}
      />
    );
    expect(trigger).toHaveTextContent('片头 1:30 · 片尾 2:00');

    rerender(
      <IntroOutroSkipPopover
        config={{ ...defaultConfig, outroSec: 0 }}
        duration={2400}
        getCurrentTime={() => 0}
        onChange={jest.fn()}
        onClear={jest.fn()}
      />
    );
    expect(trigger).toHaveTextContent('片头 1:30');
    expect(trigger).not.toHaveTextContent('片尾 2:00');
    expect(trigger).not.toHaveTextContent('·');

    rerender(
      <IntroOutroSkipPopover
        config={{ ...defaultConfig, introSec: 0 }}
        duration={2400}
        getCurrentTime={() => 0}
        onChange={jest.fn()}
        onClear={jest.fn()}
      />
    );
    expect(trigger).toHaveTextContent('片尾 2:00');
    expect(trigger).not.toHaveTextContent('片头 1:30');
    expect(trigger).not.toHaveTextContent('·');

    rerender(
      <IntroOutroSkipPopover
        config={{ ...defaultConfig, enabled: false }}
        duration={2400}
        getCurrentTime={() => 0}
        onChange={jest.fn()}
        onClear={jest.fn()}
      />
    );
    expect(trigger).not.toHaveTextContent('片头 1:30');
  });

  it('opens on click and closes on Escape, outside click, and second trigger click', () => {
    render(
      <div>
        <button type='button'>outside</button>
        <IntroOutroSkipPopover
          config={defaultConfig}
          duration={2400}
          getCurrentTime={() => 45}
          onChange={jest.fn()}
          onClear={jest.fn()}
        />
      </div>
    );

    const trigger = screen.getByRole('button', { name: /片头片尾/ });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const dialog = screen.getByRole('dialog', { name: '跳过片头片尾设置' });
    expect(dialog).toBeInTheDocument();

    // Clicking inside dialog keeps it open
    fireEvent.mouseDown(dialog);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // Escape closes dialog and returns focus to trigger
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();

    // Reopen and close by clicking outside
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('button', { name: 'outside' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Reopen and toggle closed via trigger
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(trigger);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('toggles master switch and updates intro/outro values via steppers and zero buttons', () => {
    const onChange = jest.fn();
    render(
      <IntroOutroSkipPopover
        config={defaultConfig}
        duration={2400}
        getCurrentTime={() => 100}
        onChange={onChange}
        onClear={jest.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /片头片尾/ }));

    expect(screen.getByTestId('intro-skip-value')).toHaveTextContent('1:30');
    expect(screen.getByTestId('outro-skip-value')).toHaveTextContent('2:00');

    const toggle = screen.getByRole('switch', { name: '跳过片头片尾' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);
    expect(onChange).toHaveBeenLastCalledWith({
      enabled: false,
      introSec: 90,
      outroSec: 120,
    });

    fireEvent.click(screen.getByRole('button', { name: '片头 -5s' }));
    expect(onChange).toHaveBeenLastCalledWith({
      enabled: true,
      introSec: 85,
      outroSec: 120,
    });

    fireEvent.click(screen.getByRole('button', { name: '片头 +5s' }));
    expect(onChange).toHaveBeenLastCalledWith({
      enabled: true,
      introSec: 95,
      outroSec: 120,
    });

    fireEvent.click(screen.getByRole('button', { name: '片头清零' }));
    expect(onChange).toHaveBeenLastCalledWith({
      enabled: true,
      introSec: 0,
      outroSec: 120,
    });

    fireEvent.click(screen.getByRole('button', { name: '片尾 -5s' }));
    expect(onChange).toHaveBeenLastCalledWith({
      enabled: true,
      introSec: 90,
      outroSec: 115,
    });

    fireEvent.click(screen.getByRole('button', { name: '片尾 +5s' }));
    expect(onChange).toHaveBeenLastCalledWith({
      enabled: true,
      introSec: 90,
      outroSec: 125,
    });

    fireEvent.click(screen.getByRole('button', { name: '片尾清零' }));
    expect(onChange).toHaveBeenLastCalledWith({
      enabled: true,
      introSec: 90,
      outroSec: 0,
    });
  });

  it('captures current playback time for intro and outro and auto-enables when > 0', () => {
    const onChange = jest.fn();
    let currentTime = 94.6;
    render(
      <IntroOutroSkipPopover
        config={null}
        duration={2400}
        getCurrentTime={() => currentTime}
        onChange={onChange}
        onClear={jest.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /片头片尾/ }));

    // Fresh unconfigured state hides reset button and disables -5s / 清零
    expect(
      screen.queryByRole('button', { name: '全部重置' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '片头 -5s' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '片头清零' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '片尾 -5s' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '片尾清零' })).toBeDisabled();

    // Capture intro at 94.6s -> rounds to 95 and auto-enables
    fireEvent.click(screen.getByRole('button', { name: '片头设为当前进度' }));
    expect(onChange).toHaveBeenLastCalledWith({
      enabled: true,
      introSec: 95,
      outroSec: 0,
    });

    // Capture outro at 2274.4s of 2400s -> duration - currentTime = 125.6 -> 126 and auto-enables
    currentTime = 2274.4;
    fireEvent.click(screen.getByRole('button', { name: '片尾设为当前进度' }));
    expect(onChange).toHaveBeenLastCalledWith({
      enabled: true,
      introSec: 0,
      outroSec: 126,
    });

    // Capturing at 0s does not force-enable
    currentTime = 0;
    fireEvent.click(screen.getByRole('button', { name: '片头设为当前进度' }));
    expect(onChange).toHaveBeenLastCalledWith({
      enabled: false,
      introSec: 0,
      outroSec: 0,
    });
  });

  it('disables outro current-time capture when duration is unavailable and invokes onClear on reset', () => {
    const onClear = jest.fn();
    render(
      <IntroOutroSkipPopover
        config={{ enabled: true, introSec: 600, outroSec: 600, updatedAt: 1 }}
        duration={0}
        getCurrentTime={() => 30}
        onChange={jest.fn()}
        onClear={onClear}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /片头片尾/ }));

    expect(
      screen.getByRole('button', { name: '片尾设为当前进度' })
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: '片头 +5s' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '片尾 +5s' })).toBeDisabled();
    expect(
      screen.getByText('仅对本剧生效 · 到达片尾前自动预加载下一集')
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '全部重置' }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it('stops Escape key propagation while open so window-level Escape handlers do not fire', () => {
    const windowEscape = jest.fn();
    window.addEventListener('keydown', windowEscape);
    try {
      render(
        <IntroOutroSkipPopover
          config={null}
          duration={1200}
          getCurrentTime={() => 30}
          onChange={jest.fn()}
          onClear={jest.fn()}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /片头片尾/ }));
      expect(screen.getByRole('dialog')).toBeInTheDocument();

      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(windowEscape).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', windowEscape);
    }
  });
});
