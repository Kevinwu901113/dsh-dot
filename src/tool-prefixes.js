// Public tool-name prefixes of the MCP servers dsh-dot mounts, and the names of its own tools. dsh names an MCP tool
// `mcp__<serverName>__<tool>` (only [A-Za-z0-9_-] survive, so the hyphen is kept as-is); the serverNames carry a
// `dot-` namespace so another plugin's server cannot collide.
/** Her computer's browser. Her shell is the host's `bash`. */
export const COMPUTER_TOOLS = ['browser_open', 'browser_look', 'browser_act', 'browser_health'];
export const isBrowserRead = name => name === 'browser_look' || name === 'browser_health';
export const isComputerTool = (n) => COMPUTER_TOOLS.includes(n);
// SnowLuma's own MCP server (qq.js, backend 'snowluma'): every QQ action, as a handful of tools (list, search, describe, invoke).
export const QQ_SERVER = 'dot-qq';
export const QQ_TOOL_PREFIX = `mcp__${QQ_SERVER}__`;
/** Her phone's tools (src/phone/tools.js): all there is of her phone for a model. */
export const PHONE_TOOLS = ['phone_look', 'phone_tap', 'phone_type', 'phone_swipe', 'phone_key', 'phone_open', 'phone_wait'];
export const isPhoneTool = (n) => PHONE_TOOLS.includes(n);
export const isScreenRead = call => isBrowserRead(call.name) || call.name === 'phone_look' || call.name === 'phone_wait' ||
  (call.name === 'browser_act' && JSON.parse(call.arguments).do === 'wait');
export const screenOf = name => isPhoneTool(name) ? 'phone' : isComputerTool(name) ? 'computer' : undefined;
// Every model-facing tool this plugin registers for all sessions, by who may use it (src/compat/qq-bridge.js hides the
// rest per session; test/compat.test.js checks the list against the register() calls in src/).
//   DOT_TOOLS / DOT_TOOL_PREFIXES: hers and her hands' (src/lands.js says so for each) — her accounts, keeping a sticker, her QQ's actions. Never in another
//              plugin's session.
//   PHONE_TOOLS, COMPUTER_TOOLS: her phone and her computer — her hands', and a qq-bridge owner chat's.
export const DOT_TOOLS = ['account', 'qq_sticker_keep'];
export const DOT_TOOL_PREFIXES = [QQ_TOOL_PREFIX];
