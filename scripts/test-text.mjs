/**
 * 文本 / 链接 / 订阅配置 纯函数回归测试。
 *
 * 重点是正文广告清洗（ttks、笔趣阁类水印）与订阅解析的确定性部分：
 * 改清洗正则、改 resolveHref 升级规则、改自动匹配默认值时，这里立刻能挡住回归。
 * 不依赖 DOM，因此不需要引入 jsdom/linkedom，也不改任何运行时代码。
 */
import assert from 'node:assert/strict';
import { cleanNovelParagraph, cleanNovelParagraphs, isNovelAdParagraph } from '../packages/adapters/src/textClean.ts';
import { absUrl, clean, normalizeChapterTitle } from '../packages/core/src/dom.ts';
import { applyLinkTemplate, resolveHref } from '../packages/adapters/src/subscription/format.ts';
import { autoMatchOf, finalBaseUrl, guessBaseUrl, parseHeaderLines } from '../packages/adapters/src/subscription/config.ts';
import { jsonPath } from '../packages/adapters/src/subscription/jsonpath.ts';
import { isSupportedByPlatform, normalizeKeyword } from '../packages/adapters/src/subscription/engine.ts';

// 1. clean：折叠空白、零宽字符、\u00a0
assert.equal(clean('  a\u200b\t b \n c '), 'a b\nc');
assert.equal(clean(null), '');
assert.equal(clean('  '), '');

// 2. absUrl：相对 / 绝对 / 锚点 / js 伪协议
assert.equal(absUrl('/p/1', 'https://a.com/dir/'), 'https://a.com/p/1');
assert.equal(absUrl('p/1', 'https://a.com/dir/'), 'https://a.com/dir/p/1');
assert.equal(absUrl('https://b.com/x', 'https://a.com'), 'https://b.com/x');
assert.equal(absUrl('#top', 'https://a.com'), undefined);
assert.equal(absUrl('javascript:void(0)', 'https://a.com'), undefined);
assert.equal(absUrl(null, 'https://a.com'), undefined);
assert.equal(normalizeChapterTitle('第一章（3）'), '第一章');
assert.equal(normalizeChapterTitle('  第二章（12）  '), '第二章');

// 3. 正文清洗：空白归一化、广告截断、裸网址
assert.equal(cleanNovelParagraph('  正文\u00a0内容\u3000  '), '正文 内容');
assert.equal(cleanNovelParagraph(''), '');
assert.equal(cleanNovelParagraph('这是正文内容。本书首发，追书就去 xxx.com'), '这是正文内容。');
assert.equal(cleanNovelParagraph('前文内容，由于缓存原因，请用户直接浏览器访问'), '前文内容');
assert.equal(cleanNovelParagraph('这是一段正文，海量小说在 www.example.com 请收藏'), '这是一段正文');
assert.equal(cleanNovelParagraph('正常句子 https://ads.example.com/x'), '正常句子');
assert.equal(cleanNovelParagraph('这是一段正常的正文，没有广告。'), '这是一段正常的正文，没有广告。');

// 4. 整段广告判定与批量清洗
assert.equal(isNovelAdParagraph('记住本站 www.example.com'), true);
assert.equal(isNovelAdParagraph('本书首发，追书就去 69shu.com'), true);
assert.equal(isNovelAdParagraph('   '), true);
assert.equal(isNovelAdParagraph('这是一段很普通的正文内容，讲的是一个平常的故事。'.repeat(12)), false, '长段落不参与广告判定');
assert.deepEqual(
  cleanNovelParagraphs([
    '  第一章 正文  ',
    '记住本站 www.example.com',
    '',
    '本书首发，追书就去 69shu.com',
    '  第二段正文\u00a0内容  ',
  ]),
  ['第一章 正文', '第二段正文 内容'],
);

