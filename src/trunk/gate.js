// dsh-dot/trunk/gate — the one line code holds in front of her hands on her phone: money.
//
// What she may do with her own phone is hers to learn (her memory file, his corrections, the three sentences a hand
// starts with). Code stops only what a mistake cannot take back and no lesson repairs: paying. It is a tripwire, not a
// judge — it knows the money apps and the words on the buttons that were known when it was written, and is not grown
// by adding words: what it cannot recognise is held by there being no money on her devices to spend.
//
// It knows no tool: it reads the tool's name, its input, and the line the tool's package says the call lands on
// (src/lands.js — on her phone the app in front and the element a tap resolves to, the app or link being opened; in her
// browser the page's host and title and the element an action resolves to, the address being opened).
// → null (go on) or { kind: 'money', what }.

const MONEY_APPS = /alipay|unionpay|bank|icbc|chinamworld|cmb\.pb|bankcomm|jrapp|eastmoney|hexin|dazhihui|securities|stock|futu|tigerbrokers|binance|okex|okinc|bitget|coinbase|huobi|gateio|bybit|wallet/i;
const MONEY_URL = /^(?:alipays?|alipayqr|weixin|wxp|upwrp|uppay|unionpay|mqqwallet|bitcoin|ethereum):/i;
const MONEY_WORDS = /转账|发红包|塞钱进红包|确认转出|提现|确认支付|立即支付|确认付款|立即付款|去支付|提交订单|立即购买|确认购买|确认下单/;

// Files, not apps or hosts: a dotted name ending in one of these (stock.csv, wallet.png) is not looked at for money apps.
const FILE_EXT = /^(?:txt|md|csv|tsv|json|ya?ml|xml|html?|css|js|mjs|ts|py|sh|log|pdf|docx?|xlsx?|pptx?|png|jpe?g|gif|webp|svg|mp[34]|mov|zip|gz|tar|apk)$/i;
/**
 * The app/package ids and hosts in a piece of text: dotted identifiers (com.eg.android.AlipayGphone, cmb.pb,
 * pay.example.com — a link's host is one), not file names. What is typed or searched is words, and words are not
 * looked at for money apps (a note that says "wallet", a search for "bank stock"); the app in front and the page's host are.
 */
const idsIn = (s) => [...s.matchAll(/[A-Za-z][\w-]*(?:\.[\w-]+)+/g)].map((m) => m[0]).filter((id) => !FILE_EXT.test(id.split('.').pop()));

/** Every string in a call's input, however deep. */
const strings = (v, out = []) => {
  if (typeof v === 'string') out.push(v);
  else if (typeof v === 'number') out.push(String(v));
  else if (Array.isArray(v)) for (const x of v) strings(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) strings(x, out);
  return out;
};

/** One call: its tool's name, its input, and what it lands on ('' when its package says nothing). */
export function moneyGate({ tool, input, lands = '' }) {
  const said = [String(tool ?? ''), ...strings(input), String(lands ?? '')];
  const text = said.join('\n');
  // A link counts from its scheme: each piece of text that could be one (the input's own values, the line's words).
  const link = said.flatMap((s) => s.split(/[\s「」（）()<>"'，,]+/)).find((s) => MONEY_URL.test(s));
  const app = said.flatMap(idsIn).map((id) => MONEY_APPS.exec(id)?.[0]).find(Boolean);
  const found = link ? '' : app ?? MONEY_WORDS.exec(text)?.[0] ?? '';
  if (!link && !found) return null;
  // What she is told it was: the line, when there is one — it says the call in words; else what was matched.
  return { kind: 'money', what: lands || (link ? '打开一个付款的链接' : `「${found}」`) };
}
