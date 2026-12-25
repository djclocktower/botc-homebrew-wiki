/* What changed in the character feed since the copy a browser already has.

   Any save gives characters.json a new version, and a returning reader used to
   download all of it again (374 KB grid, 1.1 MB card, compressed) for a day's
   forty changed rows. A browser that kept a copy names it (`&since={etag}`)
   and gets the changed rows, plus where every other row stands in that copy.

   Rows are compared as TEXT, never by updated_at: a row also changes when a
   collection lends it Curata or "Appears in", or when its address moves.

   Neither side is compared as a body. Each body leaves its "marks" in R2 when
   it is built: per row, in feed order, a 32-bit hash of its text and its length
   in characters and in bytes (65 KB for 5,400 characters). They reach every
   data centre, outlive the edge cache's copy of the body, and spare the Worker
   a second multi-megabyte body in memory. The body itself is untouched: it is
   the JSON everybody else gets. A row hash that collides cannot do harm: the
   patch names the hash of the whole result (its ETag), and a browser whose
   rebuilt copy does not match it downloads the feed as before
   (assets/feed-changes.js). */

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

// The marks of JSON.stringify(rows): [hash, characters, bytes] a row, flat.
// One row's text at a time, so a big feed costs no memory here.
export function feedMarks(rows, body) {
  const marks = new Uint32Array(rows.length * 3);
  let total = 1;
  for (let r = 0; r < rows.length; r++) {
    const text = JSON.stringify(rows[r]);
    let h = 0x811c9dc5, bytes = text.length;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      h = Math.imul(h ^ c, 0x01000193);
      // UTF-8: a surrogate pair is four bytes, two for each half.
      if (c > 0x7f) bytes += c > 0x7ff && (c < 0xd800 || c > 0xdfff) ? 2 : 1;
    }
    marks[r * 3] = h; marks[r * 3 + 1] = text.length; marks[r * 3 + 2] = bytes;
    total += text.length + 1;
  }
  return rows.length && total === body.length ? marks : null;
}

export function unpackMarks(buffer) {
  if (!LITTLE_ENDIAN || !buffer || !buffer.byteLength || buffer.byteLength % 12) return null;
  return new Uint32Array(buffer);
}

/* The patch, one instruction to a line after the header:
     {"etag":…}
     5012,18400        those bytes of the old copy: a run of whole rows
     {"slug":…}        a new or changed row, as it stands in the feed
   Joined with commas inside [ ], they are the new body. */
export function feedPatch(old, now, body, header) {
  const at = new Map(), start = new Float64Array(old.length / 3);
  for (let i = 0, pos = 1; i < start.length; i++) {
    start[i] = pos; pos += old[i * 3 + 2] + 1;
    if (!at.has(old[i * 3])) at.set(old[i * 3], i);
  }
  const same = (i, n) => old[i * 3] === now[n * 3] && old[i * 3 + 2] === now[n * 3 + 2];
  const out = [JSON.stringify(header)];
  let from = -1, count = 0, pos = 1;
  const flush = () => {
    if (count) out.push(start[from] + ',' + (start[from + count - 1] + old[(from + count - 1) * 3 + 2] - start[from]));
    count = 0;
  };
  for (let n = 0; n < now.length / 3; n++) {
    const length = now[n * 3 + 1];
    if (count && from + count < start.length && same(from + count, n)) count++;
    else {
      flush();
      const had = at.get(now[n * 3]);
      if (had !== undefined && same(had, n)) { from = had; count = 1; }
      else out.push(body.slice(pos, pos + length));
    }
    pos += length + 1;
  }
  flush();
  return out.join('\n');
}
