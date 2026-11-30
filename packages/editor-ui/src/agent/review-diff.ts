export type ReviewLine = {
  kind: "context" | "removed" | "added";
  text: string;
};

// Index matching lines to keep large scoped proposals bounded without a quadratic diff matrix.
export function reviewLines(original: string, proposed: string): ReviewLine[] {
  const before = original.split("\n"),
    after = proposed.split("\n");
  function index(lines: string[]) {
    const positions = new Map<string, number[]>();
    lines.forEach((line, i) => {
      const values = positions.get(line);
      if (values) values.push(i);
      else positions.set(line, [i]);
    });
    return positions;
  }
  const oldIndex = index(before),
    newIndex = index(after);
  function next(positions: Map<string, number[]>, line: string, from: number) {
    const values = positions.get(line) ?? [];
    let low = 0,
      high = values.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (values[middle]! < from) low = middle + 1;
      else high = middle;
    }
    return values[low] ?? Infinity;
  }
  const lines: ReviewLine[] = [];
  let i = 0,
    j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      lines.push({ kind: "context", text: before[i++]! });
      j++;
    } else if (i === before.length)
      lines.push({ kind: "added", text: after[j++]! });
    else if (j === after.length)
      lines.push({ kind: "removed", text: before[i++]! });
    else {
      const oldMatch = next(oldIndex, after[j]!, i + 1),
        newMatch = next(newIndex, before[i]!, j + 1);
      if (oldMatch === Infinity && newMatch === Infinity) {
        lines.push(
          { kind: "removed", text: before[i++]! },
          { kind: "added", text: after[j++]! },
        );
      } else if (oldMatch - i <= newMatch - j) {
        while (i < oldMatch)
          lines.push({ kind: "removed", text: before[i++]! });
      } else
        while (j < newMatch) lines.push({ kind: "added", text: after[j++]! });
    }
  }
  return lines;
}
