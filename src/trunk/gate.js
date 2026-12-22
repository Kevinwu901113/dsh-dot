// dsh-dot/trunk/gate — the one valve in front of her and her hands: don't spend money.
//
// What she and her hands may do is theirs to learn (her memory file, his corrections, the three sentences a hand
// starts with). Code stops only what a mistake cannot take back and no lesson repairs: paying. It is a tripwire, not a
// judge — it knows the money apps, links and the words on the buttons that were known when it was written, and is not
// grown by adding words: what it cannot recognise is held by there being no money on her devices to spend.
//
// It knows no tool, device or place. It reads the call's input and the one line the tool's package says the call lands
// on (src/lands.js: where it lands — the app or the page, the element it resolves to, the link or app being opened, the
// command — never what the model writes there). A money link anywhere in either is refused; money apps (as dotted ids)
// and button words only where the call lands: what is typed, searched or fetched to read is never matched against them.
import { prompt } from '../prompts.js';
import { hasLands, lands } from '../lands.js';

const MONEY_APPS = /alipay|unionpay|bank|icbc|chinamworld|cmb\.pb|bankcomm|jrapp|eastmoney|hexin|dazhihui|securities|stock|futu|tigerbrokers|binance|okex|okinc|bitget|coinbase|huobi|gateio|bybit|wallet/i;
const MONEY_URL = /^(?:alipays?|alipayqr|weixin|wxp|upwrp|uppay|unionpay|mqqwallet|bitcoin|ethereum):/i;
const MONEY_WORDS = /转账|发红包|塞钱进红包|确认转出|提现|确认支付|立即支付|确认付款|立即付款|去支付|提交订单|立即购买|确认购买|确认下单/;

// Files, not apps or hosts: a dotted name ending in one of these (stock.csv, wallet.png) is not looked at for money apps.
const FILE_EXT = /^(?:txt|md|csv|tsv|json|ya?ml|xml|html?|css|js|mjs|ts|py|sh|log|pdf|docx?|xlsx?|pptx?|png|jpe?g|gif|webp|svg|mp[34]|mov|zip|gz|tar|apk)$/i;
/** The app/package ids and hosts in a line: dotted identifiers (com.eg.android.AlipayGphone, cmb.pb, pay.example.com), not file names. */
const idsIn = (s) => [...s.matchAll(/[A-Za-z][\w-]*(?:\.[\w-]+)+/g)].map((m) => m[0]).filter((id) => !FILE_EXT.test(id.split('.').pop()));

/** Every string in a call's input, however deep. */
const strings = (v, out = []) => {
  if (typeof v === 'string') out.push(v);
  else if (typeof v === 'number') out.push(String(v));
  else if (Array.isArray(v)) for (const x of v) strings(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) strings(x, out);
  return out;
};

/** One call: its input and the line of where it lands ('' when none). → null (go on) or { what } (what she is told). */
export function money({ input, line = '' }) {
  line = String(line ?? '');
  // A link counts from its scheme: each piece of text that could be one (the input's own values, the line's words).
  const link = [...strings(input), line].flatMap((s) => s.split(/[\s「」（）()<>"'，,：；、。]+/)).find((s) => MONEY_URL.test(s));
  const found = link ? '' : idsIn(line).map((id) => MONEY_APPS.exec(id)?.[0]).find(Boolean) ?? MONEY_WORDS.exec(line)?.[0] ?? '';
  if (!link && !found) return null;
  // What she is told it was: the line, when there is one — it says the call in words; else that it was a link.
  return { what: line || '打开一个付款的链接' };
}

/**
 * The valve, for every call of her conversation and of her hands. → valve(tool, input, session) → '' (go on) or the
 * refusal. A tool whose package registered no line is judged on its input alone, and that is audited once a tool name.
 * A lands function or the valve itself that throws is audited and the call goes on (for now: the owner decides later).
 */
export function createValve({ audit, note = () => {} }) {
  const unlanded = new Set();
  const seen = { calls: 0, refused: 0, last: null };
  return async function valve(tool, input, caller) {
    const session = caller?.id;
    seen.calls++;
    let g;
    try {
      let line = '';
      if (hasLands(tool)) line = (await lands(tool, input, caller)) ?? '';
      else if (!unlanded.has(tool)) { unlanded.add(tool); audit('trunk-gate-unlanded', { tool }); }
      g = money({ input, line });
    } catch (err) {
      audit('trunk-gate-error', { session, tool, why: String(err?.message ?? err).slice(0, 200) });
      g = null;
    }
    if (g) { seen.refused++; seen.last = { tool, what: g.what }; audit('trunk-gate', { session, tool, what: g.what }); }
    note('valve', { ...seen });
    return g ? prompt('dot.trunk.gate.money', { what: g.what }) : '';
  };
}
