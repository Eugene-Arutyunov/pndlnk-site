// Возвращаем смещения в исходной строке для DOM Range. Пробелы и переносы
// в разметке могут отличаться от тех, что видит читатель.
function caseWordDiff(before, after) {
  const tokens = (s) => [...s.matchAll(/[\p{L}\p{M}\p{N}]+|[^\s]/gu)];
  const a = tokens(before),
    b = tokens(after);
  let start = 0,
    m = a.length,
    n = b.length;
  while (start < m && start < n && a[start][0] === b[start][0]) start++;
  while (m > start && n > start && a[m - 1][0] === b[n - 1][0]) {
    m--;
    n--;
  }
  const spans = (words, left, right) =>
    left === right
      ? []
      : [[words[left].index, words[right - 1].index + words[right - 1][0].length]];
  // Для очень больших вставок подсвечиваем заменённый отрезок целиком.
  if ((m - start) * (n - start) > 250000 || m === start || n === start)
    return [spans(a, start, m), spans(b, start, n)];

  const lengths = Array.from({ length: m - start + 1 }, () => new Uint32Array(n - start + 1));
  for (let i = m - start - 1; i >= 0; i--) {
    for (let j = n - start - 1; j >= 0; j--) {
      lengths[i][j] =
        a[i + start][0] === b[j + start][0]
          ? lengths[i + 1][j + 1] + 1
          : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  const removed = [],
    added = [];
  let i = start,
    j = start,
    left = i,
    right = j;
  while (i < m && j < n) {
    if (a[i][0] === b[j][0]) {
      removed.push(...spans(a, left, i));
      added.push(...spans(b, right, j));
      left = ++i;
      right = ++j;
    } else if (lengths[i + 1 - start][j - start] >= lengths[i - start][j + 1 - start]) i++;
    else j++;
  }
  removed.push(...spans(a, left, m));
  added.push(...spans(b, right, n));
  return [removed, added];
}

if (typeof module !== "undefined") module.exports = { caseWordDiff };
