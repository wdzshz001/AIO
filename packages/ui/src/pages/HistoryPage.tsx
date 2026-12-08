import type { ShelfEntry } from '../store';
import { formatDuration, formatTime } from '../store';
import Cover from '../components/Cover';
import { displayText } from '../chinese';

interface Props {
  shelf: ShelfEntry[];
  blurCovers?: boolean;
  onOpenEntry: (entry: ShelfEntry) => void;
  onBack: () => void;
}

function kindLabel(entry: ShelfEntry): string {
  if (entry.kind === 'anime' || entry.subjectId) return '动画';
  if (entry.kind === 'comic') return '漫画';
  return '小说';
}

function chapterLabel(entry: ShelfEntry): string {
  const title = entry.chapter?.title;
  if (!title) return '尚未开始';
  if ((entry.subjectId || entry.kind === 'anime') && /^\d+$/.test(title)) {
    return `第 ${Number(title)} 集`;
  }
  return displayText(title);
}

function progressLabel(entry: ShelfEntry): string {
  if (entry.duration && entry.position) {
    const pct = Math.round(Math.min(1, entry.position / entry.duration) * 100);
    return `${pct}% · ${formatDuration(entry.position)} / ${formatDuration(entry.duration)}`;
  }
  if (entry.page != null) {
    return `第 ${entry.page} 页${entry.pageCount ? ` / ${entry.pageCount}` : ''}`;
  }
  if (entry.scroll != null) return `已读 ${Math.round(entry.scroll * 100)}%`;
  if (entry.chapter) return '刚刚开始';
  return '未开始';
}

export default function HistoryPage({ shelf, blurCovers, onOpenEntry, onBack }: Props) {
  return (
    <div className="page history-page">
      <header className="page-head sticky">
        <div className="head-left">
          <button className="icon-btn" onClick={onBack} title="返回">
            ←
          </button>
          <div>
            <h1>历史记录</h1>
            <p className="muted">按作品归并，点按可跳到上次的章节/集</p>
          </div>
        </div>
        <span className="muted small">{shelf.length} 条</span>
      </header>

      {shelf.length === 0 ? (
        <p className="empty">还没有阅读或观看记录。</p>
      ) : (
        <div className="history-list">
          {shelf.map((entry) => (
            <button
              key={`${entry.subjectId ? `bgm:${entry.subjectId}` : entry.url}:${entry.at}`}
              className="history-item"
              onClick={() => void onOpenEntry(entry)}
            >
              <Cover
                src={entry.cover}
                title={entry.title}
                className={'history-cover' + (blurCovers ? ' blurred' : '')}
              />
              <span className="history-main">
                <span className="history-title">{displayText(entry.title)}</span>
                <span className="history-chapter">
                  <span className="history-kind">{kindLabel(entry)}</span>
                  {chapterLabel(entry)}
                </span>
                <span className="history-progress">{progressLabel(entry)}</span>
              </span>
              <span className="history-time">{formatTime(entry.at)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
