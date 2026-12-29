// Searching inside saved artifacts, the logic with no Herdr in it: which files to read and in what batches, the script that
// reads them, whether a file holds a word, and the line that shows why it matched. Nothing is read until there is a search.
//
// Herdr's JS engine scans about 0.6 MB of text a millisecond, on the UI thread. So Perl does the heavy part in its own process:
// tags, entities, and each file's `grams`, a bitmap of the 2 to 4 character runs in it. A word with a run the bitmap lacks is not
// in the file, which rules out most files without scanning them.
import { safeRange } from "./model.js";

/** At most this much of a file is read, so one giant file can't stall the panel. */
export const INSIDE_FILE_MAX = 1024 * 1024;
/** All the files' text together, in characters. Past it, files match by their metadata alone and the list says so. */
export const INSIDE_TOTAL_MAX = 24e6;
const BATCH_FILES = 24, BATCH_BYTES = 1024 * 1024;

// Never opened. Anything else is, and is left alone when it turns out to hold a NUL byte. SVG is text.
const BINARY_FILE = /\.(png|jpe?g|gif|webp|avif|heic|heif|tiff?|bmp|ico|icns|psd|pdf|mp4|m4v|mov|webm|mkv|avi|mp3|m4a|wav|aiff?|flac|ogg|opus|aac|zip|gz|tgz|bz2|xz|zst|7z|rar|tar|dmg|pkg|jar|apk|aab|ipa|docx?|xlsx?|pptx?|pages|numbers|key|sketch|fig|woff2?|ttf|otf|eot|wasm|exe|dll|so|dylib|a|o|class|pyc|bin|dat|db|sqlite3?|parquet)$/i;
const PROSE_FILE = /\.(md|markdown|mdx|txt|rst|adoc|org|log)$/i;

/**
 * Perl: $1 the bytes to read of each file, then paths (a bundle's folder means its index.html). For each file
 * "\x1e<index>\x1f<state>\x1f<grams>\x1f<visible text>\x1f<source>": state is "t" for text, "h" for a page
 * (the only one with visible text), "b" for binary and "e" when it can't be read. Stops short of exec's 8 MiB; ask again for the rest.
 */