// 5. 订阅链接模板与 http→https 同域升级（girigiri 旧实现 0 结果的根因）
assert.equal(applyLinkTemplate('/detail/{value}.html', '42'), '/detail/42.html');
assert.equal(applyLinkTemplate('a{value}b{value}c', 'X'), 'aXbXc');
assert.equal(applyLinkTemplate(undefined, 'raw'), 'raw');
assert.equal(applyLinkTemplate('   ', 'raw'), 'raw');
assert.equal(resolveHref('https://bg.example.com/x', 'http://bg.example.com/p/1.html'), 'https://bg.example.com/p/1.html');
assert.equal(resolveHref('https://www.a.com', 'http://a.com/p'), 'https://a.com/p');
assert.equal(resolveHref('https://a.com', 'http://b.com/p'), 'http://b.com/p', '不同域不升级');
assert.equal(resolveHref('https://a.com/dir/', 'p/1'), 'https://a.com/dir/p/1');
assert.equal(resolveHref('https://a.com', '#top'), undefined);
assert.equal(resolveHref('https://a.com', null), undefined);

// 6. 自动匹配默认值 / 基准域 / 头信息解析
assert.deepEqual(autoMatchOf({}), {
  enabled: true,
  searchUseOnlyFirstWord: true,
  searchRemoveSpecial: true,
  searchUseSubjectNamesCount: 1,
  preferShorterName: true,
  filterByEpisodeSort: true,
});
assert.deepEqual(
  autoMatchOf({ autoMatch: { enabled: false, searchUseSubjectNamesCount: 3 }, selectorSubjectFormatA: { preferShorterName: false } }),
  {
    enabled: false,
    searchUseOnlyFirstWord: true,
    searchRemoveSpecial: true,
    searchUseSubjectNamesCount: 3,
    preferShorterName: false,
    filterByEpisodeSort: true,
  },
);
assert.equal(finalBaseUrl({ rawBaseUrl: 'https://bg.girigirilove.com///', searchUrl: 'https://x.com/api' }), 'https://bg.girigirilove.com');
assert.equal(finalBaseUrl({ searchUrl: 'https://api.example.com/v1/list?x=1' }), 'https://api.example.com');
assert.equal(guessBaseUrl('https://a.com/p/1'), 'https://a.com');
assert.equal(guessBaseUrl('notaurl///'), 'notaurl');
assert.equal(guessBaseUrl(''), '');
assert.deepEqual(parseHeaderLines('User-Agent: Foo\nReferer: https://a.com\nCookie: a=1; b=2:3\n:bad\nno colon'), {
  'User-Agent': 'Foo',
  Referer: 'https://a.com',
  Cookie: 'a=1; b=2:3',
});
assert.deepEqual(parseHeaderLines(undefined), {});

// 7. 极简 JSONPath：点路径、通配符、多键、缺失
assert.deepEqual(jsonPath({ a: { b: [{ c: 1 }, { c: 2 }] } }, '$.a.b[*].c'), [1, 2]);
assert.deepEqual(jsonPath([{ url: 'u1', link: 'l1' }, { url: 'u2' }], "$[*]['url', 'link']"), ['u1', 'l1', 'u2']);
assert.deepEqual(jsonPath({ info: { rows: [{ vod_id: 'x' }] } }, '$.info.rows[*].vod_id'), ['x']);
assert.deepEqual(jsonPath({ a: 1 }, '$.missing.path'), []);
assert.deepEqual(jsonPath({ a: 1 }, '$'), [{ a: 1 }]);
assert.deepEqual(jsonPath({ a: [1, 2, 3] }, '$.a[*]'), [1, 2, 3]);

// 8. 关键词归一化与平台能力判断
assert.equal(normalizeKeyword('【剧场版】孤独摇滚！ 第二季', {}), '孤独摇滚');
assert.equal(normalizeKeyword('进击的巨人 第二季', {}), '进击的巨人');
assert.equal(normalizeKeyword('孤独摇滚 第二季', { autoMatch: { searchUseOnlyFirstWord: false } }), '孤独摇滚 第二季');
assert.equal(isSupportedByPlatform(undefined), true);
assert.equal(isSupportedByPlatform([]), true);
assert.equal(isSupportedByPlatform(['HLSJS']), true);
assert.equal(isSupportedByPlatform(['only-on-desktop']), false);

console.log('text/format tests OK');
