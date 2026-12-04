import { readdirSync, readFileSync } from 'node:fs';

const MB = 1024 * 1024;
const ATTACH_SETTLE_MS = 500;
const THREAD_ANSWER_MS = 30000;

export const PROCESS = {
  webkit: /(WebKit|WPE)(Web|GPU|Network)Process/,
  chromium: /chrom/i,
};

export function readBudget() {
  return JSON.parse(readFileSync(new URL('./boot-memory-budget.json', import.meta.url), 'utf8'));
}

export function processMemory(engine) {
  const found = [];
  for (const pid of readdirSync('/proc').filter((dir) => /^\d+$/.test(dir))) {
    try {
      const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      if (!PROCESS[engine].test(command)) continue;
      const rss = Number(readFileSync(`/proc/${pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)[1]) / 1024;
      const page = engine === 'webkit' ? /WebProcess/.test(command) : /--type=renderer/.test(command);
      found.push({ pid, rss, page });
    } catch {}
  }
  return found;
}

export function pagePeak(engine) {
  return Math.max(0, ...processMemory(engine).filter((p) => p.page).map((p) => p.rss));
}

function threadOf(url, usage) {
  return { url, heapMb: usage.usedSize / MB, buffersMb: (usage.backingStorageSize ?? 0) / MB };
}

function childChannel(cdp) {
  const children = [];
  const waiting = new Map();
  let serial = 0;
  cdp.on('Target.attachedToTarget', (event) => children.push(event));
  cdp.on('Target.receivedMessageFromTarget', (event) => {
    const message = JSON.parse(event.message);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  const send = async (child, method) => {
    const id = ++serial;
    const answer = new Promise((resolve, reject) => {
      waiting.set(id, resolve);
      setTimeout(() => reject(new Error(`${child.targetInfo.url} did not answer ${method} in ${THREAD_ANSWER_MS} ms`)), THREAD_ANSWER_MS);
    });
    await cdp.send('Target.sendMessageToTarget', { sessionId: child.sessionId, message: JSON.stringify({ id, method }) });
    const message = await answer;
    if (message.error) throw new Error(`${child.targetInfo.url} refused ${method}: ${message.error.message}`);
    return message.result;
  };
  return { children, send };
}

export async function threadMemory(page) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const channel = childChannel(cdp);
    await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: false });
    await new Promise((resolve) => setTimeout(resolve, ATTACH_SETTLE_MS));
    await cdp.send('HeapProfiler.collectGarbage');
    const threads = [threadOf(page.url(), await cdp.send('Runtime.getHeapUsage'))];
    for (const child of channel.children.filter((c) => c.targetInfo.type === 'worker')) {
      await channel.send(child, 'HeapProfiler.collectGarbage');
      threads.push(threadOf(child.targetInfo.url, await channel.send(child, 'Runtime.getHeapUsage')));
    }
    return threads;
  } finally {
    await cdp.detach().catch(() => {});
  }
}

function threadName(url) {
  const path = url.split('?')[0];
  return path.slice(path.lastIndexOf('/') + 1) || path;
}

export function tabVerdict(samples, budgetMb) {
  const lines = [];
  let peakMb = 0;
  for (const { when, threads } of samples) {
    const totalMb = threads.reduce((sum, t) => sum + t.heapMb + t.buffersMb, 0);
    peakMb = Math.max(peakMb, totalMb);
    lines.push(`tab memory ${when}: ${Math.round(totalMb)} MB in ${threads.length} threads`);
    for (const t of threads) lines.push(`  ${threadName(t.url)}: heap ${Math.round(t.heapMb)} MB, buffers ${Math.round(t.buffersMb)} MB`);
  }
  const ok = peakMb <= budgetMb;
  if (!ok) lines.push(`tab memory peak ${Math.round(peakMb)} MB is over the ${budgetMb} MB budget`);
  return { ok, peakMb: Math.round(peakMb), lines };
}
