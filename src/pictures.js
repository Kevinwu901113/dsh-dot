// dsh-dot/pictures: where a picture a look tool made (phone_look image or zoom, browser_look image) is kept as a file,
// so that it can be named: sent by her `send` (a path there is a picture in her computer, which her QQ backend reads),
// copied by a hand's shell (which runs in her computer too). The package that has that place registers the keeper (her
// computer: computer/vm.js); a look tool asks keepPicture and says the path in its result. Nothing else is told about it.

let keeper = null; // ({ data, mediaType, name }) => Promise<path>

/** Register `fn` as the keeper; → a function that takes it off again (only if it is still this one). */
export function registerKeeper(fn) {
  keeper = fn;
  return () => { if (keeper === fn) keeper = null; };
}

/** Keep one picture. → { path } once the file is there, { why } when it could not be (why '' when no keeper is registered). */
export async function keepPicture(pic) {
  if (!keeper) return { why: '' };
  try { return { path: String(await keeper(pic)) }; } catch (err) { return { why: String(err?.message ?? err).split('\n')[0].slice(0, 200) }; }
}

/**
 * A look tool's picture ({ data, mediaType, name }) for its result: shown through dsh's attachment store (the model
 * sees it) and kept as a file. → { image (the attachment, or undefined), line (to add to the result's text) }.
 * `said(key, vars)` is the package's own sentences: kept {path}, kept.not {why}, kept.nowhere.
 */
export async function picture(pic, { store, said, warn = () => {} }) {
  let image;
  if (typeof store?.saveImages === 'function') { try { [image] = await store.saveImages([{ data: new Uint8Array(pic.data), mediaType: pic.mediaType, name: pic.name }]); } catch (err) { warn(err.message); } }
  const k = await keepPicture(pic);
  const kept = k.path ? said('kept', { path: k.path }) : k.why ? said('kept.not', { why: k.why }) : said('kept.nowhere');
  return { image, line: [...(image ? [] : ['（图传不过去：没有附件仓库）']), kept].join('\n') };
}
