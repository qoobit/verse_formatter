/** A replacement of original lines [oldStart, oldEnd) by `newText`, expressed as character offsets. */
export interface TextEditOffsets {
    /** Original line range (zero-based, end exclusive). */
    oldStartLine: number;
    oldEndLine: number;
    /** Character offsets into the original text. */
    startOffset: number;
    endOffset: number;
    newText: string;
}

/** Split text into lines that keep their terminators ("a\r\n", "b\n", "c"). */
export function splitKeepEol(text: string): string[] {
    const out: string[] = [];
    let start = 0;
    for (let i = 0; i < text.length; i++) {
        if (text[i] === '\n') {
            out.push(text.slice(start, i + 1));
            start = i + 1;
        }
    }
    if (start < text.length) out.push(text.slice(start));
    return out;
}

/**
 * Myers O(ND) diff over line arrays. Returns matched pairs (oldIndex, newIndex)
 * for equal lines, in order.
 */
function lcsPairs(a: string[], b: string[], maxD: number): Array<[number, number]> | undefined {
    const n = a.length;
    const m = b.length;
    const max = n + m;
    if (max === 0) return [];
    const offset = max;
    const v = new Int32Array(2 * max + 2);
    const trace: Int32Array[] = [];
    let found = false;
    for (let d = 0; d <= max && !found; d++) {
        if (d > maxD) return undefined;
        trace.push(v.slice());
        for (let k = -d; k <= d; k += 2) {
            let x: number;
            if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) x = v[offset + k + 1];
            else x = v[offset + k - 1] + 1;
            let y = x - k;
            while (x < n && y < m && a[x] === b[y]) {
                x++;
                y++;
            }
            v[offset + k] = x;
            if (x >= n && y >= m) {
                found = true;
                break;
            }
        }
    }
    // backtrack
    const pairs: Array<[number, number]> = [];
    let x = n;
    let y = m;
    for (let d = trace.length - 1; d >= 0 && (x > 0 || y > 0); d--) {
        const vd = trace[d];
        const k = x - y;
        let prevK: number;
        if (k === -d || (k !== d && vd[offset + k - 1] < vd[offset + k + 1])) prevK = k + 1;
        else prevK = k - 1;
        const prevX = vd[offset + prevK];
        const prevY = prevX - prevK;
        while (x > prevX && y > prevY) {
            x--;
            y--;
            pairs.push([x, y]);
        }
        if (d > 0) {
            x = prevX;
            y = prevY;
        }
    }
    pairs.reverse();
    return pairs;
}

/** Compute minimal line-based edits that turn `oldText` into `newText`. */
export function computeEdits(oldText: string, newText: string): TextEditOffsets[] {
    if (oldText === newText) return [];
    const a = splitKeepEol(oldText);
    const b = splitKeepEol(newText);

    const offsets: number[] = [0];
    for (const l of a) offsets.push(offsets[offsets.length - 1] + l.length);

    // Bound memory: Myers keeps one vector per edit step. Too many changes → one edit for the changed middle.
    const maxD = Math.max(64, Math.floor(20_000_000 / (2 * (a.length + b.length) + 2)));
    let pairs = lcsPairs(a, b, maxD);
    if (!pairs) {
        pairs = [];
        let p = 0;
        while (p < a.length && p < b.length && a[p] === b[p]) pairs.push([p, p++]);
        let s = 0;
        const tail: Array<[number, number]> = [];
        while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) {
            tail.push([a.length - 1 - s, b.length - 1 - s]);
            s++;
        }
        pairs.push(...tail.reverse());
    }

    const edits: TextEditOffsets[] = [];
    let ai = 0;
    let bi = 0;
    const emit = (aEnd: number, bEnd: number) => {
        if (ai === aEnd && bi === bEnd) return;
        edits.push({
            oldStartLine: ai,
            oldEndLine: aEnd,
            startOffset: offsets[ai],
            endOffset: offsets[aEnd],
            newText: b.slice(bi, bEnd).join(''),
        });
    };
    for (const [pa, pb] of pairs) {
        emit(pa, pb);
        ai = pa + 1;
        bi = pb + 1;
    }
    emit(a.length, b.length);
    return edits;
}
