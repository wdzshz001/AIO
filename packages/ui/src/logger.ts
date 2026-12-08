interface LogEntry {
  at: number;
  tag: string;
  message: string;
  data?: unknown;
}

const KEY = 'agg.diag.logs.v1';
const MAX_AGE = 10 * 60_000;
const MAX_ENTRIES = 500;
let installed = false;

function read(): LogEntry[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    const now = Date.now();
    return list.filter(
      (x) =>
        x &&
        typeof x.at === 'number' &&
        now - x.at <= MAX_AGE &&
        typeof x.tag === 'string' &&
        typeof x.message === 'string',
    );
  } catch {
    return [];
  }
}

function write(list: LogEntry[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(-MAX_ENTRIES)));
  } catch {
    /* ignore quota */
  }
}

function stringifyData(data: unknown): string {
  if (data === undefined) return '';
  try {
    return ' ' + JSON.stringify(data);
  } catch {
    return ' [data]';
  }
}

export function logEvent(tag: string, message: string, data?: unknown): void {
  try {
    const list = read();
    list.push({ at: Date.now(), tag, message, data });
    write(list);
  } catch {
    /* ignore */
  }
}

export function initLogger(): void {
  if (installed) return;
  installed = true;
  (globalThis as { __aggLog?: (tag: string, message: string, data?: unknown) => void }).__aggLog =
    (tag, message, data) => logEvent(tag, message, data);
  window.addEventListener('error', (event) => {
    logEvent('error', event.message || 'window error', {
      file: event.filename,
      line: event.lineno,
    });
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    logEvent('error', 'unhandled rejection', {
      reason: reason instanceof Error ? reason.message : String(reason),
    });
  });
}

export function getRecentLogText(): string {
  const list = read();
  const now = Date.now();
  const recent = list.filter((x) => now - x.at <= MAX_AGE);
  const header = [
    `聚合阅读诊断日志`,
    `导出时间: ${new Date().toLocaleString()}`,
    `条目数: ${recent.length}`,
    '----------------------------------------',
  ];
  const lines = recent.map((x) => {
    const time = new Date(x.at).toLocaleTimeString();
    return `[${time}] ${x.tag}: ${x.message}${stringifyData(x.data)}`;
  });
  return [...header, ...lines].join('\n');
}

/** 生成文本文件下载；Android WebView 不支持时用户仍可在设置页复制日志 */
export function downloadLogText(prefix = ''): string {
  const body = getRecentLogText();
  const text = prefix ? `${prefix}\n${body}` : body;
  try {
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `agg-diag-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  } catch {
    /* ignore */
  }
  return text;
}
