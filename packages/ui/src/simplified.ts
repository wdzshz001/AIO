import { Converter } from 'opencc-js';

let converter: ((text: string) => string) | null = null;
const memo = new Map<string, string>();

/** 繁体 → 简体（OpenCC t2s）。独立模块，避免 store 与 chinese 循环依赖。 */
export function toSimplified(text: string | undefined | null): string {
  if (!text) return text ?? '';
  const cached = memo.get(text);
  if (cached != null) return cached;
  try {
    converter ??= Converter({ from: 't', to: 'cn' });
    const converted = converter(text);
    if (memo.size > 4000) memo.clear();
    memo.set(text, converted);
    return converted;
  } catch {
    return text;
  }
}
