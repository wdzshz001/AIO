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

/** STV 重试/冷却日志 → 一句可读状态；只做展示，不改变任何取数行为 */
const STV_STATUS_HINTS: Record<string, string> = {
  'retry on next domain': '正在换域名重试…',
  'skip domain in cooldown': '域名冷却中，稍后自动重试',
  'same exit marked down': '线路暂时不可用，稍后自动重试',
  'domain code7 cooldown': '站点会话冷却中，稍后自动重试',
};

/** 白名单之外的日志（含后台预取）不映射到界面状态 */
export function stvStatusHint(message: string): string | undefined {
  for (const [prefix, hint] of Object.entries(STV_STATUS_HINTS)) {
    if (message.startsWith(prefix)) return hint;
  }
  return undefined;
}

type DiagListener = (entry: LogEntry) => void;
const listeners = new Set<DiagListener>();

/** 订阅诊断日志（如把站点重试状态透到阅读器）；返回取消订阅函数 */
export function subscribeDiag(cb: DiagListener): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function logEvent(tag: string, message: string, data?: unknown): void {
  const entry: LogEntry = { at: Date.now(), tag, message, data };
  try {
    const list = read();
    list.push(entry);
    write(list);
  } catch {
    /* ignore */
  }
  // 单个订阅者抛错不影响日志写入与其它订阅者
  for (const cb of listeners) {
    try {
      cb(entry);
    } catch {
      /* ignore */
    }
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
