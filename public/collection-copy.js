// Keep the server's first paint and the interactive gallery in sync.
export function emptyCollection(kind, total, { q, category, location, year } = {}) {
  if (total) return '这一页没有作品。';
  const name = kind === 'panorama' ? '全景' : '照片';
  if (typeof q === 'string' && q.trim()) return '没找到相关' + name + '，换个关键词试试。';
  if (category || location || year) return '没有符合条件的' + name + '，试试其他筛选条件。';
  return '还没有' + name + '。';
}
