import { describe, expect, it } from 'vitest';
import type { DownloadFile } from '../catalog';
import { detectDevice, recommendFile } from '../device';

const UA = {
  androidChrome: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  ipadDesktop: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  macChrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  winChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  winArmEdge: 'Mozilla/5.0 (Windows NT 10.0; ARM64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0',
  linuxFirefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0',
  linuxArm: 'Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  chromebook: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  bot: 'Googlebot/2.1 (+http://www.google.com/bot.html)',
};

describe('detectDevice', () => {
  it('detects phones before desktops (Android UAs say Linux, iPhone UAs say Mac OS X)', () => {
    expect(detectDevice({ userAgent: UA.androidChrome })).toEqual({ os: 'android', arch: null });
    expect(detectDevice({ userAgent: UA.iphone, maxTouchPoints: 5 })).toEqual({ os: 'ios', arch: null });
  });

  it('treats an iPad asking for the desktop site as iOS', () => {
    expect(detectDevice({ userAgent: UA.ipadDesktop, maxTouchPoints: 5 }).os).toBe('ios');
    expect(detectDevice({ userAgent: UA.macSafari, maxTouchPoints: 0 }).os).toBe('macos');
  });

  it('detects Windows and its CPU', () => {
    expect(detectDevice({ userAgent: UA.winChrome })).toEqual({ os: 'windows', arch: 'x64' });
    expect(detectDevice({ userAgent: UA.winArmEdge })).toEqual({ os: 'windows', arch: 'arm64' });
    expect(detectDevice({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; Xbox; Microsoft) Edge/18' }).os).toBe('windows');
    // Chromium on Windows on Arm still sends "Win64; x64"; client hints win
    expect(detectDevice({ userAgent: UA.winChrome, platform: 'Windows', architecture: 'arm', bitness: '64' }).arch).toBe('arm64');
  });

  it('says Apple Silicon only with a positive hint', () => {
    expect(detectDevice({ userAgent: UA.macSafari })).toEqual({ os: 'macos', arch: null });
    expect(detectDevice({ userAgent: UA.macSafari, gpuRenderer: 'Apple GPU' }).arch).toBeNull();
    expect(detectDevice({ userAgent: UA.macChrome, platform: 'macOS', architecture: 'arm', bitness: '64' })).toEqual({ os: 'macos', arch: 'arm64' });
    expect(detectDevice({ userAgent: UA.macChrome, platform: 'macOS', architecture: 'x86', bitness: '64' }).arch).toBe('x64');
    expect(detectDevice({ userAgent: UA.macChrome, gpuRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Unspecified Version)' }).arch).toBe('arm64');
    expect(detectDevice({ userAgent: UA.macChrome, gpuRenderer: 'ANGLE (Intel Inc., Intel(R) Iris(TM) Plus Graphics 655, OpenGL 4.1)' }).arch).toBe('x64');
  });

  it('detects Linux and its CPU', () => {
    expect(detectDevice({ userAgent: UA.linuxFirefox })).toEqual({ os: 'linux', arch: 'x64' });
    expect(detectDevice({ userAgent: UA.linuxArm })).toEqual({ os: 'linux', arch: 'arm64' });
  });

  it('gives up on ChromeOS, bots and empty input', () => {
    expect(detectDevice({ userAgent: UA.chromebook }).os).toBeNull();
    expect(detectDevice({ userAgent: UA.bot }).os).toBeNull();
    expect(detectDevice({ userAgent: '' })).toEqual({ os: null, arch: null });
  });
});

describe('recommendFile', () => {
  const file = (os: DownloadFile['os'], arch: DownloadFile['arch'], ext: DownloadFile['ext']): DownloadFile => ({
    name: `FunPrinting-Setup${arch ? `-${arch}` : ''}.${ext}`,
    url: 'https://github.com/FunPrinting/funprinting-desktop/releases/download/v1/x',
    sizeBytes: 1,
    os,
    arch,
    ext,
    version: 'v1',
    publishedAt: null,
  });
  const split = [file('windows', 'x64', 'exe'), file('windows', 'arm64', 'exe'), file('macos', 'arm64', 'dmg'), file('macos', 'arm64', 'zip'), file('macos', 'x64', 'dmg'), file('linux', 'x64', 'AppImage')];

  it('picks the build for the detected CPU, .dmg before .zip', () => {
    expect(recommendFile(split, { os: 'macos', arch: 'arm64' })?.name).toBe('FunPrinting-Setup-arm64.dmg');
    expect(recommendFile(split, { os: 'macos', arch: 'x64' })?.name).toBe('FunPrinting-Setup-x64.dmg');
    expect(recommendFile(split, { os: 'windows', arch: 'arm64' })?.name).toBe('FunPrinting-Setup-arm64.exe');
  });

  it('does not guess a Mac chip, but assumes x64 for an unknown PC', () => {
    expect(recommendFile(split, { os: 'macos', arch: null })).toBeNull();
    expect(recommendFile(split, { os: 'windows', arch: null })?.name).toBe('FunPrinting-Setup-x64.exe');
    expect(recommendFile([file('macos', 'arm64', 'dmg')], { os: 'macos', arch: null })?.name).toBe('FunPrinting-Setup-arm64.dmg');
  });

  it('uses a build without architecture for any CPU', () => {
    const partner = [file('windows', null, 'exe'), file('macos', null, 'dmg')];
    expect(recommendFile(partner, { os: 'macos', arch: 'arm64' })?.name).toBe('FunPrinting-Setup.dmg');
    expect(recommendFile(partner, { os: 'windows', arch: null })?.name).toBe('FunPrinting-Setup.exe');
  });

  it('suggests nothing for other platforms or an unknown device', () => {
    expect(recommendFile(split, { os: 'android', arch: null })).toBeNull();
    expect(recommendFile(split, { os: null, arch: null })).toBeNull();
    expect(recommendFile([file('linux', 'arm64', 'AppImage')], { os: 'linux', arch: 'x64' })).toBeNull();
  });
});