export const READ_INSIDE = String.raw`# READ_INSIDE
use strict; use Encode (); use Unicode::Normalize ();
my ($cap, @paths) = @ARGV; my ($i, $sent) = (-1, 0);
my %named = (amp => 38, lt => 60, gt => 62, quot => 34, apos => 39, nbsp => 32, copy => 169, reg => 174, deg => 176, middot => 183, times => 215, szlig => 223, aelig => 230, oslash => 248,
  ndash => 0x2013, mdash => 0x2014, lsquo => 0x2018, rsquo => 0x2019, ldquo => 0x201c, rdquo => 0x201d, bull => 0x2022, hellip => 0x2026, euro => 0x20ac, larr => 0x2190, rarr => 0x2192);
my %mark = (grave => 0x300, acute => 0x301, circ => 0x302, tilde => 0x303, uml => 0x308, ring => 0x30a, cedil => 0x327);
sub entity { my $e = shift;
  my $n = $e =~ /^#x([0-9a-f]{1,6})$/i ? hex $1 : $e =~ /^#(\d{1,7})$/ ? $1 : $named{$e};
  return $n == 160 ? " " : chr $n if defined $n && $n > 31 && $n < 0x110000 && ($n < 0xd800 || $n > 0xdfff);
  return Unicode::Normalize::NFC($1 . chr $mark{$2}) if $e =~ /^([A-Za-z])(grave|acute|circ|tilde|uml|ring|cedil)$/;
  return "&$e;" }
sub tidy { my $s = shift; $s =~ s/[^\S\n]+/ /g; $s =~ s/ ?\n\s*/\n/g; $s =~ s/^\s+|\s+$//g; return $s }
for my $p (@paths) {
  $i++;
  $p .= "/index.html" if -d $p;
  my ($state, $grams, $seen, $t) = ("e", "", "", "");
  if (-f $p && open(my $f, "<:raw", $p)) {
    my $n = read $f, my $b, 8192;
    if (defined $n) {
      read $f, $b, $cap - $n, $n if $n == 8192 && $b !~ /\0/;
      if ($b =~ /\0/) { $state = "b" } else {
        $t = Encode::decode("UTF-8", $b); $state = "t";
        $t =~ s/^\x{feff}//; $t =~ s/(;base64,)[A-Za-z0-9+\/=]{64,}/$1/g; $t =~ tr/\x00-\x08\x0b-\x1f\x7f/ /;
        if ($p =~ /\.(?:x?html?|svg)$/i || $t =~ /^\s*<(?:!doctype html|html)\b/i) {
          $state = "h"; $seen = $t;
          $seen =~ s/<!--.*?(?:-->|\z)/ /gs;
          $seen =~ s/<(script|style|template|noscript)\b[^>]*>.*?(?:<\/\1\s*>|\z)/ /gis;
          $seen =~ s/\s+/ /g;
          # A word may be marked up in part: only these leave no gap.
          $seen =~ s/<\/?(?:a|abbr|b|code|del|em|i|ins|kbd|mark|s|small|span|strong|sub|sup|tspan|u|var|wbr)(?:\s[^>]*)?\/?>//gi;
          $seen =~ s/<[a-z\/!?][^>]*>/\n/gi;
          $seen =~ s/&(#?\w+);/entity($1)/ge;
          $seen =~ tr/\x00-\x08\x0b-\x1f\x7f/ /;
          $seen = tidy($seen);
        }
        $t = tidy($t);
        my $all = lc "$seen\n$t"; utf8::encode($all);
        my (%g, @bits); my $mask = 32767; # about 4 bits a character
        $mask = $mask * 2 + 1 while $mask < 4 * length($all) && $mask < 4194303;
        for my $n (2 .. 4) { for my $k (0 .. $n - 1) { next if $k >= length $all; $g{$_} = 1 for unpack "(a$n)*", substr($all, $k) } }
        # The same sum as gramHash's.
        for (keys %g) { my ($x, $y, $z, $w) = unpack "C4"; my $h = ((($x * 331 + ($y || 0)) * 331 + ($z || 0)) * 331 + ($w || 0)) & $mask; $bits[int($h / 6)] |= 1 << ($h % 6) }
        $bits[int($mask / 6)] ||= 0; # its length says its size
        $grams = join "", map { chr(48 + ($_ || 0)) } @bits;
      }
    }
  }
  my $out = "\x1e$i\x1f$state\x1f$grams\x1f$seen\x1f$t"; utf8::encode($out);
  last if $sent && $sent + length($out) > 7e6;
  print $out; $sent += length $out;
}`;

/** A search as lower-case words. */
export const searchWords = (q) => String(q ?? "").toLowerCase().split(/\s+/).filter(Boolean);

// Every key asks this of every artifact, and the pattern is slow here, so the answer is kept as long as the record.
const binaryMemo = new WeakMap();
function isBinary(a) {
  let is = binaryMemo.get(a);
  if (is === undefined) binaryMemo.set(a, is = BINARY_FILE.test(a.path));
  return is;
}

// Whether there is anything to read: a file on this disk whose time and size are known. A link has none.
const canRead = (a) => Boolean(a.path) && a.exists && Boolean(a.stamp) && a.stamp !== "0-0" && !isBinary(a);

/** What a file holds, while the artifact is on disk. A file just rewritten answers from its last text until it is read again. */
export const insideOf = (docs, a) => (canRead(a) ? docs.get(a.path) ?? null : null);

/** The next artifacts to read: not read yet, or changed since (`stamp` is a file's time and size). What is for the user goes first. */
export function nextInside(artifacts, docs) {
  const todo = [], seen = new Set();
  for (const a of artifacts) if (canRead(a) && !seen.has(a.path) && docs.get(a.path)?.stamp !== a.stamp) { seen.add(a.path); todo.push(a); }
  todo.sort((a, b) => Number(a.audience === "internal") - Number(b.audience === "internal"));
  const batch = [];
  let bytes = 0;
  for (const a of todo) {
    bytes += Math.min(INSIDE_FILE_MAX, Number(a.stamp.split("-")[1]) || 0);
    if (batch.length && (batch.length >= BATCH_FILES || bytes > BATCH_BYTES)) break;
    batch.push(a);
  }
  return batch;
}

/** READ_INSIDE's answer as `[index in the batch, record]` pairs, for insideDoc. */
export const splitInside = (out) => String(out ?? "").split("\x1e").slice(1).map((r) => { const cut = r.indexOf("\x1f"); return [Number(r.slice(0, cut)), r.slice(cut + 1)]; });

const maskOf = (grams) => { let mask = 32767; while (Math.floor(mask / 6) + 1 < grams.length) mask = mask * 2 + 1; return mask; };

