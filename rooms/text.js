// Text a person typed: one line, no control or direction-changing characters, cut to length.
export const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
