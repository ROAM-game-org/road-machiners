import { takeBrowserSlot } from './browser-slot.mjs';
import { drawsInSoftware } from '../src/render/renderer-kind.ts';

const ANGLE = {
  darwin: ['--use-angle=metal'],
  linux: ['--use-angle=vulkan', '--enable-features=Vulkan', '--disable-vulkan-surface'],
  win32: ['--use-angle=vulkan', '--enable-features=Vulkan', '--disable-vulkan-surface'],
};
const SOFTWARE_LAUNCH_ATTEMPTS = 4;
const SOFTWARE_LAUNCH_PAUSE_MS = 10000;
const SOFTWARE_ONLY = ['--disable-dev-shm-usage'];

export function gpuArgs(backend = 'default') {
  if (backend === 'd3d11') {
    if (process.platform !== 'win32') throw new Error('D3D11 exists only on Windows');
    return ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-dev-shm-usage'];
  }
  const angle = ANGLE[process.platform];
  if (!angle) return null;
  return [...angle, '--enable-gpu', '--ignore-gpu-blocklist', '--disable-dev-shm-usage'];
}

export function rendererOf(page) {
  return page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    return gl ? gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) : 'no WebGL2';
  });
}

export function isSoftware(renderer) {
  return drawsInSoftware(renderer);
}

function warnSoftware(renderer) {
  const bar = '!'.repeat(72);
  console.error(`${bar}\nNO GPU. Chromium draws in software: ${renderer}.\nThis run is many times slower than on the GPU, and its frame rates mean nothing.\n${bar}`);
}

async function probe(browser) {
  const page = await browser.newPage();
  const renderer = await rendererOf(page);
  await page.close();
  return renderer;
}

const MUTED = '--mute-audio';

async function launchGpu(chromium, { backend, ...options }) {
  const args = gpuArgs(backend);
  if (args === null) return { browser: null, why: `there are no GPU flags for ${process.platform}` };
  try {
    return { browser: await chromium.launch({ ...options, args: [...args, MUTED, ...(options.args ?? [])] }) };
  } catch (error) {
    return { browser: null, why: `Chromium with the GPU flags did not start: ${error.message.split('\n')[0]}` };
  }
}

async function launchSoftware(chromium, { backend, ...options }, why) {
  for (let attempt = 1; ; attempt++) {
    const browser = await chromium.launch({ ...options, args: [...SOFTWARE_ONLY, MUTED, ...(options.args ?? [])] });
    try {
      return { browser, software: true, renderer: `${await probe(browser)}, since ${why}` };
    } catch (error) {
      await browser.close().catch(() => {});
      if (attempt >= SOFTWARE_LAUNCH_ATTEMPTS) throw error;
      console.log(`The software browser crashed on start, attempt ${attempt}. Trying again.`);
      await new Promise((done) => setTimeout(done, SOFTWARE_LAUNCH_PAUSE_MS * attempt));
    }
  }
}

async function launched(chromium, options) {
  const gpu = await launchGpu(chromium, options);
  if (gpu.browser === null) return launchSoftware(chromium, options, gpu.why);
  const renderer = await probe(gpu.browser);
  return { browser: gpu.browser, software: isSoftware(renderer), renderer };
}

async function inSlot(launch) {
  const release = await takeBrowserSlot();
  try {
    const run = await launch();
    run.browser.on('disconnected', release);
    return run;
  } catch (error) {
    release();
    throw error;
  }
}

export async function launchChromium(chromium, options = {}) {
  const run = await inSlot(() => process.env.PLAYTEST_FORCE_SOFTWARE === "1"
    ? launchSoftware(chromium, options, "GPU browser crashed in the preceding attempt")
    : launched(chromium, options));
  if (run.software) warnSoftware(run.renderer);
  else console.log(`renderer ${run.renderer}`);
  return run;
}

export function launchSoftwareChromium(chromium, options = {}) {
  return inSlot(() => launchSoftware(chromium, options, 'the check draws in software on purpose'));
}
