// dsh-dot/pictures: where a picture a device tool made is kept as a file,
// so that it can be named: sent by her `send` (a path there is a picture in her computer, which her QQ backend reads),
// copied by a hand's shell (which runs in her computer too). The package that has that place registers the keeper (her
// computer: computer/vm.js); the tool asks keepPicture and says the path in its result. Nothing else is told about it.

let keeper = null; // ({ data, mediaType, name }) => Promise<path>

/** Add a screenshot without reading the page again. A failed extra shot cannot undo the action. */
export async function withPicture(out, { backend, name, said, optional = false }) {
  try {
    const { data, mediaType } = await backend.picture();
    return { text: `${out.text}\n${said('pictured')}`, image: { data, mediaType, name } };
  } catch (err) {
    if (!optional) throw err;
    return { text: `${out.text}\n${said('picture.missing')}` };
  }
}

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
 * A tool's picture ({ data, mediaType, name }) for its result: shown through dsh's attachment store (the model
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

/** Both device plugins render the same attachment and keep a copy in her computer. */
export function registerVisualTools(ctx, { toolDefs, tools, said, logger, audit, device, plugin, receipts = false }) {
  ctx.inject?.(['tools'], scope => {
    for (const def of toolDefs()) {
      scope.effect(() => scope.tools.register({
        ...def,
        output: {
          schema: { type: 'object', properties: { text: { type: 'string' } }, additionalProperties: true },
          render: (_a, v) => [{ type: 'text', text: String(v?.text ?? '') }, ...(v?.image ? [{ type: 'image', attachment: v.image }] : [])],
        },
        async execute(args, exec) {
          const r = await tools.run(def.name, args, exec?.agent?.session, exec);
          const p = r.image ? await picture(r.image, {
            store: ctx.get?.('attachments'), said, warn: m => logger.warn(`${device} picture: ${m}`),
          }) : null;
          audit({ kind: device + '-tool', tool: def.name, error: Boolean(r.error), lines: String(r.text ?? '').split('\n').length, ...(p && { image: Boolean(p.image) }) });
          return { text: p ? `${r.text}\n${p.line}` : r.text, ...(receipts && r.receipt && { receipt: r.receipt }),
            ...(r.error && { error: true }), ...(p?.image && { image: p.image }) };
        },
      }), `dsh-dot/${plugin}: ${def.name}`);
    }
  });
}
