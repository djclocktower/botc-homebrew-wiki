/* What changed in the character feed since the copy a browser already has.

   Any save gives characters.json a new version, and a returning reader used to
   download all of it again (374 KB grid, 1.1 MB card, compressed) for a day's
   forty changed rows. Now the browser names the version it holds
   (`&since={etag}`) and gets the changed rows, plus where every other row
   stands in its own copy.

   Rows are compared as TEXT, never by updated_at: a row also changes when a
   collection lends it Curata or "Appears in", or when its address moves.

   The old side is not the old body but its "marks", one 32-bit hash per row in
   feed order (22 KB for 5,400 characters), kept in R2 for every body built.
   They reach every data centre, outlive the edge cache's copy of the body, and
   spare the Worker a second multi-megabyte body in memory. A row hash that
   collides cannot do harm: the patch carries the hash of the whole result (the
   one in its ETag), and a browser whose rebuilt text does not match it
   downloads the feed as before (assets/data.js). */

// One row to a line. JSON never holds a raw newline, so ',\n' is only ever
// the gap between two rows, and both sides can cut the text without parsing.
export function feedText(rows) {
  return rows.length ? '[\n' + rows.map(row => JSON.stringify(row)).join(',\n') + '\n]' : '[]';
}

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

// The rows as they stand in the text (start and end offsets) and their marks.
export function feedRows(body) {
  const starts = [], ends = [], hashes = [];
  const stop = body.length - 2;
  for (let at = 2; at < stop;) {
    let end = body.indexOf(',\n', at);
    if (end < 0) end = stop;
    let h = 0x811c9dc5;
    for (let i = at; i < end; i++) h = Math.imul(h ^ body.charCodeAt(i), 0x01000193);
    starts.push(at); ends.push(end); hashes.push(h >>> 0);
    at = end + 2;
  }
  return { starts, ends, marks: Uint32Array.from(hashes) };
}

export const packMarks = marks => new Uint8Array(marks.buffer, marks.byteOffset, marks.byteLength);
export function unpackMarks(buffer) {
  if (!LITTLE_ENDIAN || !buffer.byteLength || buffer.byteLength % 4) return null;
  return new Uint32Array(buffer);
}

/* The patch, one instruction to a line after the header:
     {"etag":…,"hash":…}
     120,38            38 rows of the old copy, from row 120
     {"slug":…}        a new or changed row, as it stands in the feed */
export function feedPatch(oldMarks, body, rows, header) {
  const at = new Map();
  for (let i = oldMarks.length - 1; i >= 0; i--) at.set(oldMarks[i], i);
  const out = [JSON.stringify(header)];
  let from = -1, count = 0;
  const flush = () => { if (count) out.push(from + ',' + count); count = 0; };
  for (let i = 0; i < rows.marks.length; i++) {
    const mark = rows.marks[i];
    if (count && oldMarks[from + count] === mark) { count++; continue; }
    flush();
    const had = at.get(mark);
    if (had === undefined) out.push(body.slice(rows.starts[i], rows.ends[i]));
    else { from = had; count = 1; }
  }
  flush();
  return out.join('\n');
}
