// dsh-dot/trunk/gate — the one line code holds in front of her hands on her phone: money.
//
// What she may do with her own phone is hers to learn (her memory file, his corrections, the three sentences a hand
// starts with). Code stops only what a mistake cannot take back and no lesson repairs: paying. It is a tripwire, not a
// judge — it knows the money apps and the words on the buttons that were known when it was written, and is not grown
// by adding words: what it cannot recognise is held by there being no money on her devices to spend.
//
// → null (go on) or { kind: 'money' | 'by-ref', what }.

const MONEY_APPS = /alipay|unionpay|bank|icbc|chinamworld|cmb\.pb|bankcomm|jrapp|eastmoney|hexin|dazhihui|securities|stock|futu|tigerbrokers|binance|okex|okinc|bitget|coinbase|huobi|gateio|bybit|wallet/i;
const MONEY_URL = /^(?:alipays?|alipayqr|weixin|wxp|upwrp|uppay|unionpay|mqqwallet|bitcoin|ethereum):/i;
const MONEY_WORDS = /转账|发红包|塞钱进红包|确认转出|提现|确认支付|立即支付|确认付款|立即付款|去支付|提交订单|立即购买|确认购买|确认下单/;
const POINT = /^mobile_(click_on_screen_at_coordinates|double_tap_on_screen|long_press_on_screen_at_coordinates)$/;
const LEAVES = /^(BACK|HOME)$/i;
const short = (name) => String(name ?? '').replace(/^mcp__.+?__/, '');

/** The words under a finger at (x, y): of the smallest thing with words the point is inside, else the nearest within reach. */
export function wordsAt(items, x, y, reach = 120) {
  let inside = null, area = Infinity, best = null, bd = Infinity;
  for (const it of items ?? []) {
    if (!it?.words) continue;
    const cx = it.x ?? 0, cy = it.y ?? 0;
    if (it.w > 0 && it.h > 0 && Math.abs(x - cx) <= it.w / 2 && Math.abs(y - cy) <= it.h / 2 && it.w * it.h < area) { inside = it; area = it.w * it.h; }
    const d = Math.hypot(cx - x, cy - y);
    if (d < bd) { bd = d; best = it; }
  }
  return inside ? String(inside.words) : best && bd <= reach ? String(best.words) : '';
}

function one(t, args, fg, items) {
  const app = String(fg ?? '').split('/')[0], pkg = String(args.packageName ?? args.package ?? args.appId ?? '');
  if (t === 'mobile_launch_app') return MONEY_APPS.test(pkg) ? { kind: 'money', what: `打开 ${pkg}` } : null;
  if (t === 'mobile_open_url' && MONEY_URL.test(String(args.url ?? ''))) return { kind: 'money', what: '打开一个付款的链接' };
  const leaving = (t === 'mobile_press_button' && LEAVES.test(String(args.button ?? ''))) || t === 'mobile_terminate_app';
  if (MONEY_APPS.test(app) && !leaving && !/^mobile_(list|get|take|save)_/.test(t)) return { kind: 'money', what: `在 ${app} 里操作` };
  if (!POINT.test(t)) return null;
  // The phone presses what a ref names, and that is not read here: said, so the press is made by x and y and can be seen.
  if (args.ref != null || !Number.isFinite(Number(args.x ?? NaN)) || !Number.isFinite(Number(args.y ?? NaN))) return { kind: 'by-ref', what: '点哪里用坐标（x、y）说，不用 ref' };
  const word = wordsAt(items, Number(args.x), Number(args.y));
  return word && MONEY_WORDS.test(word) ? { kind: 'money', what: `点「${word}」` } : null;
}

/** One call of a hand on her phone (a batch is each of its steps). `fg`: package/activity in front; `items`: the screen's words. */
export function phoneGate({ tool, input, fg = '', items = [] }) {
  const t = short(tool), args = input && typeof input === 'object' ? input : {};
  if (t !== 'mobile_batch_commands') return one(t, args, fg, items);
  let found = null;
  for (const step of [].concat(args.steps ?? args.commands ?? [])) {
    const r = one(short(step?.name ?? step?.tool), step?.arguments ?? step?.args ?? {}, fg, items);
    if (r?.kind === 'money') return r;
    found ??= r;
  }
  return found;
}
