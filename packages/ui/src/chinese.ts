import { loadPrefs } from './store.ts';
import { toSimplified } from './simplified.ts';

export { toSimplified } from './simplified.ts';

/** 按当前阅读设置转换显示文本（卡片、列表、详情通用） */
export function displayText(text: string | undefined | null): string {
  const value = text ?? '';
  return loadPrefs().t2s ? toSimplified(value) : value;
}