/**
 * One file as searches use it. `text` is what a page shows, then (from `source` on) its code; `grams` READ_INSIDE's bitmap.
 * With no record it is `unread`: it could not be read, or there was no room for it.
 */
export function insideDoc(a, record = null) {
  const [state, grams, seen, code] = record?.split("\x1f") ?? ["e"], unread = state === "e";
  if (unread || state === "b") return { stamp: a.stamp, unread, grams: "", mask: 0, text: "", lower: "", source: 0 };
  const text = state === "h" ? `${seen}\n${code}` : code, lower = text.toLowerCase();
  // A few letters change length in lower case; then positions in one are not positions in the other.
  return { stamp: a.stamp, unread, grams, mask: maskOf(grams), text: lower.length === text.length ? text : lower, lower, source: state === "h" ? seen.length + 1 : PROSE_FILE.test(a.path) ? Infinity : 0 };
}

const gramHash = (word, at, n) => {
  let h = 0;
  for (let i = 0; i < 4; i++) h = h * 331 + (i < n ? word.charCodeAt(at + i) : 0);
  return h;
};
// The hashes of a word's own runs. Perl counts bytes and JS UTF-16, which agree on ASCII only.
const gramMemo = new Map();
function gramsOf(word) {
  let hashes = gramMemo.get(word);
  if (hashes) return hashes;
  hashes = [];
  const n = Math.min(4, word.length);
  for (let i = 0; n > 1 && i + n <= word.length; i++) if (/^[\x21-\x7e]+$/.test(word.substring(i, i + n))) hashes.push(gramHash(word, i, n));
  if (gramMemo.size > 100) gramMemo.clear();
  gramMemo.set(word, hashes);
  return hashes;
}

const mayHold = ({ grams, mask }, word) => {
  for (const hash of gramsOf(word)) {
    const h = hash & mask, bit = h % 6;
    if (!((grams.charCodeAt((h - bit) / 6) - 48) & (1 << bit))) return false;
  }
  return true;
};

const REMEMBER = 8;
/**
 * Whether a file holds every one of these words, anywhere in its text. Each file remembers its last answers, so typing on is
 * nearly free, and nothing is scanned until the bitmap allows all of the words.
 */
export function holdsAll(doc, words) {
  if (!doc?.lower) return false;
  const known = doc.known ??= [], left = [];
  for (const word of words) {
    let hit = null;
    for (const k of known) {
      if (k.hit ? k.word.includes(word) : word.includes(k.word)) { hit = k.hit; break; }
    }
    if (hit === false) return false;
    if (hit === null) { if (!mayHold(doc, word)) return false; left.push(word); }
  }
  // The longest is the likeliest to be missing.
  if (left.length > 1) left.sort((a, b) => b.length - a.length);
  for (const word of left) {
    const hit = doc.lower.includes(word);
    known.unshift({ word, hit });
    if (known.length > REMEMBER) known.pop();
    if (!hit) return false;
  }
  return true;
}

/**
 * The line of a file that shows why it matched: `{ before, hit, after, code }`, or null. The words together if they stand so, else
 * the longest one; what a page shows before its code. `lead` is how much may stand before the match, so a narrow row still shows it.
 */
export function insideSnippet(doc, words, lead = 32) {
  if (!doc?.lower || !words?.length) return null;
  const key = `${lead} ${words.join(" ")}`;
  if (doc.snippet?.key === key) return doc.snippet.value;
  let value = null;
  for (const w of [words.join(" "), ...[...words].sort((a, b) => b.length - a.length)]) {
    const at = doc.lower.indexOf(w);
    if (at < 0) continue;
    const line = at ? doc.lower.lastIndexOf("\n", at - 1) + 1 : 0, next = doc.lower.indexOf("\n", at), end = at + w.length;
    let from = line;
    if (at - line > lead) {
      const space = doc.lower.indexOf(" ", at - lead);
      from = space >= 0 && space < at - 1 ? space + 1 : at - lead;
    }
    value = {
      before: (from > line ? "\u2026" : "") + safeRange(doc.text, from, at), hit: safeRange(doc.text, at, Math.min(end, at + 80)),
      after: safeRange(doc.text, end, Math.min(next < 0 ? doc.text.length : next, end + 160)), code: at >= doc.source,
    };
    break;
  }
  doc.snippet = { key, value };
  return value;
}
