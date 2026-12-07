// Cutting a text short without cutting a character in half. A JavaScript string counts an emoji as two units; a
// slice that ends between them leaves half a character, which the model API refuses as malformed JSON — the whole
// request, so the turn it belonged to dies (11-21: a post title cut at 60 ended a thing of her hands mid-way).

/** The first n units of s, never ending on half a character. */
export const head = (s, n) => { const t = String(s ?? '').slice(0, n); return /[\ud800-\udbff]$/.test(t) ? t.slice(0, -1) : t; };
/** The last n units of s, never starting on half a character. */
export const tail = (s, n) => { const t = n > 0 ? String(s ?? '').slice(-n) : ''; return /^[\udc00-\udfff]/.test(t) ? t.slice(1) : t; };

// What someone else wrote, put in front of her among lines the code writes (a QQ message, a name, a group's name):
// it stays on its own line and after what the code checked, never in the code's place. The code's marks go first, in
// square brackets ("[群 123456]", "[他本人]"); what others write cannot start a line or open a bracket of the code's.
const BREAKS = /\s*[\r\n\v\f\u0085\u2028\u2029]+\s*/g;
/** Words someone wrote, on one line: each line break becomes " / ", so nothing in them starts a line of its own. */
export const oneLine = (s) => String(s ?? '').replace(BREAKS, ' / ').trim();
/** A name someone chose, shown after what the code checked: on one line, and the square brackets the code writes its marks in made full-width. */
export const nameText = (s) => String(s ?? '').replace(/[\s\u0085\u2028\u2029]+/g, ' ').replace(/\[/g, '［').replace(/\]/g, '］').trim();
/** What the code checked, in square brackets, then the name someone chose: "[群 123456] 周末跑团", "[他本人]", "宽" (nothing checked). */
export const tagged = (mark, name = '') => [mark ? `[${mark}]` : '', nameText(name)].filter(Boolean).join(' ');
/** A name someone chose for themselves, as plain words: no bracket of any kind survives, so it cannot be shaped like a mark of ours. */
export const nickText = (s) => String(s ?? '').replace(/[\[\]［］【】〔〕〖〗()（）{}｛｝<>＜＞《》〈〉「」『』]/g, '').replace(/[\s\u0085\u2028\u2029]+/g, ' ').trim();
