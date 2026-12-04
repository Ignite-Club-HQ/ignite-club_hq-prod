import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const route = vi.hoisted(() => ({ pathname: '/', platform: 'android' }));
vi.mock('react-router-dom', () => ({ useLocation: () => route }));
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => route.platform },
}));
vi.mock('@capacitor/app', () => ({ App: { addListener: vi.fn().mockResolvedValue({ remove: vi.fn() }) } }));
vi.mock('@capacitor/keyboard', () => ({ Keyboard: {
  addListener: vi.fn().mockResolvedValue({ remove: vi.fn() }),
  setAccessoryBarVisible: vi.fn().mockResolvedValue(undefined),
} }));
vi.mock('@/lib/statusBarControl', () => ({ applyStatusBar: vi.fn(), refreshStatusBar: vi.fn() }));

import { StatusBarManager } from './StatusBarManager';
import { applyStatusBar, refreshStatusBar } from '@/lib/statusBarControl';

beforeEach(() => {
  vi.clearAllMocks();
  route.pathname = '/';
  route.platform = 'android';
});

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('style');
  document.documentElement.className = '';
  localStorage.removeItem('app-theme');
  vi.unstubAllGlobals();
});

describe('iOS safe-area and appearance ownership', () => {
  function prepareIOS() {
    route.platform = 'ios';
    const media = { matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    vi.stubGlobal('matchMedia', () => media);
    return media;
  }
  it('uses only the reported native safe area without a synthetic second inset', async () => {
    prepareIOS();
    document.documentElement.style.setProperty('--safe-area-inset-top', '0px');
    render(<StatusBarManager />);
    await waitFor(() => expect(document.documentElement.style.getPropertyValue('--safe-area-top')).toBe('0px'));
  });
  it('preserves the Dynamic Island safe area reported by the full-screen WebView', async () => {
    prepareIOS();
    document.documentElement.style.setProperty('--safe-area-inset-top', '59px');
    render(<StatusBarManager />);
    await waitFor(() => expect(document.documentElement.style.getPropertyValue('--safe-area-top')).toBe('59px'));
  });
  it('rechecks the header colour when a club changes background without changing appearance mode', async () => {
    prepareIOS();
    render(<StatusBarManager />);
    vi.mocked(applyStatusBar).mockClear();
    document.documentElement.style.setProperty('--background', '200 20% 12%');
    await waitFor(() => expect(applyStatusBar).toHaveBeenCalled());
  });
  it('follows system changes only when the saved preference is system', () => {
    const media = prepareIOS();
    localStorage.setItem('app-theme', 'system');
    render(<StatusBarManager />);
    const change = media.addEventListener.mock.calls[0]?.[1];
    expect(typeof change).toBe('function');
    media.matches = true;
    change();
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    localStorage.setItem('app-theme', 'light');
    document.documentElement.className = 'light';
    change();
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });
});

describe('Android header inset ownership', () => {
  it('does not force an extra 24px gap when Android reserves the top inset', async () => {
    document.documentElement.style.setProperty('--safe-area-inset-top', '0px');
    render(<StatusBarManager />);
    await waitFor(() => expect(document.documentElement.style.getPropertyValue('--safe-area-top')).toBe('0px'));
  });

  it('keeps the reported top inset when Android passes it to the WebView', async () => {
    document.documentElement.style.setProperty('--safe-area-inset-top', '28px');
    render(<StatusBarManager />);
    await waitFor(() => expect(document.documentElement.style.getPropertyValue('--safe-area-top')).toBe('28px'));
  });

  it('does not force native repaint on ordinary navigation', async () => {
    document.documentElement.className = 'dark';
    const view = render(<StatusBarManager />);
    route.pathname = '/settings';
    view.rerender(<StatusBarManager />);
    expect(refreshStatusBar).not.toHaveBeenCalled();
    expect(applyStatusBar).toHaveBeenCalled();
  });

  it('ignores unrelated root class changes but applies a real theme change', async () => {
    document.documentElement.className = 'dark';
    render(<StatusBarManager />);
    vi.mocked(applyStatusBar).mockClear();
    document.documentElement.classList.add('rm');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(applyStatusBar).not.toHaveBeenCalled();
    document.documentElement.classList.remove('dark');
    await waitFor(() => expect(applyStatusBar).toHaveBeenCalledTimes(1));
  });
});